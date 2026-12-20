import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  loginResponseSchema,
  projectGitResponseSchema,
} from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { gitEnvironment } from "../../src/git/env.js";
import { type MockOpenCode, startMockOpenCode } from "../../src/mock/index.js";

let app: FastifyInstance;
let homeRoot: string;
let aliceToken: string;
let bobToken: string;
let mock: MockOpenCode;
const config = {} as AppConfig;

beforeAll(async () => {
  mock = await startMockOpenCode();
  homeRoot = await mkdtemp(join(tmpdir(), "desk-git-route-"));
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

function git(cwd: string, args: string[]): number {
  const result = spawnSync("git", args, {
    cwd,
    env: gitEnvironment(),
    encoding: "utf8",
  });
  return result.status ?? 1;
}

describe("project Git route", () => {
  it("returns the Git summary contract for a real project", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: "Review" },
    });
    expect(created.statusCode).toBe(201);
    const dir = join(homeRoot, "user-01", "workspace", "Review");
    await writeFile(join(dir, "a.txt"), "one\n");
    expect(git(dir, ["add", "-A"])).toBe(0);
    expect(
      git(dir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "-q",
        "-m",
        "route commit",
      ]),
    ).toBe(0);

    const response = await app.inject({
      method: "GET",
      url: "/api/projects/Review/git",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(response.statusCode).toBe(200);
    const body = projectGitResponseSchema.parse(response.json());
    expect(body.git).toMatchObject({
      state: "ready",
      branch: "master",
      upstream: null,
      ahead: null,
      behind: null,
      remote: null,
      remoteCount: 0,
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
      commit: { subject: "route commit" },
    });
    if (body.git.state !== "ready") throw new Error("expected a ready summary");
    expect(body.git.commit).not.toBeNull();
  });

  it("returns the none state for a directory without .git", async () => {
    await mkdir(join(homeRoot, "user-01", "workspace", "Plain"), { recursive: true });
    const response = await app.inject({
      method: "GET",
      url: "/api/projects/Plain/git",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(response.statusCode).toBe(200);
    expect(projectGitResponseSchema.parse(response.json())).toEqual({
      git: { state: "none" },
    });
  });

  it("answers 200 unavailable for a broken repository", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: "Broken" },
    });
    expect(created.statusCode).toBe(201);
    const dir = join(homeRoot, "user-01", "workspace", "Broken");
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, ".git", "HEAD"), "not a reference\n");
    const response = await app.inject({
      method: "GET",
      url: "/api/projects/Broken/git",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ git: { state: "unavailable" } });
  });

  it("answers 404 for an unknown project and for the other user's project", async () => {
    const unknown = await app.inject({
      method: "GET",
      url: "/api/projects/nowhere/git",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toEqual({
      error: "not_found",
      message: "this project does not exist",
    });

    const otherUser = await app.inject({
      method: "GET",
      url: "/api/projects/Review/git",
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(otherUser.statusCode).toBe(404);
    expect(otherUser.json()).toEqual({
      error: "not_found",
      message: "this project does not exist",
    });
  });
});
