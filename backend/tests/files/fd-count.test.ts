// No descriptor is leaked: one hundred requests of every file route leave the
// process holding exactly the descriptors it held before. The routes work on
// descriptors now, so the count is what proves the discipline: a listing's
// directory, a read's file, an upload's staged part and its parent, and the
// project handle itself are all closed before the answer is done.

import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type AppConfig, appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";

let app: FastifyInstance;
let homeRoot: string;
let aliceToken: string;
let projectPath: string;

const PROJECT = "Anchor";

function auth(): Record<string, string> {
  return { authorization: `Bearer ${aliceToken}` };
}

function openDescriptors(): string[] {
  return readdirSync("/proc/self/fd").sort();
}

async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((done) => setImmediate(done));
  }
}

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-fd-count-"));
  const passwordHash = await hashPassword("correct horse");
  const config = {} as AppConfig;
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
          opencodeUrl: "http://127.0.0.1:4096",
        },
      ],
    }),
  );
  app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: {},
    logLevel: "silent",
    // A spy hook: the real snapshot would spawn Git and hold its own pipes.
    fileHooks: { afterWrite: () => {} },
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  aliceToken = loginResponseSchema.parse(login.json()).token;
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: auth(),
    payload: { name: PROJECT },
  });
  expect(created.statusCode).toBe(201);
  projectPath = join(homeRoot, "user-01", "workspace", PROJECT);
  await writeFile(join(projectPath, "note.txt"), "read me\n");
  await writeFile(join(projectPath, "doc.pdf"), "%PDF-1.4\n");
});

afterAll(async () => {
  await app?.close();
  await rm(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("one hundred requests of each route leak no descriptor", () => {
  it("the descriptor count is the same before and after", async () => {
    const before = openDescriptors();
    for (let round = 0; round < 100; round += 1) {
      const listed = await app.inject({
        method: "GET",
        url: `/api/projects/${PROJECT}/files?path=`,
        headers: auth(),
      });
      expect(listed.statusCode).toBe(200);

      const raw = await app.inject({
        method: "GET",
        url: `/api/projects/${PROJECT}/files/raw?path=note.txt`,
        headers: auth(),
      });
      expect(raw.statusCode).toBe(200);
      expect(raw.body).toBe("read me\n");

      const preview = await app.inject({
        method: "GET",
        url: `/api/projects/${PROJECT}/files/preview?path=doc.pdf`,
        headers: auth(),
      });
      expect(preview.statusCode).toBe(200);

      const made = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/mkdir`,
        headers: auth(),
        payload: { path: "", name: `round-${round}` },
      });
      expect(made.statusCode).toBe(201);

      const renamed = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/rename`,
        headers: auth(),
        payload: { path: `round-${round}`, name: `moved-${round}` },
      });
      expect(renamed.statusCode).toBe(200);

      const form =
        "--desk\r\n" +
        `Content-Disposition: form-data; name="files"; filename="u${round}.txt"\r\n` +
        "Content-Type: text/plain\r\n\r\n" +
        "hi\r\n--desk--\r\n";
      const uploaded = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/upload?path=moved-${round}`,
        headers: { ...auth(), "content-type": "multipart/form-data; boundary=desk" },
        payload: form,
      });
      expect(uploaded.statusCode).toBe(201);

      const removed = await app.inject({
        method: "DELETE",
        url: `/api/projects/${PROJECT}/files?path=moved-${round}`,
        headers: auth(),
      });
      expect(removed.statusCode).toBe(204);
    }

    await settle();
    const after = openDescriptors();
    expect(after).toEqual(before);
  });

  it("requests refused below an outside link leak no descriptor", async () => {
    const before = openDescriptors();
    const outside = join(homeRoot, "fd-outside");
    mkdirSync(outside, { recursive: true });
    await writeFile(join(outside, "target.txt"), "outside\n");
    await rm(join(projectPath, "edge.pdf"), { force: true });
    await symlink(join(outside, "target.txt"), join(projectPath, "edge.pdf"));
    try {
      for (let round = 0; round < 25; round += 1) {
        // The link's descriptor is judged outside after the open; whatever
        // the answer below it, every descriptor the chain opened closes
        // before the answer is done.
        expect(
          (
            await app.inject({
              method: "GET",
              url: `/api/projects/${PROJECT}/files/raw?path=edge.pdf/inside.txt`,
              headers: auth(),
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: "GET",
              url: `/api/projects/${PROJECT}/files?path=edge.pdf/inside.txt`,
              headers: auth(),
            })
          ).statusCode,
        ).toBe(403);
      }
      await settle();
      expect(openDescriptors()).toEqual(before);
    } finally {
      await rm(join(projectPath, "edge.pdf"), { force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("an upload refused at commit leaks no descriptor and leaves no part file", async () => {
    const before = openDescriptors();
    mkdirSync(join(projectPath, "late"), { recursive: true });
    const body = new PassThrough();
    const response = app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/upload?path=late`,
      headers: { ...auth(), "content-type": "multipart/form-data; boundary=desk" },
      payload: body,
    });
    body.write(
      "--desk\r\n" +
        'Content-Disposition: form-data; name="files"; filename="late.txt"\r\n' +
        "Content-Type: text/plain\r\n\r\n" +
        "hi\r\n" +
        "--desk\r\n",
    );
    await vi.waitFor(async () => {
      const parts = readdirSync(join(projectPath, "late")).filter((name) => name.endsWith(".part"));
      if (parts.length === 0) throw new Error("the stage has not run yet");
      return join(projectPath, "late", parts[0] as string);
    });
    // The stage is committed to its held parent descriptor; renaming the
    // folder out of the project moves that descriptor's real path outside,
    // and the commit's judgment refuses.
    const movedTo = join(homeRoot, "late-moved");
    rmSync(movedTo, { recursive: true, force: true });
    renameSync(join(projectPath, "late"), movedTo);
    try {
      body.write("--desk--\r\n");
      body.end();
      const answered = await response;
      expect(answered.statusCode).toBe(403);
      expect(answered.json()).toMatchObject({ error: "forbidden" });
      // Nothing of the refused upload is left behind, and the process holds
      // exactly the descriptors it held before.
      expect(readdirSync(movedTo).filter((name) => name.endsWith(".part"))).toEqual([]);
      await settle();
      expect(openDescriptors()).toEqual(before);
    } finally {
      body.end();
      await response.catch(() => {});
      rmSync(movedTo, { recursive: true, force: true });
    }
  });
});
