import { lstatSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  conversationsResponseSchema,
  filesResponseSchema,
  loginResponseSchema,
  projectResponseSchema,
  projectsResponseSchema,
} from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { HTML_CSP } from "../../src/common/http.js";
import { type MockOpenCode, startMockOpenCode } from "../../src/mock/index.js";

let app: FastifyInstance;
let homeRoot: string;
let aliceToken: string;
let bobToken: string;
let mock: MockOpenCode;
const config = {} as AppConfig;

beforeAll(async () => {
  // The conversation counts come from OpenCode's native session list, so the
  // tests point their opencodeUrl at the deterministic mock.
  mock = await startMockOpenCode();
  homeRoot = await mkdtemp(join(tmpdir(), "desk-project-routes-"));
  const passwordHash = await hashPassword("correct horse");
  Object.assign(
    config,
    appConfigSchema.parse({
      homeRoot,
      users: [
        {
          username: "alice",
          id: "01",
          passwordHash,
          uid: 1001,
          gid: 2001,
          opencodeUrl: mock.url,
        },
        {
          username: "bob",
          id: "02",
          passwordHash,
          uid: 1002,
          gid: 2002,
          opencodeUrl: mock.url,
        },
      ],
    }),
  );
  app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: { "01": mock.password, "02": mock.password },
  });
  const aliceLogin = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  aliceToken = loginResponseSchema.parse(aliceLogin.json()).token;
  const bobLogin = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "bob", password: "correct horse" },
  });
  bobToken = loginResponseSchema.parse(bobLogin.json()).token;
  // The shared "Analysis" project exists before any test, so each `it`
  // (including the case-conflict one) passes on its own.
  await create("Analysis");
});

afterAll(async () => {
  await app?.close();
  await mock?.close();
  await rm(homeRoot, { recursive: true, force: true });
});

const create = (name: string): Promise<unknown> =>
  app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name },
  });

async function eventually(check: () => Promise<void> | void, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

describe("project routes", () => {
  it("creates a project directory and lists the default project first", async () => {
    const created = (await create("Review")) as {
      statusCode: number;
      json: () => unknown;
      headers: Record<string, unknown>;
    };
    expect(created.statusCode).toBe(201);
    const body = projectResponseSchema.parse(created.json());
    expect(body.project).toEqual({
      id: "Review",
      name: "Review",
      permanent: false,
      conversationCount: 0,
    });
    expect(body.conversations).toEqual([]);
    expect(statSync(join(homeRoot, "user-01", "workspace", "Review")).isDirectory()).toBe(true);
    expect(created.headers["content-security-policy"]).toBe(HTML_CSP);
    expect(created.headers["x-content-type-options"]).toBe("nosniff");

    const list = await app.inject({
      method: "GET",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(list.statusCode).toBe(200);
    const projects = projectsResponseSchema.parse(list.json());
    expect(projects.projects.map((project) => project.id)).toEqual([
      "default",
      "Analysis",
      "Review",
    ]);
    expect(projects.projects[0]).toMatchObject({ permanent: true });
  });

  it("rejects a name that differs only in case with 409", async () => {
    const response = (await create("ANALYSIS")) as {
      statusCode: number;
      json: () => { error: string };
    };
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "conflict" });
  });

  it("rejects the parent-directory shorthand with 400", async () => {
    const response = (await create("..")) as {
      statusCode: number;
      json: () => { error: string };
    };
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
  });

  it("rejects a body without a name with 400", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {},
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
  });

  it("answers 404 for an unknown project detail", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/projects/nowhere",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "not_found" });
  });

  it("never shows alice's project to bob", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/projects",
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(response.statusCode).toBe(200);
    const projects = projectsResponseSchema.parse(response.json());
    expect(projects.projects.map((project) => project.id)).toEqual(["default"]);
  });

  it("rejects a body over 1 MiB with 413", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}`, "content-type": "application/json" },
      payload: JSON.stringify({ name: "x".repeat(1024 * 1024 + 1) }),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: "too_large" });
  });

  it("rejects an unparseable JSON body with 400 and no internals", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}`, "content-type": "application/json" },
      payload: "{not json",
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
    // The parser's message can echo body fragments; the browser gets a generic one.
    expect(response.json()).toEqual({
      error: "invalid_request",
      message: "the request is invalid",
    });
    expect(response.headers["content-security-policy"]).toBe(HTML_CSP);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("rejects a non-JSON content type with 415", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}`, "content-type": "text/plain" },
      payload: "Analysis",
    });
    expect(response.statusCode).toBe(415);
    expect(response.json()).toEqual({
      error: "unsupported",
      message: "the request content type is not supported",
    });
    expect(response.headers["content-security-policy"]).toBe(HTML_CSP);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("the listing keeps the permanent project at 0 conversations while its entry is a link", async () => {
    // The second project carries one conversation, so the test sees that a
    // project that cannot be opened counts 0 without flattening the others.
    const createdProject = (await create("other")) as { statusCode: number };
    expect(createdProject.statusCode).toBe(201);
    // The first send starts the readiness probe; wait for it to land.
    await eventually(async () => {
      const sent = await app.inject({
        method: "POST",
        url: "/api/projects/other/conversations",
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: {
          text: "the one conversation",
          clientSessionId: "ses_anchor01",
          clientMessageId: "msg_anchor01",
        },
      });
      expect(sent.statusCode).toBe(202);
    });

    // The listing itself creates the permanent project on demand, so the
    // test stands on its own like the others in this file. The healthy
    // listing shows both counts as their own.
    const healthy = await app.inject({
      method: "GET",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(healthy.statusCode).toBe(200);
    const healthyList = projectsResponseSchema.parse(healthy.json()).projects;
    expect(healthyList[0]).toEqual({
      id: "default",
      name: "default",
      permanent: true,
      conversationCount: 0,
    });
    expect(healthyList.find((project) => project.id === "other")).toEqual({
      id: "other",
      name: "other",
      permanent: false,
      conversationCount: 1,
    });

    const workspace = join(homeRoot, "user-01", "workspace");
    const target = join(homeRoot, "linked-target");
    await mkdir(target, { recursive: true });
    await rename(join(workspace, "default"), `${join(workspace, "default")}.real`);
    await symlink(target, join(workspace, "default"));
    try {
      const listing = await app.inject({
        method: "GET",
        url: "/api/projects",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      const other = await app.inject({
        method: "GET",
        url: "/api/projects/other",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      // The point of the rule in one line: the listing and a healthy
      // project's detail both answer 200 while the link stands.
      expect([listing.statusCode, other.statusCode]).toEqual([200, 200]);
      const listed = projectsResponseSchema.parse(listing.json()).projects;
      expect(listed[0]).toEqual({
        id: "default",
        name: "default",
        permanent: true,
        conversationCount: 0,
      });
      expect(listed.find((project) => project.id === "other")).toEqual({
        id: "other",
        name: "other",
        permanent: false,
        conversationCount: 1,
      });
      const otherBody = projectResponseSchema.parse(other.json());
      expect(otherBody.project).toEqual({
        id: "other",
        name: "other",
        permanent: false,
        conversationCount: 1,
      });
      expect(otherBody.conversations.map((conversation) => conversation.id)).toEqual([
        "ses_anchor01",
      ]);
      // The healthy project's own conversations and files keep answering.
      const otherConversations = await app.inject({
        method: "GET",
        url: "/api/projects/other/conversations",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(otherConversations.statusCode).toBe(200);
      expect(
        conversationsResponseSchema
          .parse(otherConversations.json())
          .conversations.map((conversation) => conversation.id),
      ).toEqual(["ses_anchor01"]);
      const otherFiles = await app.inject({
        method: "GET",
        url: "/api/projects/other/files",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(otherFiles.statusCode).toBe(200);
      expect(filesResponseSchema.parse(otherFiles.json()).entries).toEqual([]);

      // The requests on the permanent project itself refuse as before.
      const detail = await app.inject({
        method: "GET",
        url: "/api/projects/default",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(detail.statusCode).toBe(404);
      expect(detail.json()).toEqual({
        error: "not_found",
        message: "this project does not exist",
      });
      const conversations = await app.inject({
        method: "GET",
        url: "/api/projects/default/conversations",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(conversations.statusCode).toBe(404);
      expect(conversations.json()).toEqual({
        error: "not_found",
        message: "this project does not exist",
      });
      const files = await app.inject({
        method: "GET",
        url: "/api/projects/default/files",
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(files.statusCode).toBe(404);
      expect(files.json()).toEqual({
        error: "not_found",
        message: "this project does not exist",
      });
      const recreate = await app.inject({
        method: "POST",
        url: "/api/projects",
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { name: "default" },
      });
      expect(recreate.statusCode).toBe(409);
      expect(recreate.json()).toEqual({
        error: "conflict",
        message: "a project with this name already exists",
      });

      // The link's target holds nothing new and the entry is still the link.
      expect(readdirSync(target)).toEqual([]);
      expect(lstatSync(join(workspace, "default")).isSymbolicLink()).toBe(true);
    } finally {
      await rm(join(workspace, "default"), { force: true });
      await rename(`${join(workspace, "default")}.real`, join(workspace, "default"));
    }

    // With the entry a directory again, the count is the project's own.
    const restored = await app.inject({
      method: "GET",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(restored.statusCode).toBe(200);
    const restoredList = projectsResponseSchema.parse(restored.json()).projects;
    expect(restoredList[0]).toEqual({
      id: "default",
      name: "default",
      permanent: true,
      conversationCount: 0,
    });
    expect(restoredList.find((project) => project.id === "other")).toEqual({
      id: "other",
      name: "other",
      permanent: false,
      conversationCount: 1,
    });
    await rm(target, { recursive: true, force: true });
  });
});
