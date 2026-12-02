import { statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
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
});
