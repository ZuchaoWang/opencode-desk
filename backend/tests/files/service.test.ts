import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { type AppConfig, appConfigSchema } from "@desk/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type UserContext, userContext } from "../../src/common/config.js";
import { DeskError } from "../../src/common/errors.js";
import { createFileService } from "../../src/files/service.js";
import { createProjectService, type ProjectService } from "../../src/projects/service.js";

// Covers the upload seam that the HTTP tests cannot reach deterministically:
// the target changes or the final rename fails after the stream was consumed.
let homeRoot: string;
let user: UserContext;
let projects: ProjectService;
let projectDir: string;

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-file-service-"));
  const config: AppConfig = appConfigSchema.parse({
    homeRoot,
    users: [
      {
        username: "alice",
        id: "01",
        passwordHash: "scrypt$32768$8$1$c2FsdA==$aGFzaA==",
        uid: 1001,
        gid: 2001,
        opencodeUrl: "http://127.0.0.1:4096",
      },
    ],
  });
  user = userContext(config, config.users[0] as (typeof config.users)[number]);
  projects = createProjectService();
  await projects.create(user, "p");
  projectDir = user.projectDir("p");
});

afterAll(async () => {
  await rm(homeRoot, { recursive: true, force: true });
});

async function partNames(): Promise<string[]> {
  return (await readdir(projectDir)).filter((name) => name.endsWith(".part"));
}

describe("writeUploaded final rename", () => {
  it("answers 409 and removes the part when a directory appears before the rename", async () => {
    const target = join(projectDir, "report.txt");
    let appeared = false;
    const stream = Readable.from(
      (async function* () {
        // The existence check has already run; the target now becomes a
        // directory the way a concurrent agent write would leave it.
        await mkdir(target);
        appeared = true;
        yield Buffer.from("hi");
      })(),
    );

    const service = createFileService(projects);
    await expect(
      service.writeUploaded(user, "p", "", "report.txt", stream, 100),
    ).rejects.toMatchObject({ status: 409, code: "conflict" });

    expect(appeared).toBe(true);
    expect((await lstat(target)).isDirectory()).toBe(true);
    expect(await partNames()).toEqual([]);
  });

  it("removes the part and rethrows an unexpected rename failure", async () => {
    const injected = Object.assign(new Error("injected rename failure"), { code: "EACCES" });
    const service = createFileService(projects, {
      rename: async () => {
        throw injected;
      },
    });

    const failure = await service
      .writeUploaded(user, "p", "", "blocked.txt", Readable.from([Buffer.from("hi")]), 100)
      .catch((error: unknown) => error);

    // A non-DeskError propagates to the app error handler, which answers the
    // generic 500 `internal`.
    expect(failure).toBe(injected);
    expect(failure).not.toBeInstanceOf(DeskError);
    expect(existsSync(join(projectDir, "blocked.txt"))).toBe(false);
    expect(await partNames()).toEqual([]);
  });
});

// A symlink is an entry of its own: rename and remove must act on the link,
// never on its target, and the read rules (a target outside the project or
// inside a hidden entry is never served) keep holding through the link.
describe("symlink entries", () => {
  it("renames and removes the link itself, leaving its target in place", async () => {
    const service = createFileService(projects);
    const target = join(projectDir, "target.txt");
    await writeFile(target, "kept");
    await symlink("target.txt", join(projectDir, "link.txt"));

    const renamed = await service.rename(user, "p", "link.txt", "moved.txt");
    expect(renamed).toMatchObject({ name: "moved.txt", path: "moved.txt", kind: "file" });
    expect(await readFile(target, "utf8")).toBe("kept");
    // The link still resolves through the new name.
    expect(await readFile(join(projectDir, "moved.txt"), "utf8")).toBe("kept");
    await expect(lstat(join(projectDir, "link.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    await service.remove(user, "p", "moved.txt");
    expect(await readFile(target, "utf8")).toBe("kept");
    await expect(lstat(join(projectDir, "moved.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("renames and removes a link that leaves the project but never reads it", async () => {
    const service = createFileService(projects);
    await symlink("/etc/passwd", join(projectDir, "outside.txt"));

    const renamed = await service.rename(user, "p", "outside.txt", "outside2.txt");
    expect(renamed).toMatchObject({ name: "outside2.txt", path: "outside2.txt" });
    await expect(service.open(user, "p", "outside2.txt")).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });

    await service.remove(user, "p", "outside2.txt");
    expect(existsSync(join(projectDir, "outside2.txt"))).toBe(false);
    expect(existsSync("/etc/passwd")).toBe(true);
  });

  it("never reads through a link whose target is a hidden entry", async () => {
    const service = createFileService(projects);
    await mkdir(join(projectDir, ".opencode"), { recursive: true });
    await writeFile(join(projectDir, ".opencode", "secret.txt"), "s");
    await symlink(".opencode/secret.txt", join(projectDir, "alias.txt"));

    await expect(service.open(user, "p", "alias.txt")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });

    // The alias can still move and disappear; the hidden target stays.
    const renamed = await service.rename(user, "p", "alias.txt", "alias2.txt");
    expect(renamed).toMatchObject({ path: "alias2.txt" });
    expect(await readFile(join(projectDir, ".opencode", "secret.txt"), "utf8")).toBe("s");
  });
});
