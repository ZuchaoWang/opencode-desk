// Route-level checks for a project file the desk account cannot open but the
// project's own OpenCode server can. The service tests cover the fallback's
// rules; these check the wiring in buildApp, the raw and PDF routes, and the
// headers a preview reads. The conversation service here is a seam: its
// client supplies the bytes the way an owning server answers after EACCES.
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { SANDBOX_CSP } from "../../src/common/http.js";
import type { ConversationService } from "../../src/conversations/service.js";
import type { OpenCodeClient } from "../../src/opencode/client.js";
import { OpenCodeError } from "../../src/opencode/errors.js";

let app: FastifyInstance;
let homeRoot: string;
let previewRoot: string;
let projectPath: string;
let token: string;
const reads: { directory: string; relative: string }[] = [];
let readFile:
  | ((
      directory: string,
      relative: string,
    ) => Promise<{ stream: Readable; size: number; mtime: Date }>)
  | null = null;

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-owner-fallback-"));
  previewRoot = await mkdtemp(join(tmpdir(), "desk-owner-preview-"));
  const config = appConfigSchema.parse({
    homeRoot,
    previewRoot,
    gitSnapshots: false,
    users: [
      {
        username: "alice",
        id: "01",
        passwordHash: await hashPassword("correct horse"),
        uid: 1001,
        gid: 2001,
        opencodeUrl: "http://127.0.0.1:4096",
      },
    ],
  });
  const fakeClient = {
    readFile: async (directory: string, relative: string) => {
      reads.push({ directory, relative });
      if (readFile === null) throw new Error("no readFile answer was arranged");
      return readFile(directory, relative);
    },
  } as unknown as OpenCodeClient;
  const conversations = {
    clientFor: () => fakeClient,
    trackerFor: () => null,
    readiness: () => "ready",
    invalidateList: () => {},
  } as unknown as ConversationService;
  app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: { "01": "secret" },
    conversations,
    logLevel: "silent",
  });
  const signedIn = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  expect(signedIn.statusCode).toBe(200);
  token = loginResponseSchema.parse(signedIn.json()).token;
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { authorization: `Bearer ${token}` },
    payload: { name: "Private" },
  });
  expect(created.statusCode).toBe(201);
  projectPath = join(homeRoot, "user-01", "workspace", "Private");
});

afterAll(async () => {
  await app?.close();
  await rm(homeRoot, { recursive: true, force: true });
  await rm(previewRoot, { recursive: true, force: true });
});

function route(path: string) {
  return app.inject({
    method: "GET",
    url: `/api/projects/Private/files/${path}`,
    headers: { authorization: `Bearer ${token}` },
  });
}

it("serves a mode-000 text and PDF file through the owning server", async () => {
  reads.length = 0;
  const text = join(projectPath, "notes.txt");
  const pdf = join(projectPath, "brief.pdf");
  await writeFile(text, "owner text\n");
  await writeFile(pdf, "%PDF-1.4\n");
  await chmod(text, 0o000);
  await chmod(pdf, 0o000);
  const bodies: Record<string, string> = {
    "notes.txt": "owner text\n",
    "brief.pdf": "%PDF-1.4\n",
  };
  const mtime = new Date(1_700_000_000_000);
  readFile = async (_directory, relative) => {
    const body = Buffer.from(bodies[relative] ?? "");
    return { stream: Readable.from([body]), size: body.length, mtime };
  };
  try {
    const raw = await route("raw?path=notes.txt");
    expect(raw.statusCode).toBe(200);
    expect(raw.body).toBe("owner text\n");
    expect(raw.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(raw.headers["content-length"]).toBe("11");
    expect(raw.headers["content-security-policy"]).toBe(SANDBOX_CSP);
    expect(raw.headers["content-disposition"]).toBe("inline; filename*=UTF-8''notes.txt");

    const preview = await route("preview?path=brief.pdf");
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["content-type"]).toBe("application/pdf");
    expect(preview.body).toBe("%PDF-1.4\n");

    expect(reads).toEqual([
      { directory: projectPath, relative: "notes.txt" },
      { directory: projectPath, relative: "brief.pdf" },
    ]);
  } finally {
    readFile = null;
    await chmod(text, 0o600).catch(() => {});
    await chmod(pdf, 0o600).catch(() => {});
    await rm(text, { force: true });
    await rm(pdf, { force: true });
  }
});

it("asks for the resolved target of an in-project link and refuses hidden or outside ones", async () => {
  reads.length = 0;
  const target = join(projectPath, "opencode.json");
  const alias = join(projectPath, "alias.txt");
  const hiddenDir = join(projectPath, ".git");
  const hidden = join(hiddenDir, "secret.txt");
  const hiddenLink = join(projectPath, "hidden-link.txt");
  const outsideDir = join(homeRoot, "outside");
  const outside = join(outsideDir, "outside.txt");
  const outsideLink = join(projectPath, "outside-link.txt");
  await writeFile(target, "through a link\n");
  await mkdir(hiddenDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(hidden, "hidden\n");
  await writeFile(outside, "outside\n");
  await symlink("opencode.json", alias);
  await symlink(".git/secret.txt", hiddenLink);
  await symlink(outside, outsideLink);
  for (const path of [target, hidden, outside]) await chmod(path, 0o000);
  const mtime = new Date(1_700_000_000_000);
  readFile = async () => {
    const body = Buffer.from("through a link\n");
    return { stream: Readable.from([body]), size: body.length, mtime };
  };
  try {
    const linked = await route("raw?path=alias.txt");
    expect(linked.statusCode).toBe(200);
    expect(linked.body).toBe("through a link\n");
    expect(reads).toEqual([{ directory: projectPath, relative: "opencode.json" }]);

    for (const path of ["hidden-link.txt", "outside-link.txt"]) {
      const response = await route(`raw?path=${encodeURIComponent(path)}`);
      expect(response.statusCode, path).toBe(404);
      expect(response.json()).toMatchObject({ error: "not_found" });
    }
    expect((await route("raw?path=.git/secret.txt")).statusCode).toBe(403);
    expect(reads).toHaveLength(1);
  } finally {
    readFile = null;
    for (const path of [target, hidden, outside]) await chmod(path, 0o600).catch(() => {});
    await rm(alias, { force: true });
    await rm(hiddenLink, { force: true });
    await rm(outsideLink, { force: true });
    await rm(hidden, { force: true });
    await rm(outside, { force: true });
    await rm(target, { force: true });
  }
});

it("maps the owning server's missing answer to 404 and an outage to 503", async () => {
  const file = join(projectPath, "gone-owner.txt");
  await writeFile(file, "gone\n");
  await chmod(file, 0o000);
  try {
    readFile = async () => {
      throw new OpenCodeError("http", { status: 404, tag: "FileNotFoundError" });
    };
    const missing = await route("raw?path=gone-owner.txt");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: "not_found" });

    readFile = async () => {
      throw new OpenCodeError("network", {});
    };
    const down = await route("raw?path=gone-owner.txt");
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({ error: "opencode_unavailable" });
  } finally {
    readFile = null;
    await chmod(file, 0o600).catch(() => {});
    await rm(file, { force: true });
  }
});
