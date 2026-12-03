import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { type AppConfig, appConfigSchema } from "@desk/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type UserContext, userContext } from "../../src/common/config.js";
import { DeskError } from "../../src/common/errors.js";
import { createFileService } from "../../src/files/service.js";
import {
  closeProject,
  createProjectService,
  openProject,
  type ProjectHandle,
  type ProjectService,
} from "../../src/projects/service.js";

// Covers the upload seam that the HTTP tests cannot reach deterministically:
// the target changes or the final rename fails after the stream was consumed.
// Every call runs on a handle the opener opened — the service never takes a
// path by name.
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
  await rm(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

// One handle for one call: the opener decides what the project is, and the
// descriptor is closed before the assertion runs.
async function withHandle<T>(run: (handle: ProjectHandle) => Promise<T>): Promise<T> {
  const handle = openProject(user, "p");
  if (handle === null) throw new Error("the project did not open");
  try {
    return await run(handle);
  } finally {
    closeProject(handle);
  }
}

async function partNames(): Promise<string[]> {
  return (await readdir(projectDir)).filter((name) => name.endsWith(".part"));
}

describe("upload commit", () => {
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

    const service = createFileService();
    await withHandle(async (handle) => {
      const staged = await service.stageUploaded(handle, "", "report.txt", stream, 100);
      await expect(service.commitUploads(handle, [staged])).rejects.toMatchObject({
        status: 409,
        code: "conflict",
      });
    });

    expect(appeared).toBe(true);
    expect((await lstat(target)).isDirectory()).toBe(true);
    expect(await partNames()).toEqual([]);
  });

  it("removes the part and rethrows an unexpected rename failure", async () => {
    const injected = Object.assign(new Error("injected rename failure"), { code: "EACCES" });
    const service = createFileService({
      rename: async () => {
        throw injected;
      },
    });

    await withHandle(async (handle) => {
      const staged = await service.stageUploaded(
        handle,
        "",
        "blocked.txt",
        Readable.from([Buffer.from("hi")]),
        100,
      );
      const failure = await service
        .commitUploads(handle, [staged])
        .catch((error: unknown) => error);

      // A non-DeskError propagates to the app error handler, which answers the
      // generic 500 `internal`.
      expect(failure).toBe(injected);
      expect(failure).not.toBeInstanceOf(DeskError);
    });
    expect(existsSync(join(projectDir, "blocked.txt"))).toBe(false);
    expect(await partNames()).toEqual([]);
  });
});

// A staged part is written next to its target but becomes visible only when
// the request commits; the commit is all-or-none.
describe("staged uploads", () => {
  it("keeps a staged part invisible and removes it on discard", async () => {
    const service = createFileService();
    await withHandle(async (handle) => {
      const staged = await service.stageUploaded(
        handle,
        "",
        "staged.txt",
        Readable.from([Buffer.from("hi")]),
        100,
      );

      expect(existsSync(join(projectDir, "staged.txt"))).toBe(false);
      expect(await partNames()).toHaveLength(1);

      await service.discardUploads(handle, [staged]);
      expect(await partNames()).toEqual([]);
      expect(existsSync(join(projectDir, "staged.txt"))).toBe(false);
    });
  });

  it("restores an overwritten file when a later rename fails", async () => {
    await writeFile(join(projectDir, "kept.txt"), "old");
    const service = createFileService({
      rename: async (oldPath, newPath) => {
        // The renames travel through pinned directory descriptors, so the
        // entry name is what identifies the target.
        if (String(newPath).endsWith("/second.txt")) {
          throw Object.assign(new Error("injected rename failure"), { code: "EACCES" });
        }
        await rename(oldPath, newPath);
      },
    });

    await withHandle(async (handle) => {
      const first = await service.stageUploaded(
        handle,
        "",
        "kept.txt",
        Readable.from([Buffer.from("new")]),
        100,
      );
      const second = await service.stageUploaded(
        handle,
        "",
        "second.txt",
        Readable.from([Buffer.from("more")]),
        100,
      );

      await expect(service.commitUploads(handle, [first, second])).rejects.toThrow(
        "injected rename failure",
      );
    });
    expect(await readFile(join(projectDir, "kept.txt"), "utf8")).toBe("old");
    expect(existsSync(join(projectDir, "second.txt"))).toBe(false);
    expect(await partNames()).toEqual([]);
  });
});

// A symlink is an entry of its own: rename and remove must act on the link,
// never on its target, and the read rules (a target outside the project or
// inside a hidden entry is never served) keep holding through the link.
describe("symlink entries", () => {
  it("renames and removes the link itself, leaving its target in place", async () => {
    const service = createFileService();
    const target = join(projectDir, "target.txt");
    await writeFile(target, "kept");
    await symlink("target.txt", join(projectDir, "link.txt"));

    await withHandle(async (handle) => {
      const renamed = await service.rename(handle, "link.txt", "moved.txt");
      expect(renamed).toMatchObject({ name: "moved.txt", path: "moved.txt", kind: "file" });
    });
    expect(await readFile(target, "utf8")).toBe("kept");
    // The link still resolves through the new name.
    expect(await readFile(join(projectDir, "moved.txt"), "utf8")).toBe("kept");
    await expect(lstat(join(projectDir, "link.txt"))).rejects.toMatchObject({ code: "ENOENT" });

    await withHandle(async (handle) => {
      await service.remove(handle, "moved.txt");
    });
    expect(await readFile(target, "utf8")).toBe("kept");
    await expect(lstat(join(projectDir, "moved.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("renames and removes a link that leaves the project but never reads it", async () => {
    const service = createFileService();
    await symlink("/etc/passwd", join(projectDir, "outside.txt"));

    await withHandle(async (handle) => {
      const renamed = await service.rename(handle, "outside.txt", "outside2.txt");
      expect(renamed).toMatchObject({ name: "outside2.txt", path: "outside2.txt" });
      await expect(service.open(handle, "outside2.txt")).rejects.toMatchObject({
        status: 403,
        code: "forbidden",
      });
    });

    await withHandle(async (handle) => {
      await service.remove(handle, "outside2.txt");
    });
    expect(existsSync(join(projectDir, "outside2.txt"))).toBe(false);
    expect(existsSync("/etc/passwd")).toBe(true);
  });

  it("never reads through a link whose target is a hidden entry", async () => {
    const service = createFileService();
    await mkdir(join(projectDir, ".opencode"), { recursive: true });
    await writeFile(join(projectDir, ".opencode", "secret.txt"), "s");
    await symlink(".opencode/secret.txt", join(projectDir, "alias.txt"));

    await withHandle(async (handle) => {
      await expect(service.open(handle, "alias.txt")).rejects.toMatchObject({
        status: 404,
        code: "not_found",
      });
    });

    // The alias can still move and disappear; the hidden target stays.
    await withHandle(async (handle) => {
      const renamed = await service.rename(handle, "alias.txt", "alias2.txt");
      expect(renamed).toMatchObject({ path: "alias2.txt" });
    });
    expect(await readFile(join(projectDir, ".opencode", "secret.txt"), "utf8")).toBe("s");
  });
});
