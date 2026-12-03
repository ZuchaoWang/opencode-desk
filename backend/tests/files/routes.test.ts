import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { copyFile, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  type AppConfig,
  appConfigSchema,
  fileEntrySchema,
  filesResponseSchema,
  loginResponseSchema,
} from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { SANDBOX_CSP } from "../../src/common/http.js";
import { contentDisposition } from "../../src/files/routes.js";

// The product starts LibreOffice through the real confinement program. This
// file fakes `soffice` with a script on PATH, which the confinement would not
// let run; the program is therefore substituted with a pass-through that drops
// its own arguments up to `--` and executes the rest. The real LibreOffice
// confinement is proven by the packaged-deployment check.
const confineState = vi.hoisted(() => ({ program: "" }));
vi.mock("../../src/common/confinement.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/common/confinement.js")>();
  return {
    ...actual,
    confineProgram: () =>
      confineState.program === "" ? actual.confineProgram() : confineState.program,
  };
});

let app: FastifyInstance;
let homeRoot: string;
let previewRoot: string;
let aliceToken: string;
let bobToken: string;
let projectPath: string;
const config = {} as AppConfig;
const hookCalls: { userId: string; projectId: string }[] = [];

const PROJECT = "Analysis";

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-file-routes-"));
  previewRoot = await mkdtemp(join(tmpdir(), "desk-file-previews-"));
  const passwordHash = await hashPassword("correct horse");
  Object.assign(
    config,
    appConfigSchema.parse({
      homeRoot,
      previewRoot,
      // Small enough that a three-byte upload proves the cap without a large body.
      maxUploadBytes: 2,
      // The request caps are checked separately: four parts and five bytes in
      // total, so a request can prove either one without a large body.
      maxUploadFiles: 4,
      maxUploadTotalBytes: 5,
      users: [
        {
          username: "alice",
          id: "01",
          passwordHash,
          uid: 1001,
          gid: 2001,
          opencodeUrl: "http://127.0.0.1:4096",
        },
        {
          username: "bob",
          id: "02",
          passwordHash,
          uid: 1002,
          gid: 2002,
          opencodeUrl: "http://127.0.0.1:4097",
        },
      ],
    }),
  );
  app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: {},
    logLevel: "silent",
    fileHooks: {
      afterWrite: (user, projectId) => hookCalls.push({ userId: user.config.id, projectId }),
    },
  });
  const alice = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  aliceToken = loginResponseSchema.parse(alice.json()).token;
  const bob = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "bob", password: "correct horse" },
  });
  bobToken = loginResponseSchema.parse(bob.json()).token;
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: auth(aliceToken),
    payload: { name: PROJECT },
  });
  expect(created.statusCode).toBe(201);
  projectPath = join(homeRoot, "user-01", "workspace", PROJECT);
});

afterAll(async () => {
  await app?.close();
  await rm(homeRoot, { recursive: true, force: true });
  await rm(previewRoot, { recursive: true, force: true });
});

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function multipart(parts: { filename?: string; content: string }[]): {
  payload: string;
  contentType: string;
} {
  const boundary = "----desk-test-boundary";
  let body = "";
  for (const part of parts) {
    body += `--${boundary}\r\n`;
    body += `Content-Disposition: form-data; name="files"; filename="${part.filename ?? "file.bin"}"\r\n`;
    body += "Content-Type: application/octet-stream\r\n\r\n";
    body += part.content;
    body += "\r\n";
  }
  body += `--${boundary}--\r\n`;
  return { payload: body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function upload(
  dir: string,
  parts: { filename?: string; content: string }[],
  token = aliceToken,
  project = PROJECT,
) {
  const form = multipart(parts);
  return app.inject({
    method: "POST",
    url: `/api/projects/${encodeURIComponent(project)}/files/upload?path=${encodeURIComponent(dir)}`,
    headers: { ...auth(token), "content-type": form.contentType },
    payload: form.payload,
  });
}

function route(method: "GET" | "POST" | "DELETE", tail: string, token = aliceToken) {
  return app.inject({ method, url: `/api/projects/${PROJECT}/files${tail}`, headers: auth(token) });
}

describe("file routes", () => {
  it("encodes a non-ASCII download name safely", () => {
    const name = "统计 report.txt";
    expect(contentDisposition(name, false)).toBe(
      `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
    );
    expect(contentDisposition("a\r\nb.txt", true)).not.toContain("\r");
  });

  it("uploads several files and writes them with the shared mode", async () => {
    const response = await upload("", [
      { filename: "a.txt", content: "hi" },
      { filename: "b.txt", content: "yo" },
    ]);
    expect(response.statusCode).toBe(201);
    const body = response.json() as { entries: unknown[] };
    expect(body.entries.map((entry) => fileEntrySchema.parse(entry).name)).toEqual([
      "a.txt",
      "b.txt",
    ]);
    for (const name of ["a.txt", "b.txt"]) {
      const stat = statSync(join(projectPath, name));
      expect(stat.mode & 0o7777).toBe(0o664);
    }
    expect(await readFile(join(projectPath, "a.txt"), "utf8")).toBe("hi");
  });

  it("replaces an existing file on upload", async () => {
    await writeFile(join(projectPath, "replace.txt"), "old!");
    const response = await upload("", [{ filename: "replace.txt", content: "hi" }]);
    expect(response.statusCode).toBe(201);
    expect(await readFile(join(projectPath, "replace.txt"), "utf8")).toBe("hi");
    expect(statSync(join(projectPath, "replace.txt")).mode & 0o7777).toBe(0o664);
    expect(readdirSync(projectPath).some((name) => name.endsWith(".part"))).toBe(false);
  });

  it("replaces a file whose name is near the 255-byte limit", async () => {
    // 240 bytes, 244 UTF-8 bytes of two-byte characters, and the limit itself.
    // The entry moved aside before the replacement lands must get a name the
    // filesystem still accepts, whatever the length of the name it replaces.
    const names = [`${"a".repeat(236)}.txt`, `${"é".repeat(120)}.txt`, "b".repeat(255)];
    expect(names.map((name) => Buffer.byteLength(name, "utf8"))).toEqual([240, 244, 255]);
    for (const name of names) {
      const first = await upload("", [{ filename: name, content: "ab" }]);
      expect(first.statusCode).toBe(201);
      const second = await upload("", [{ filename: name, content: "c" }]);
      expect(second.statusCode).toBe(201);
      expect(await readFile(join(projectPath, name), "utf8")).toBe("c");
      expect(readdirSync(projectPath).some((entry) => entry.endsWith(".part"))).toBe(false);
    }
  });

  it("answers 404 when the upload directory does not exist", async () => {
    const response = await upload("missing", [{ filename: "a.txt", content: "hi" }]);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "not_found" });
  });

  it("refuses an upload name that is an existing directory", async () => {
    const created = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/mkdir`,
      headers: auth(aliceToken),
      payload: { path: "", name: "docs" },
    });
    expect(created.statusCode).toBe(201);
    const entry = fileEntrySchema.parse((created.json() as { entry: unknown }).entry);
    expect(entry).toMatchObject({ name: "docs", path: "docs", kind: "dir" });
    expect(statSync(join(projectPath, "docs")).mode & 0o7777).toBe(0o2775);

    const response = await upload("", [{ filename: "docs", content: "hi" }]);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "conflict" });
  });

  it("refuses an upload past maxUploadBytes and leaves no partial file", async () => {
    const response = await upload("", [{ filename: "big.txt", content: "abc" }]);
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: "too_large" });
    const names = readdirSync(projectPath);
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(names).not.toContain("big.txt");
  });

  it("keeps a multi-file upload whole when a later file is too large", async () => {
    hookCalls.length = 0;
    const response = await upload("", [
      { filename: "atomic-first.txt", content: "hi" },
      { filename: "atomic-second.txt", content: "too big" },
    ]);
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: "too_large" });
    const names = readdirSync(projectPath);
    expect(names).not.toContain("atomic-first.txt");
    expect(names).not.toContain("atomic-second.txt");
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(0);
  });

  it("keeps nothing when a later file has an invalid name", async () => {
    hookCalls.length = 0;
    const response = await upload("", [
      { filename: "invalid-first.txt", content: "hi" },
      { filename: "", content: "hi" },
    ]);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
    const names = readdirSync(projectPath);
    expect(names).not.toContain("invalid-first.txt");
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(0);
  });

  it("keeps nothing when a later file has a hidden name", async () => {
    hookCalls.length = 0;
    const response = await upload("", [
      { filename: "hidden-first.txt", content: "hi" },
      { filename: "opencode.json", content: "hi" },
    ]);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "forbidden" });
    const names = readdirSync(projectPath);
    expect(names).not.toContain("hidden-first.txt");
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(0);
  });

  it("commits every file of a valid multi-file upload with one hook", async () => {
    hookCalls.length = 0;
    const response = await upload("", [
      { filename: "three-a.txt", content: "a" },
      { filename: "three-b.txt", content: "b" },
      { filename: "three-c.txt", content: "c" },
    ]);
    expect(response.statusCode).toBe(201);
    const body = response.json() as { entries: { name: string }[] };
    expect(body.entries.map((entry) => entry.name)).toEqual([
      "three-a.txt",
      "three-b.txt",
      "three-c.txt",
    ]);
    for (const name of ["three-a.txt", "three-b.txt", "three-c.txt"]) {
      expect(statSync(join(projectPath, name)).isFile()).toBe(true);
    }
    expect(readdirSync(projectPath).some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(1);
  });

  it("keeps one file with the last content when a name repeats", async () => {
    hookCalls.length = 0;
    const response = await upload("", [
      { filename: "twice.txt", content: "hi" },
      { filename: "twice.txt", content: "yo" },
    ]);
    expect(response.statusCode).toBe(201);
    expect(await readFile(join(projectPath, "twice.txt"), "utf8")).toBe("yo");
    const listed = readdirSync(projectPath).filter((name) => name === "twice.txt");
    expect(listed).toEqual(["twice.txt"]);
    expect(hookCalls).toHaveLength(1);
  });

  it("runs two uploads to one project one at a time, so the later one lands last", async () => {
    // The first request stages two parts, the second one. Run interleaved, the
    // second finishes staging first and the first request's rename overwrites
    // it; run one after the other, the second request's content stays.
    const [first, second] = await Promise.all([
      upload("", [
        { filename: "race.txt", content: "a" },
        { filename: "race-other.txt", content: "x" },
      ]),
      upload("", [{ filename: "race.txt", content: "b" }]),
    ]);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(await readFile(join(projectPath, "race.txt"), "utf8")).toBe("b");
    expect(readdirSync(projectPath).some((name) => name.endsWith(".part"))).toBe(false);
  });

  it("delivers the first error and stages nothing when a middle file fails", async () => {
    hookCalls.length = 0;
    const response = await upload("", [
      { filename: "middle-a.txt", content: "hi" },
      { filename: "middle-b.txt", content: "abc" },
      { filename: "middle-c.txt", content: "x" },
    ]);
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: "too_large" });
    const names = readdirSync(projectPath);
    expect(names).not.toContain("middle-a.txt");
    expect(names).not.toContain("middle-c.txt");
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(0);
  });

  it("answers a body that stops before its closing boundary with a client error", async () => {
    hookCalls.length = 0;
    // One complete part, then the body ends without the closing boundary.
    const form = multipart([{ filename: "cut-off.txt", content: "hi" }]);
    const response = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/upload?path=`,
      headers: { ...auth(aliceToken), "content-type": form.contentType },
      payload: form.payload.replace("------desk-test-boundary--\r\n", ""),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: "invalid_request",
      message: "the multipart body is malformed or incomplete",
    });
    const names = readdirSync(projectPath);
    expect(names).not.toContain("cut-off.txt");
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(0);
  });

  it("refuses a request with too many files and stages none of them", async () => {
    hookCalls.length = 0;
    const response = await upload(
      "",
      ["count-a.txt", "count-b.txt", "count-c.txt", "count-d.txt", "count-e.txt"].map((name) => ({
        filename: name,
        content: "a",
      })),
    );
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: "too_large" });
    const names = readdirSync(projectPath);
    expect(names).not.toContain("count-a.txt");
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(0);
  });

  it("refuses a request past the total size cap and stages none of it", async () => {
    hookCalls.length = 0;
    const response = await upload("", [
      { filename: "total-a.txt", content: "hi" },
      { filename: "total-b.txt", content: "hi" },
      { filename: "total-c.txt", content: "hi" },
    ]);
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: "too_large" });
    const names = readdirSync(projectPath);
    expect(names).not.toContain("total-a.txt");
    expect(names).not.toContain("total-c.txt");
    expect(names.some((name) => name.endsWith(".part"))).toBe(false);
    expect(hookCalls).toHaveLength(0);
  });

  it("refuses an empty upload filename", async () => {
    const response = await upload("", [{ filename: "", content: "hi" }]);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
  });

  it("renames a file but refuses the root, .git and separators", async () => {
    await writeFile(join(projectPath, "old.txt"), "hi");

    const root = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: "", name: "new" },
    });
    expect(root.statusCode).toBe(400);

    const gitPath = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: ".git/config", name: "new" },
    });
    expect(gitPath.statusCode).toBe(403);
    expect(gitPath.json()).toMatchObject({ error: "forbidden" });

    const separator = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: "old.txt", name: "b/c" },
    });
    expect(separator.statusCode).toBe(400);

    const renamed = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: "old.txt", name: "renamed.txt" },
    });
    expect(renamed.statusCode).toBe(200);
    const entry = fileEntrySchema.parse((renamed.json() as { entry: unknown }).entry);
    expect(entry).toMatchObject({ name: "renamed.txt", path: "renamed.txt", kind: "file" });
    expect(statSync(join(projectPath, "renamed.txt")).isFile()).toBe(true);
    expect(() => statSync(join(projectPath, "old.txt"))).toThrow();
  });

  it("refuses a rename onto an existing name", async () => {
    await writeFile(join(projectPath, "rename-from.txt"), "hi");
    await writeFile(join(projectPath, "rename-to.txt"), "yo");
    const response = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: "rename-from.txt", name: "rename-to.txt" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "conflict" });
    expect(await readFile(join(projectPath, "rename-from.txt"), "utf8")).toBe("hi");
    expect(await readFile(join(projectPath, "rename-to.txt"), "utf8")).toBe("yo");
  });

  it("removes a file and a directory tree but refuses the root", async () => {
    await writeFile(join(projectPath, "gone.txt"), "hi");
    await mkdirSync(join(projectPath, "tree", "deeper"), { recursive: true });
    writeFileSync(join(projectPath, "tree", "deeper", "leaf.txt"), "hi");

    const root = await route("DELETE", "?path=");
    expect(root.statusCode).toBe(400);

    const gitPath = await route("DELETE", "?path=.git/config");
    expect(gitPath.statusCode).toBe(403);

    const file = await route("DELETE", "?path=gone.txt");
    expect(file.statusCode).toBe(204);
    expect(() => statSync(join(projectPath, "gone.txt"))).toThrow();

    const tree = await route("DELETE", "?path=tree");
    expect(tree.statusCode).toBe(204);
    expect(() => statSync(join(projectPath, "tree"))).toThrow();
  });

  it("refuses mkdir and upload inside .git", async () => {
    const mkdir = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/mkdir`,
      headers: auth(aliceToken),
      payload: { path: ".git", name: "x" },
    });
    expect(mkdir.statusCode).toBe(403);
    expect(mkdir.json()).toMatchObject({ error: "forbidden" });

    const uploaded = await upload(".git", [{ filename: "x.txt", content: "hi" }]);
    expect(uploaded.statusCode).toBe(403);
    expect(uploaded.json()).toMatchObject({ error: "forbidden" });
  });

  it("lists entries with directories first and hides Desk's own entries", async () => {
    writeFileSync(join(projectPath, "opencode.json"), "{}");
    const response = await route("GET", "?path=");
    expect(response.statusCode).toBe(200);
    const body = filesResponseSchema.parse(response.json());
    expect(body.path).toBe("");
    const names = body.entries.map((entry) => entry.name);
    expect(names).not.toContain(".git");
    expect(names).not.toContain("opencode.json");
    expect(names).toContain("a.txt");
    expect(names.indexOf("docs")).toBeLessThan(names.indexOf("a.txt"));
  });

  it("serves a raw file inline or as an attachment with the sandbox CSP", async () => {
    const inline = await route("GET", "/raw?path=a.txt");
    expect(inline.statusCode).toBe(200);
    expect(inline.headers["content-type"]).toMatch(/^text\/plain/);
    expect(inline.headers["content-security-policy"]).toBe(SANDBOX_CSP);
    expect(inline.headers["x-content-type-options"]).toBe("nosniff");
    expect(inline.headers["cache-control"]).toBe("no-store");
    expect(inline.headers["content-length"]).toBe("2");
    expect(inline.headers["content-disposition"]).toBe("inline; filename*=UTF-8''a.txt");
    expect(inline.body).toBe("hi");

    const download = await route("GET", "/raw?path=a.txt&download=1");
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-disposition"]).toBe("attachment; filename*=UTF-8''a.txt");
  });

  it("uses application/octet-stream for an unknown extension", async () => {
    await writeFile(join(projectPath, "x.unknownext"), "hi");
    const response = await route("GET", "/raw?path=x.unknownext");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/octet-stream");
  });

  it("refuses a symlink that leaves the project", async () => {
    await symlink("/etc/passwd", join(projectPath, "passwd-link"));
    const response = await route("GET", "/raw?path=passwd-link");
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "forbidden" });
  });

  it("refuses a link to an outside directory on every route and leaves it untouched", async () => {
    // A link inside the project naming a directory outside it: every route
    // refuses it with the answer today's checks give — 403 while the target
    // exists — and the outside directory keeps exactly its own entries.
    const outside = join(homeRoot, "outside-anchor");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "keep.txt"), "outside\n");
    writeFileSync(join(outside, "doc.pdf"), "%PDF-1.4\n");
    await symlink(outside, join(projectPath, "link"));
    try {
      const responses = [
        await route("GET", "?path=link"),
        await route("GET", "/raw?path=link/keep.txt"),
        await route("GET", "/preview?path=link/doc.pdf"),
        await app.inject({
          method: "POST",
          url: `/api/projects/${PROJECT}/files/mkdir`,
          headers: auth(aliceToken),
          payload: { path: "link", name: "made" },
        }),
        await upload("link", [{ filename: "up.txt", content: "hi" }]),
        await app.inject({
          method: "POST",
          url: `/api/projects/${PROJECT}/files/rename`,
          headers: auth(aliceToken),
          payload: { path: "link/keep.txt", name: "moved.txt" },
        }),
        await route("DELETE", "?path=link/keep.txt"),
      ];
      // A listing whose path continues through the link is judged, not
      // kind-checked: the chain opens the outside directory and its entry,
      // and the judgment answers 403 whatever the target is.
      const through = await route("GET", "?path=link/keep.txt");
      expect(through.statusCode).toBe(403);
      expect(through.json()).toMatchObject({ error: "forbidden" });

      // Rename cannot cross directories at all, so a rename into the link is
      // refused structurally, before any containment question arises.
      const cross = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/rename`,
        headers: auth(aliceToken),
        payload: { path: "a.txt", name: "link/moved.txt" },
      });
      expect(cross.statusCode).toBe(400);
      expect(cross.json()).toMatchObject({ error: "invalid_request" });

      for (const [index, response] of responses.entries()) {
        expect(response.statusCode, `response ${index}`).toBe(403);
        expect(response.json()).toMatchObject({ error: "forbidden" });
      }
      expect(readdirSync(outside).sort()).toEqual(["doc.pdf", "keep.txt"]);
      expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("outside\n");

      // Removing the link itself is allowed: the link is what disappears.
      const removed = await route("DELETE", "?path=link");
      expect(removed.statusCode).toBe(204);
      expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("lists and reads through a link that stays inside the project", async () => {
    mkdirSync(join(projectPath, "inside-dir"), { recursive: true });
    writeFileSync(join(projectPath, "inside-dir", "note.txt"), "inside\n");
    await symlink("inside-dir", join(projectPath, "alias"));
    try {
      const listed = await route("GET", "?path=alias");
      expect(listed.statusCode).toBe(200);
      const body = filesResponseSchema.parse(listed.json());
      expect(body.entries.map((entry) => entry.name)).toEqual(["note.txt"]);

      const raw = await route("GET", "/raw?path=alias/note.txt");
      expect(raw.statusCode).toBe(200);
      expect(raw.body).toBe("inside\n");
    } finally {
      rmSync(join(projectPath, "inside-dir"), { recursive: true, force: true });
      rmSync(join(projectPath, "alias"), { force: true });
    }
  });

  // The link table, as the routes answer it after the anchor: the judgment
  // runs before any kind is decided, so an existing outside target answers
  // 403 on every route that can complete the open, a missing or dangling one
  // 404, and rename and remove act on the link itself (200) whatever it
  // points to. A route whose open cannot complete through a to-file link —
  // the second component below a file answers ENOTDIR — keeps that answer.
  it("answers the link table for every kind of outside target", async () => {
    for (const [kind, linkTarget, exists] of [
      ["file", join(homeRoot, "edge-file.txt"), true],
      ["directory", join(homeRoot, "edge-dir"), true],
      ["missing", join(homeRoot, "edge-missing"), false],
    ] as const) {
      mkdirSync(join(projectPath, "plain"), { recursive: true });
      writeFileSync(join(projectPath, "plain", "in.txt"), "in\n");
      if (kind === "directory") {
        mkdirSync(linkTarget, { recursive: true });
        writeFileSync(join(linkTarget, "inside.txt"), "inside\n");
        writeFileSync(join(linkTarget, "inside.pdf"), "%PDF-1.4\n");
      }
      if (kind === "file") writeFileSync(linkTarget, "outside\n");
      await symlink(linkTarget, join(projectPath, "edge.pdf"));
      try {
        // The judged routes: an existing target is 403, a missing one 404.
        const cells: [string, number, Awaited<ReturnType<typeof route>>][] = [
          ["list", exists ? 403 : 404, await route("GET", "?path=edge.pdf")],
          ["raw", exists ? 403 : 404, await route("GET", "/raw?path=edge.pdf")],
          ["preview", exists ? 403 : 404, await route("GET", "/preview?path=edge.pdf")],
          [
            "mkdir",
            exists ? 403 : 404,
            await app.inject({
              method: "POST",
              url: `/api/projects/${PROJECT}/files/mkdir`,
              headers: auth(aliceToken),
              payload: { path: "edge.pdf", name: "made" },
            }),
          ],
          [
            "upload",
            exists ? 403 : 404,
            await upload("edge.pdf", [{ filename: "up.txt", content: "hi" }]),
          ],
          [
            "rename-in",
            exists ? 403 : 404,
            await app.inject({
              method: "POST",
              url: `/api/projects/${PROJECT}/files/rename`,
              headers: auth(aliceToken),
              payload: { path: "edge.pdf/inside.txt", name: "moved.txt" },
            }),
          ],
          ["remove-in", exists ? 403 : 404, await route("DELETE", "?path=edge.pdf/inside.txt")],
        ];
        for (const [cell, expected, response] of cells) {
          expect(response.statusCode, cell).toBe(expected);
        }
        // Every path below the link answers the link's 403, whether the
        // entry below it exists or not and whatever the target is: the chain
        // judges the link's descriptor before it opens anything through it.
        // Preview is the one partial exception, decided by the route itself
        // before any open: a name it would not open answers its 415 by the
        // extension.
        if (kind === "directory") {
          expect((await route("GET", "/raw?path=edge.pdf/inside.txt")).statusCode).toBe(403);
          expect((await route("GET", "/preview?path=edge.pdf/inside.pdf")).statusCode).toBe(403);
          expect((await route("GET", "/raw?path=edge.pdf/absent.txt")).statusCode).toBe(403);
          expect((await route("GET", "?path=edge.pdf/absent.txt")).statusCode).toBe(403);
          expect((await route("GET", "?path=edge.pdf")).statusCode).toBe(403);
        }
        if (kind === "file") {
          expect((await route("GET", "/raw?path=edge.pdf/inside.txt")).statusCode).toBe(403);
          expect((await route("GET", "/preview?path=edge.pdf/inside.pdf")).statusCode).toBe(403);
          expect((await route("GET", "/preview?path=edge.pdf/inside.txt")).statusCode).toBe(415);
          expect((await route("GET", "?path=edge.pdf/inside.txt")).statusCode).toBe(403);
        }

        // Rename and remove act on the link itself, whatever it points to.
        const renamed = await app.inject({
          method: "POST",
          url: `/api/projects/${PROJECT}/files/rename`,
          headers: auth(aliceToken),
          payload: { path: "edge.pdf", name: "edge-moved.pdf" },
        });
        expect(renamed.statusCode).toBe(200);
        expect(lstatSync(join(projectPath, "edge-moved.pdf")).isSymbolicLink()).toBe(true);
        const removed = await route("DELETE", "?path=edge-moved.pdf");
        expect(removed.statusCode).toBe(204);

        // A rename INTO the link is structural (rename never crosses a
        // directory), so it answers 400 before any containment question.
        if (exists) {
          await symlink(linkTarget, join(projectPath, "edge.pdf"));
          const cross = await app.inject({
            method: "POST",
            url: `/api/projects/${PROJECT}/files/rename`,
            headers: auth(aliceToken),
            payload: { path: "plain/in.txt", name: "edge.pdf/moved.txt" },
          });
          expect(cross.statusCode).toBe(400);
          const planted = await route("DELETE", "?path=edge.pdf");
          expect(planted.statusCode).toBe(204);
        }
      } finally {
        rmSync(join(projectPath, "edge.pdf"), { force: true });
        rmSync(join(projectPath, "edge-moved.pdf"), { force: true, recursive: true });
        rmSync(linkTarget, { force: true, recursive: true });
        rmSync(join(projectPath, "plain"), { recursive: true, force: true });
      }
    }
  });

  // Rename and remove of a link that leaves the project act on the link
  // itself and never open its target: they answer success whatever the link
  // points to, and the target keeps its bytes after every call. These
  // answers predate this round and do not change with it, so the test is
  // green on the base — there is no red to show.
  it("rename and remove of an outside link answer the link itself and leave its target untouched", async () => {
    const outside = join(homeRoot, "rr-outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "keep.txt"), "known bytes\n");
    const socketPath = join(homeRoot, "rr-socket");
    const server = createNetServer();
    await new Promise<void>((listening) => server.listen(socketPath, listening));
    await symlink(join(homeRoot, "rr-nowhere"), join(projectPath, "rr-dangling"));
    await symlink(outside, join(projectPath, "rr-folder"));
    await symlink(socketPath, join(projectPath, "rr-sock"));
    // The target's state after every call: the folder and its file keep
    // their bytes, the absent target stays absent, the socket file stays a
    // socket.
    const targetIntact = (name: string) => {
      if (name === "rr-folder") {
        expect(readdirSync(outside).sort(), name).toEqual(["keep.txt"]);
        expect(readFileSync(join(outside, "keep.txt"), "utf8"), name).toBe("known bytes\n");
      }
      if (name === "rr-dangling") {
        expect(() => lstatSync(join(homeRoot, "rr-nowhere")), name).toThrow();
      }
      if (name === "rr-sock") expect(lstatSync(socketPath).isSocket(), name).toBe(true);
    };
    try {
      for (const name of ["rr-folder", "rr-dangling", "rr-sock"]) {
        // Rename answers success: the old name is gone, the new one is a
        // link, and the target is untouched.
        const renamed = await app.inject({
          method: "POST",
          url: `/api/projects/${PROJECT}/files/rename`,
          headers: auth(aliceToken),
          payload: { path: name, name: `${name}-moved` },
        });
        expect(renamed.statusCode, name).toBe(200);
        expect(() => lstatSync(join(projectPath, name)), name).toThrow();
        expect(lstatSync(join(projectPath, `${name}-moved`)).isSymbolicLink(), name).toBe(true);
        targetIntact(name);

        // The same on the way back.
        const back = await app.inject({
          method: "POST",
          url: `/api/projects/${PROJECT}/files/rename`,
          headers: auth(aliceToken),
          payload: { path: `${name}-moved`, name },
        });
        expect(back.statusCode, name).toBe(200);
        expect(lstatSync(join(projectPath, name)).isSymbolicLink(), name).toBe(true);
        targetIntact(name);

        // Remove answers success and the link is gone; the target is
        // untouched.
        const removed = await route("DELETE", `?path=${name}`);
        expect(removed.statusCode, name).toBe(204);
        expect(() => lstatSync(join(projectPath, name)), name).toThrow();
        targetIntact(name);
      }
    } finally {
      server.close();
      rmSync(socketPath, { force: true });
      rmSync(outside, { recursive: true, force: true });
      for (const name of ["rr-folder", "rr-dangling", "rr-sock"]) {
        rmSync(join(projectPath, name), { force: true });
        rmSync(join(projectPath, `${name}-moved`), { force: true });
      }
    }
  });

  it("a dangling link answers 404 where an existing outside file answers 403", async () => {
    // The 404 reveals only that nothing exists to open; the 403 reveals an
    // outside target that exists. Both are Desk's words, never a raw error.
    await symlink(join(homeRoot, "nowhere-anchor"), join(projectPath, "dangling"));
    writeFileSync(join(homeRoot, "anchor-target.txt"), "outside\n");
    await symlink(join(homeRoot, "anchor-target.txt"), join(projectPath, "existing"));
    try {
      const missing = await route("GET", "/raw?path=dangling");
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toMatchObject({ error: "not_found" });

      const outside = await route("GET", "/raw?path=existing");
      expect(outside.statusCode).toBe(403);
      expect(outside.json()).toMatchObject({ error: "forbidden" });
    } finally {
      rmSync(join(projectPath, "dangling"), { force: true });
      rmSync(join(projectPath, "existing"), { force: true });
      rmSync(join(homeRoot, "anchor-target.txt"), { force: true });
    }
  });

  // The existence oracle's other half: a link whose target exists but the
  // account cannot open. A listing answers the open's EACCES 403; the
  // routes whose open cannot complete answer the same 404 a missing target
  // gets. No route tells more than that.
  it("a link to a target that exists but cannot be opened answers 403 on a listing and 404 elsewhere", async () => {
    const outsideDir = join(homeRoot, "locked-oracle");
    const outsideFile = join(homeRoot, "locked-oracle.txt");
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, "inside.txt"), "inside\n");
    writeFileSync(outsideFile, "outside\n");
    chmodSync(outsideDir, 0o000);
    chmodSync(outsideFile, 0o000);
    await symlink(outsideDir, join(projectPath, "locked-dir"));
    await symlink(outsideFile, join(projectPath, "locked-file.pdf"));
    try {
      const listed = await route("GET", "?path=locked-dir");
      expect(listed.statusCode).toBe(403);
      expect(listed.json()).toMatchObject({ error: "forbidden" });

      expect((await route("GET", "/raw?path=locked-file.pdf")).statusCode).toBe(404);
      expect((await route("GET", "/preview?path=locked-file.pdf")).statusCode).toBe(404);
      const made = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/mkdir`,
        headers: auth(aliceToken),
        payload: { path: "locked-dir", name: "made" },
      });
      expect(made.statusCode).toBe(404);
      const uploaded = await upload("locked-dir", [{ filename: "up.txt", content: "hi" }]);
      expect(uploaded.statusCode).toBe(404);

      // A target path that passes through the unopenable folder: the open
      // answers EACCES, the listing maps it to the same 403, the rest 404.
      await symlink(join(outsideDir, "inside.txt"), join(projectPath, "locked-below"));
      const belowListed = await route("GET", "?path=locked-below");
      expect(belowListed.statusCode).toBe(403);
      expect(belowListed.json()).toMatchObject({ error: "forbidden" });
      expect((await route("GET", "/raw?path=locked-below")).statusCode).toBe(404);
      const belowMade = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/mkdir`,
        headers: auth(aliceToken),
        payload: { path: "locked-below", name: "made" },
      });
      expect(belowMade.statusCode).toBe(404);
    } finally {
      rmSync(join(projectPath, "locked-below"), { force: true });
      chmodSync(outsideDir, 0o755);
      chmodSync(outsideFile, 0o644);
      rmSync(join(projectPath, "locked-dir"), { force: true });
      rmSync(join(projectPath, "locked-file.pdf"), { force: true });
      rmSync(outsideDir, { recursive: true, force: true });
      rmSync(outsideFile, { force: true });
    }
  });

  // A folder the desk account cannot change answers the route's 403, never
  // a 500; the mode is restored so the project stays clean.
  it("mkdir in a folder the account cannot change answers 403", async () => {
    const locked = join(projectPath, "locked");
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, "kept.txt"), "kept");
    chmodSync(locked, 0o500);
    try {
      const made = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/mkdir`,
        headers: auth(aliceToken),
        payload: { path: "locked", name: "made" },
      });
      expect(made.statusCode).toBe(403);
      expect(made.json()).toMatchObject({
        error: "forbidden",
        message: "this folder cannot be changed",
      });
      expect(existsSync(join(locked, "made"))).toBe(false);
    } finally {
      chmodSync(locked, 0o755);
      rmSync(locked, { recursive: true, force: true });
    }
  });

  // A link whose target path cannot be resolved answers the open's own
  // error, before there is any descriptor to judge; item 1's judgment does
  // not reach it, and none of these cells changes with it.
  it("a link whose target path passes through a non-directory or a missing entry", async () => {
    const outsideFile = join(homeRoot, "nd-file.txt");
    writeFileSync(outsideFile, "outside\n");
    const lockedFile = join(homeRoot, "nd-locked.txt");
    writeFileSync(lockedFile, "outside\n");
    await symlink(`${outsideFile}/absent`, join(projectPath, "through-file"));
    await symlink(`${lockedFile}/absent`, join(projectPath, "through-locked-file"));
    await symlink(join(homeRoot, "nd-nowhere", "deeper"), join(projectPath, "through-missing"));
    // Two more states the open refuses before any descriptor: a target name
    // over the filesystem's component limit, and a pair of links that loop.
    await symlink(join(homeRoot, `${"x".repeat(300)}`), join(projectPath, "over-long"));
    await symlink("loop-b", join(projectPath, "loop-a"));
    await symlink("loop-a", join(projectPath, "loop-b"));
    chmodSync(lockedFile, 0o000);
    try {
      for (const [name, listed] of [
        ["through-file", 400],
        ["through-locked-file", 400],
        ["through-missing", 404],
        ["over-long", 404],
        ["loop-a", 404],
      ] as const) {
        const listing = await route("GET", `?path=${name}`);
        expect(listing.statusCode, name).toBe(listed);
        if (listed === 400) {
          expect(listing.json()).toMatchObject({ error: "invalid_request" });
        }
        expect((await route("GET", `/raw?path=${name}`)).statusCode).toBe(404);
        const made = await app.inject({
          method: "POST",
          url: `/api/projects/${PROJECT}/files/mkdir`,
          headers: auth(aliceToken),
          payload: { path: name, name: "made" },
        });
        expect(made.statusCode, name).toBe(404);
        const uploadAnswer = await upload(name, [{ filename: "up.txt", content: "hi" }]);
        expect(uploadAnswer.statusCode, name).toBe(404);
      }
    } finally {
      chmodSync(lockedFile, 0o644);
      rmSync(join(projectPath, "through-file"), { force: true });
      rmSync(join(projectPath, "through-locked-file"), { force: true });
      rmSync(join(projectPath, "through-missing"), { force: true });
      rmSync(join(projectPath, "over-long"), { force: true });
      rmSync(join(projectPath, "loop-a"), { force: true });
      rmSync(join(projectPath, "loop-b"), { force: true });
      rmSync(outsideFile, { force: true });
      rmSync(lockedFile, { force: true });
    }
  });

  // A link to an outside socket: the open answers ENXIO before there is any
  // descriptor to judge, and that is a little the answers tell about the
  // target (raw "not a file", a listing "not a folder", the writes 404).
  it("a link to an outside socket answers the open's own error", async () => {
    const socketPath = join(homeRoot, "nd-socket");
    const server = createServer();
    await new Promise<void>((listening) => server.listen(socketPath, listening));
    await symlink(socketPath, join(projectPath, "to-sock"));
    try {
      const raw = await route("GET", "/raw?path=to-sock");
      expect(raw.statusCode).toBe(400);
      expect(raw.json()).toMatchObject({ error: "invalid_request" });

      const listed = await route("GET", "?path=to-sock");
      expect(listed.statusCode).toBe(400);
      expect(listed.json()).toMatchObject({ error: "invalid_request" });

      const made = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/mkdir`,
        headers: auth(aliceToken),
        payload: { path: "to-sock", name: "made" },
      });
      expect(made.statusCode).toBe(404);
    } finally {
      server.close();
      rmSync(join(projectPath, "to-sock"), { force: true });
      rmSync(socketPath, { force: true });
    }
  });

  // A path that leaves the project and comes back through a second link is
  // refused like any path below a link that leaves: the chain judges the
  // first descriptor outside before it opens anything through it.
  it("a path that leaves the project and comes back answers 403", async () => {
    const outside = join(homeRoot, "back-outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(projectPath, "keep.txt"), "own\n");
    await symlink(join(projectPath, "keep.txt"), join(outside, "back"));
    await symlink(outside, join(projectPath, "l"));
    try {
      const raw = await route("GET", "/raw?path=l/back");
      expect(raw.statusCode).toBe(403);
      expect(raw.json()).toMatchObject({ error: "forbidden" });

      const listed = await route("GET", "?path=l/back");
      expect(listed.statusCode).toBe(403);
      expect(listed.json()).toMatchObject({ error: "forbidden" });

      // The content stayed where it is; nothing was served from it.
      expect(readFileSync(join(projectPath, "keep.txt"), "utf8")).toBe("own\n");
    } finally {
      rmSync(join(projectPath, "l"), { force: true });
      rmSync(join(outside, "back"), { force: true });
      rmSync(outside, { recursive: true, force: true });
      rmSync(join(projectPath, "keep.txt"), { force: true });
    }
  });

  it("a socket and an over-long segment answer in Desk's words", async () => {
    // A Unix domain socket at a path: the open in file mode answers ENXIO,
    // which the old stat-based code answered as "not a file".
    const socketPath = join(projectPath, "sock.pdf");
    const server = createServer();
    await new Promise<void>((listening) => server.listen(socketPath, listening));
    // The socket file exists while the server listens; closing it unlinks
    // the path, so it stays open for the requests below.
    expect(lstatSync(socketPath).isSocket()).toBe(true);
    const long = `${"long".repeat(64)}x`; // 257 bytes: over the filesystem's 255
    try {
      const raw = await route("GET", "/raw?path=sock.pdf");
      expect(raw.statusCode).toBe(400);
      expect(raw.json()).toMatchObject({ error: "invalid_request" });

      const preview = await route("GET", "/preview?path=sock.pdf");
      expect(preview.statusCode).toBe(400);
      expect(preview.json()).toMatchObject({ error: "invalid_request" });

      const listed = await route("GET", "?path=sock.pdf");
      expect(listed.statusCode).toBe(400);
      expect(listed.json()).toMatchObject({ error: "invalid_request" });

      const renamed = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/rename`,
        headers: auth(aliceToken),
        payload: { path: "sock.pdf", name: "sock-moved.pdf" },
      });
      expect(renamed.statusCode).toBe(200);
      const removed = await route("DELETE", "?path=sock-moved.pdf");
      expect(removed.statusCode).toBe(204);

      // A segment over 255 bytes: ENAMETOOLONG, answered 404 as before.
      writeFileSync(join(projectPath, "short.txt"), "x\n");
      expect((await route("GET", `/raw?path=${long}`)).statusCode).toBe(404);
      expect((await route("GET", `/preview?path=${long}.pdf`)).statusCode).toBe(404);
      expect((await route("GET", `?path=${long}`)).statusCode).toBe(404);
      const mkdirLong = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/mkdir`,
        headers: auth(aliceToken),
        payload: { path: long, name: "made" },
      });
      expect(mkdirLong.statusCode).toBe(404);
      const renameLong = await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/rename`,
        headers: auth(aliceToken),
        payload: { path: `${long}/a.txt`, name: "b.txt" },
      });
      expect(renameLong.statusCode).toBe(404);
      expect((await route("DELETE", `?path=${long}/a.txt`)).statusCode).toBe(404);
      expect((await route("GET", "/raw?path=short.txt")).statusCode).toBe(200);
    } finally {
      server.close();
      rmSync(socketPath, { force: true });
      rmSync(join(projectPath, "sock-moved.pdf"), { force: true });
      rmSync(join(projectPath, "short.txt"), { force: true });
    }
  });

  it("a commit refused between the stage and the commit leaves no part file", async () => {
    // The staged part's parent descriptor is held from the stage to the
    // commit; renaming the folder out of the project between the two moves
    // its real path outside, and the commit's judgment refuses. The part is
    // removed through the held descriptor before it closes.
    mkdirSync(join(projectPath, "late"), { recursive: true });
    const body = new PassThrough();
    const response = app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/upload?path=late`,
      headers: { ...auth(aliceToken), "content-type": "multipart/form-data; boundary=desk" },
      payload: body,
    });
    body.write(
      "--desk\r\n" +
        'Content-Disposition: form-data; name="files"; filename="late.txt"\r\n' +
        "Content-Type: text/plain\r\n\r\n" +
        "hi\r\n" +
        "--desk\r\n",
    );
    // The stage is done when its temporary file exists: the held parent
    // descriptor exists from that moment on.
    const partPath = await vi.waitFor(async () => {
      const parts = readdirSync(join(projectPath, "late")).filter((name) => name.endsWith(".part"));
      if (parts.length === 0) throw new Error("the stage has not run yet");
      return join(projectPath, "late", parts[0] as string);
    });
    expect(readFileSync(partPath, "utf8")).toBe("hi");
    const movedTo = join(homeRoot, "late-moved");
    rmSync(movedTo, { recursive: true, force: true });
    renameSync(join(projectPath, "late"), movedTo);
    try {
      body.write("--desk--\r\n");
      body.end();
      const answered = await response;
      expect(answered.statusCode).toBe(403);
      expect(answered.json()).toMatchObject({ error: "forbidden" });
      expect(readdirSync(movedTo).filter((name) => name.endsWith(".part"))).toEqual([]);
    } finally {
      // The body ends whatever happened above: an unterminated multipart body
      // would hold the project's upload queue forever.
      body.end();
      await response.catch(() => {});
      rmSync(movedTo, { recursive: true, force: true });
    }
  });

  it("never serves Git metadata through raw or preview", async () => {
    const raw = await route("GET", "/raw?path=.git/config");
    expect(raw.statusCode).toBe(403);
    expect(raw.json()).toMatchObject({ error: "forbidden" });

    const preview = await route("GET", "/preview?path=.git/report.pdf");
    expect(preview.statusCode).toBe(403);
    expect(preview.json()).toMatchObject({ error: "forbidden" });
  });

  it("refuses an encoded traversal in the query", async () => {
    const response = await route("GET", "/raw?path=%2e%2e%2fetc%2fpasswd");
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_request" });
  });

  it("returns a PDF preview and refuses files that do not preview", async () => {
    await writeFile(join(projectPath, "report.pdf"), "%PDF-1.4\n");
    const pdf = await route("GET", "/preview?path=report.pdf");
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-security-policy"]).toBe(SANDBOX_CSP);
    expect(pdf.headers["content-disposition"]).toBe("inline; filename*=UTF-8''report.pdf");
    expect(pdf.body).toBe("%PDF-1.4\n");

    for (const path of ["README.md", "shot.png", "data.csv", "a.txt"]) {
      const response = await route("GET", `/preview?path=${path}`);
      expect(response.statusCode).toBe(415);
      expect(response.json()).toMatchObject({ error: "unsupported" });
    }
  });

  it("converts an office file once and serves the cached PDF", async () => {
    const binDir = await mkdtemp(join(tmpdir(), "desk-routes-soffice-"));
    const counter = join(binDir, "calls.txt");
    const passThrough = join(binDir, "desk-confine-passthrough");
    await writeFile(
      passThrough,
      [
        "#!/bin/sh",
        'while [ "$#" -gt 0 ]; do',
        '  if [ "$1" = "--" ]; then',
        "    shift",
        '    exec "$@"',
        "  fi",
        "  shift",
        "done",
        "exit 125",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    confineState.program = passThrough;
    await writeFile(
      join(binDir, "soffice"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
fs.appendFileSync(${JSON.stringify(counter)}, "x");
const args = process.argv.slice(2);
const outdir = args[args.indexOf("--outdir") + 1];
const source = args[args.length - 1];
fs.writeFileSync(path.join(outdir, path.basename(source, path.extname(source)) + ".pdf"), "%PDF-1.4\\nfake\\n");
`,
      { mode: 0o755 },
    );
    const savedPath = process.env.PATH;
    process.env.PATH = `${binDir}:${savedPath ?? ""}`;
    try {
      const fixture = fileURLToPath(new URL("../previews/fixtures/minimal.docx", import.meta.url));
      await copyFile(fixture, join(projectPath, "brief.docx"));

      const first = await route("GET", "/preview?path=brief.docx");
      expect(first.statusCode).toBe(200);
      expect(first.headers["content-type"]).toBe("application/pdf");
      expect(first.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
      expect(await readFile(counter, "utf8")).toBe("x");

      const second = await route("GET", "/preview?path=brief.docx");
      expect(second.statusCode).toBe(200);
      expect(second.headers["content-type"]).toBe("application/pdf");
      expect(second.rawPayload.equals(first.rawPayload)).toBe(true);
      // The cached PDF is served; the converter is not started a second time.
      expect(await readFile(counter, "utf8")).toBe("x");
    } finally {
      confineState.program = "";
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      await rm(binDir, { recursive: true, force: true });
    }
  });

  it("never serves hidden entry content and refuses hidden write names", async () => {
    writeFileSync(join(projectPath, "opencode.json"), "{}");
    const raw = await route("GET", "/raw?path=opencode.json");
    expect(raw.statusCode).toBe(404);
    expect(raw.json()).toMatchObject({ error: "not_found" });

    const previewJson = await route("GET", "/preview?path=opencode.json");
    expect(previewJson.statusCode).toBe(404);
    expect(previewJson.json()).toMatchObject({ error: "not_found" });

    mkdirSync(join(projectPath, ".opencode"), { recursive: true });
    writeFileSync(join(projectPath, ".opencode", "x.pdf"), "%PDF-1.4\n");
    const previewPdf = await route("GET", "/preview?path=.opencode/x.pdf");
    expect(previewPdf.statusCode).toBe(404);
    expect(previewPdf.json()).toMatchObject({ error: "not_found" });

    writeFileSync(join(projectPath, ".opencode", "x.docx"), "not a document");
    const previewOffice = await route("GET", "/preview?path=.opencode/x.docx");
    expect(previewOffice.statusCode).toBe(404);

    const uploaded = await upload("", [{ filename: "opencode.jsonc", content: "{}" }]);
    expect(uploaded.statusCode).toBe(403);
    expect(uploaded.json()).toMatchObject({ error: "forbidden" });

    const created = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/mkdir`,
      headers: auth(aliceToken),
      payload: { path: "", name: "opencode.jsonc" },
    });
    expect(created.statusCode).toBe(403);
    expect(created.json()).toMatchObject({ error: "forbidden" });

    await writeFile(join(projectPath, "hidden-source.txt"), "hi");
    const renamed = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: "hidden-source.txt", name: "opencode.json" },
    });
    expect(renamed.statusCode).toBe(403);
    expect(renamed.json()).toMatchObject({ error: "forbidden" });

    // Removal stays allowed so the user can delete a file the agent created.
    const removed = await route("DELETE", "?path=opencode.json");
    expect(removed.statusCode).toBe(204);
  });

  it("refuses writes anywhere under a hidden directory", async () => {
    mkdirSync(join(projectPath, ".opencode"), { recursive: true });

    const created = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/mkdir`,
      headers: auth(aliceToken),
      payload: { path: ".opencode", name: "sub" },
    });
    expect(created.statusCode).toBe(403);
    expect(created.json()).toMatchObject({ error: "forbidden" });
    expect(statSync(join(projectPath, ".opencode"), { throwIfNoEntry: false })?.isDirectory()).toBe(
      true,
    );
    expect(() => statSync(join(projectPath, ".opencode", "sub"))).toThrow();

    const uploaded = await upload(".opencode", [{ filename: "secret.txt", content: "hi" }]);
    expect(uploaded.statusCode).toBe(403);
    expect(uploaded.json()).toMatchObject({ error: "forbidden" });
    expect(() => statSync(join(projectPath, ".opencode", "secret.txt"))).toThrow();

    // Rename cannot move across directories (the new name is a leaf), so the
    // closest reachable target is a file inside the hidden directory.
    await writeFile(join(projectPath, ".opencode", "move-me.txt"), "hi");
    const renamedInside = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: ".opencode/move-me.txt", name: "moved.txt" },
    });
    expect(renamedInside.statusCode).toBe(403);
    expect(renamedInside.json()).toMatchObject({ error: "forbidden" });
    expect(await readFile(join(projectPath, ".opencode", "move-me.txt"), "utf8")).toBe("hi");

    writeFileSync(join(projectPath, "opencode.json"), "{}");
    const renamedSource = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: "opencode.json", name: "notes.txt" },
    });
    expect(renamedSource.statusCode).toBe(403);
    expect(renamedSource.json()).toMatchObject({ error: "forbidden" });
    expect(await readFile(join(projectPath, "opencode.json"), "utf8")).toBe("{}");

    writeFileSync(join(projectPath, ".opencode", "x"), "hi");
    const removed = await route("DELETE", "?path=.opencode/x");
    expect(removed.statusCode).toBe(204);
  });

  it("never serves hidden content reached through a project-internal symlink", async () => {
    mkdirSync(join(projectPath, ".opencode"), { recursive: true });
    writeFileSync(join(projectPath, ".opencode", "secret.json"), "{}");
    writeFileSync(join(projectPath, ".opencode", "secret.docx"), "not a document");
    writeFileSync(join(projectPath, "opencode.json"), "{}");

    await symlink(".opencode", join(projectPath, "alias"));
    const aliasRaw = await route("GET", "/raw?path=alias/secret.json");
    expect(aliasRaw.statusCode).toBe(404);
    expect(aliasRaw.json()).toMatchObject({ error: "not_found" });

    await symlink("opencode.json", join(projectPath, "notes.txt"));
    const notes = await route("GET", "/raw?path=notes.txt");
    expect(notes.statusCode).toBe(404);
    expect(notes.json()).toMatchObject({ error: "not_found" });

    await symlink(".opencode/secret.docx", join(projectPath, "alias.docx"));
    const office = await route("GET", "/preview?path=alias.docx");
    expect(office.statusCode).toBe(404);
    expect(office.json()).toMatchObject({ error: "not_found" });
  });

  it("calls afterWrite after each successful write and not after a failed upload", async () => {
    hookCalls.length = 0;
    const uploaded = await upload("", [{ filename: "hook-upload.txt", content: "hi" }]);
    expect(uploaded.statusCode).toBe(201);
    expect(hookCalls).toHaveLength(1);
    const created = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/mkdir`,
      headers: auth(aliceToken),
      payload: { path: "", name: "hook-dir" },
    });
    expect(created.statusCode).toBe(201);
    expect(hookCalls).toHaveLength(2);
    await writeFile(join(projectPath, "hook-old.txt"), "hi");
    const renamed = await app.inject({
      method: "POST",
      url: `/api/projects/${PROJECT}/files/rename`,
      headers: auth(aliceToken),
      payload: { path: "hook-old.txt", name: "hook-new.txt" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(hookCalls).toHaveLength(3);
    const removed = await route("DELETE", "?path=hook-new.txt");
    expect(removed.statusCode).toBe(204);
    expect(hookCalls).toHaveLength(4);

    for (const call of hookCalls) {
      expect(call.userId).toBe("01");
      // The hook receives the project id; the snapshot it triggers opens the
      // project through the one opener itself.
      expect(call.projectId).toBe(PROJECT);
    }

    hookCalls.length = 0;
    const failed = await upload("", [{ filename: "hook-big.txt", content: "abc" }]);
    expect(failed.statusCode).toBe(413);
    expect(hookCalls).toHaveLength(0);
  });

  it("never shows another user's project through any file route", async () => {
    const responses = [
      await route("GET", "?path=", bobToken),
      await upload("", [{ filename: "x.txt", content: "hi" }], bobToken),
      await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/mkdir`,
        headers: auth(bobToken),
        payload: { path: "", name: "x" },
      }),
      await app.inject({
        method: "POST",
        url: `/api/projects/${PROJECT}/files/rename`,
        headers: auth(bobToken),
        payload: { path: "a.txt", name: "b.txt" },
      }),
      await route("DELETE", "?path=a.txt", bobToken),
      await route("GET", "/raw?path=a.txt", bobToken),
      await route("GET", "/preview?path=report.pdf", bobToken),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: "not_found" });
    }
  });
});
