// A failed upload's answer, over a real socket. The route tests use injection
// with a body that is already complete, which cannot show a request that
// stopped being read: here a client sends a request far larger than the socket
// buffers, the first part fails, and the answer must still arrive after the
// client has finished sending.

import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";

const PROJECT = "Drain";
// Larger than any socket buffer on loopback, so the client cannot finish
// sending unless the server keeps reading.
const TAIL_BYTES = 16 * 1024 * 1024;

let app: FastifyInstance;
let roots: string[] = [];
let projectPath: string;
let baseUrl: string;
let token: string;

beforeAll(async () => {
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-upload-drain-"));
  const previewRoot = await mkdtemp(join(tmpdir(), "desk-upload-drain-preview-"));
  roots = [homeRoot, previewRoot];
  const config = appConfigSchema.parse({
    homeRoot,
    previewRoot,
    maxUploadBytes: 2,
    users: [
      {
        username: "alice",
        id: "01",
        passwordHash: await hashPassword("drain-pass"),
        uid: 1001,
        gid: 2001,
        opencodeUrl: "http://127.0.0.1:4096",
      },
    ],
  });
  app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: {},
    logLevel: "silent",
    fileHooks: { afterWrite: () => {} },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  baseUrl = `http://127.0.0.1:${address.port}`;
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "drain-pass" },
  });
  token = loginResponseSchema.parse(login.json()).token;
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { authorization: `Bearer ${token}` },
    payload: { name: PROJECT },
  });
  expect(created.statusCode).toBe(201);
  projectPath = join(homeRoot, "user-01", "workspace", PROJECT);
});

afterAll(async () => {
  await app?.close();
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

// Sends one request and resolves with the response's status line and body
// once the server has closed the connection.
function send(port: string, body: Buffer[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port: Number(port) });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("no answer within 20 seconds: the request was not read to its end"));
    }, 20_000);
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on("connect", () => {
      const write = (index: number) => {
        if (index === body.length) {
          socket.end();
          return;
        }
        if (socket.write(body[index])) write(index + 1);
        else socket.once("drain", () => write(index + 1));
      };
      write(0);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

describe("a failed upload's answer over a real socket", () => {
  it("arrives after the client has sent a request far larger than the socket buffers", async () => {
    const boundary = "----desk-drain-boundary";
    const head = (filename: string) =>
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="files"; filename="${filename}"\r\n` +
          "Content-Type: application/octet-stream\r\n\r\n",
      );
    // The first part is past the 2-byte limit; the second is the bulk.
    const parts = Buffer.concat([
      head("big.txt"),
      Buffer.from("abc\r\n"),
      head("tail.bin"),
      Buffer.alloc(TAIL_BYTES, 0x62),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const headers = Buffer.from(
      `POST /api/projects/${PROJECT}/files/upload?path= HTTP/1.1\r\n` +
        `Host: ${new URL(baseUrl).host}\r\n` +
        `authorization: Bearer ${token}\r\n` +
        `content-type: multipart/form-data; boundary=${boundary}\r\n` +
        `content-length: ${parts.length}\r\n` +
        "connection: close\r\n\r\n",
    );
    // 64 KiB pieces, so the client honours the socket's backpressure.
    const body: Buffer[] = [headers];
    for (let offset = 0; offset < parts.length; offset += 64 * 1024) {
      body.push(parts.subarray(offset, offset + 64 * 1024));
    }

    const response = await send(new URL(baseUrl).port, body);
    expect(response).toMatch(/^HTTP\/1\.1 413 /);
    expect(response).toContain('"error":"too_large"');
    expect(readdirSync(projectPath).filter((name) => name !== ".git")).toEqual([]);
  });
});
