import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { copyFile, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      // A listing whose path continues through the link names a file, so it
      // keeps the plain file answer (400, not a folder) — nothing is listed.
      const through = await route("GET", "?path=link/keep.txt");
      expect(through.statusCode).toBe(400);
      expect(through.json()).toMatchObject({ error: "invalid_request" });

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
