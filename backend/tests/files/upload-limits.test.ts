// The upload route under limits a document can reach. The multipart parser's
// default per-file limit is Fastify's body limit, 1 MiB in this application,
// sized for JSON bodies: registered with it, the parser cut every part at that
// size, far below the per-file limit the contract reports. The parser no
// longer limits; the file writer enforces `maxUploadBytes`.
import { readdirSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";

const MIB = 1024 * 1024;
const PROJECT = "Limits";

// One application per limit configuration: the route reads its limits when it
// is registered, so a configuration cannot be changed under a running app.
type Stack = { app: FastifyInstance; token: string; projectPath: string };

const roots: string[] = [];
const apps: FastifyInstance[] = [];

async function start(overrides: Partial<AppConfig>): Promise<Stack> {
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-upload-limits-"));
  const previewRoot = await mkdtemp(join(tmpdir(), "desk-upload-preview-"));
  roots.push(homeRoot, previewRoot);
  const config = appConfigSchema.parse({
    homeRoot,
    previewRoot,
    ...overrides,
    users: [
      {
        username: "alice",
        id: "01",
        passwordHash: await hashPassword("limits-pass"),
        uid: 1001,
        gid: 2001,
        opencodeUrl: "http://127.0.0.1:4096",
      },
    ],
  });
  const app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: {},
    logLevel: "silent",
    // No Git in these tests: they are about the limits alone.
    fileHooks: { afterWrite: () => {} },
  });
  apps.push(app);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "limits-pass" },
  });
  const token = loginResponseSchema.parse(login.json()).token;
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { authorization: `Bearer ${token}` },
    payload: { name: PROJECT },
  });
  expect(created.statusCode).toBe(201);
  return { app, token, projectPath: join(homeRoot, "user-01", "workspace", PROJECT) };
}

async function upload(
  stack: Stack,
  parts: { filename: string; content: string }[],
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const boundary = "----desk-test-boundary";
  let body = "";
  for (const part of parts) {
    body += `--${boundary}\r\n`;
    body += `Content-Disposition: form-data; name="files"; filename="${part.filename}"\r\n`;
    body += `Content-Type: application/octet-stream\r\n\r\n${part.content}\r\n`;
  }
  body += `--${boundary}--\r\n`;
  const response = await stack.app.inject({
    method: "POST",
    url: `/api/projects/${PROJECT}/files/upload?path=`,
    headers: {
      authorization: `Bearer ${stack.token}`,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  return { statusCode: response.statusCode, body: response.json() };
}

// What a user sees in the project, temporary files included.
function visible(stack: Stack): string[] {
  return readdirSync(stack.projectPath).filter((name) => name !== ".git");
}

describe("the upload route under limits a document can reach", () => {
  let defaults: Stack;
  let smallPerFile: Stack;
  let smallTotal: Stack;

  beforeAll(async () => {
    defaults = await start({});
    smallPerFile = await start({ maxUploadBytes: MIB + MIB / 2 });
    smallTotal = await start({ maxUploadTotalBytes: 3 * MIB });
  });

  afterAll(async () => {
    for (const app of apps) await app.close();
    for (const root of roots) await rm(root, { recursive: true, force: true });
  });

  it("uploads a document larger than the application's 1 MiB body limit", async () => {
    const response = await upload(defaults, [
      { filename: "report.bin", content: "a".repeat(2 * MIB) },
    ]);
    expect(response.statusCode).toBe(201);
    expect(response.body).toMatchObject({ entries: [{ name: "report.bin" }] });
    expect(statSync(join(defaults.projectPath, "report.bin")).size).toBe(2 * MIB);
  });

  it("refuses a file past the per-file limit with the route's own answer", async () => {
    const response = await upload(smallPerFile, [
      { filename: "big.bin", content: "a".repeat(2 * MIB) },
    ]);
    expect(response.statusCode).toBe(413);
    expect(response.body).toMatchObject({
      error: "too_large",
      message: "this file is larger than the upload limit",
    });
    expect(visible(smallPerFile)).toEqual([]);
  });

  it("accepts a request exactly at its total limit", async () => {
    const response = await upload(smallTotal, [
      { filename: "half-a.bin", content: "a".repeat(MIB + MIB / 2) },
      { filename: "half-b.bin", content: "b".repeat(MIB + MIB / 2) },
    ]);
    expect(response.statusCode).toBe(201);
    expect(visible(smallTotal)).toEqual(["half-a.bin", "half-b.bin"]);
  });

  it("refuses a request over its total limit and leaves nothing behind", async () => {
    const response = await upload(smallTotal, [
      { filename: "over-a.bin", content: "a".repeat(2 * MIB) },
      { filename: "over-b.bin", content: "b".repeat(2 * MIB) },
    ]);
    expect(response.statusCode).toBe(413);
    expect(response.body).toMatchObject({ error: "too_large" });
    expect(visible(smallTotal)).toEqual(["half-a.bin", "half-b.bin"]);
  });
});
