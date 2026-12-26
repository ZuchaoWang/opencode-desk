import { statSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  loginResponseSchema,
  projectTimesResponseSchema,
} from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { type MockOpenCode, startMockOpenCode } from "../../src/mock/index.js";
import { projectTimesOf } from "../../src/projects/times.js";

let app: FastifyInstance;
let homeRoot: string;
let aliceToken: string;
let bobToken: string;
let mock: MockOpenCode;
const config = {} as AppConfig;

beforeAll(async () => {
  mock = await startMockOpenCode();
  homeRoot = await mkdtemp(join(tmpdir(), "desk-project-times-"));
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
    logLevel: "silent",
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
});

afterAll(async () => {
  await app?.close();
  await mock?.close();
  await rm(homeRoot, { recursive: true, force: true });
});

const workspace = (): string => join(homeRoot, "user-01", "workspace");

async function create(name: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name },
  });
  expect(response.statusCode).toBe(201);
  return join(workspace(), name);
}

async function times(projectId: string, token = aliceToken) {
  const response = await app.inject({
    method: "GET",
    url: `/api/projects/${encodeURIComponent(projectId)}/times`,
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.statusCode, body: response.json() as unknown };
}

// What the filesystem itself reports for the directory, in the contract's
// units, so the expectation holds on a filesystem with and without a birth
// time.
function onDisk(directory: string): { createdAt: number | null; updatedAt: number } {
  const info = statSync(directory, { bigint: true });
  return projectTimesOf(info.birthtimeNs, info.mtimeNs);
}

describe("projectTimesOf", () => {
  it("cuts both times to whole milliseconds", () => {
    expect(projectTimesOf(1_798_276_092_393_822_701n, 1_798_276_092_555_828_449n)).toEqual({
      createdAt: 1_798_276_092_393,
      updatedAt: 1_798_276_092_555,
    });
  });

  it("answers null for a filesystem without a birth time", () => {
    expect(projectTimesOf(0n, 1_798_276_092_555_828_449n)).toEqual({
      createdAt: null,
      updatedAt: 1_798_276_092_555,
    });
  });
});

describe("project times route", () => {
  it("answers the project folder's own times", async () => {
    const directory = await create("Review");
    const response = await times("Review");
    expect(response.status).toBe(200);
    expect(projectTimesResponseSchema.parse(response.body)).toEqual(onDisk(directory));
  });

  it("moves updatedAt when a top-level entry is created, not when a subfolder's file changes", async () => {
    const directory = await create("Notes");
    await mkdir(join(directory, "sub"));
    const before = projectTimesResponseSchema.parse((await times("Notes")).body);
    // The directory's timestamp granularity is a few milliseconds at most.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await writeFile(join(directory, "top.txt"), "one\n");
    const afterTop = projectTimesResponseSchema.parse((await times("Notes")).body);
    expect(afterTop.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(afterTop.createdAt).toBe(before.createdAt);

    await writeFile(join(directory, "sub", "inner.txt"), "two\n");
    const afterInner = projectTimesResponseSchema.parse((await times("Notes")).body);
    expect(afterInner.updatedAt).toBe(afterTop.updatedAt);
  });

  it("reads the folder's mtime as the kernel keeps it", async () => {
    const directory = await create("Dated");
    await utimes(directory, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    const body = projectTimesResponseSchema.parse((await times("Dated")).body);
    expect(body.updatedAt).toBe(1_700_000_000_000);
    expect(body).toEqual(onDisk(directory));
  });

  it("answers 404 for an unknown project and for the other user's project", async () => {
    const unknown = await times("nowhere");
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({
      error: "not_found",
      message: "this project does not exist",
    });

    await create("Private");
    const otherUser = await times("Private", bobToken);
    expect(otherUser.status).toBe(404);
    expect(otherUser.body).toEqual({
      error: "not_found",
      message: "this project does not exist",
    });
  });

  it("answers 404 while the project's entry is a link", async () => {
    const entry = await create("Linked");
    const target = join(homeRoot, "times-link-target");
    await mkdir(target, { recursive: true });
    await rename(entry, `${entry}.real`);
    await symlink(target, entry);
    try {
      const response = await times("default");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        error: "not_found",
        message: "this project does not exist",
      });
    } finally {
      await rm(entry, { force: true });
      await rename(`${entry}.real`, entry);
      await rm(target, { recursive: true, force: true });
    }
  });

  it("needs a session", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/projects/Review/times",
    });
    expect(response.statusCode).toBe(401);
  });
});
