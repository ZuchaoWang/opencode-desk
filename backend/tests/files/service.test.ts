import { closeSync, existsSync, readFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir as rmDir,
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
import { createFileService, MAX_REMOVAL_ATTEMPTS } from "../../src/files/service.js";
import { OpenCodeError } from "../../src/opencode/errors.js";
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

      await service.discardUploads([staged]);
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

// The removal walk and the final removal tolerate the entry changing kind
// under them. A deterministic test cannot win that race by hand, so the
// service takes the smallest seam — the `unlink` and `rmdir` it calls for the
// final removal — and the injected function changes the entry's kind at the
// moment of the call, exactly what the swap loop does.
describe("removal of an entry that changes kind", () => {
  it("a link planted at the name when rmdir runs is unlinked", async () => {
    const service = createFileService({
      rmdir: async (path) => {
        // The walk saw a directory; by the time the rmdir runs, the account
        // has renamed it aside and planted a link to an outside directory.
        await rename(String(path), `${String(path)}.aside`);
        await symlink(join(homeRoot, "outside-dir"), String(path));
        const failure = new Error("not a directory") as NodeJS.ErrnoException;
        failure.code = "ENOTDIR";
        throw failure;
      },
    });
    await mkdir(join(projectDir, "d"), { recursive: true });
    await writeFile(join(projectDir, "d", "keep.txt"), "x");
    await mkdir(join(homeRoot, "outside-dir"), { recursive: true });

    await withHandle(async (handle) => {
      await service.remove(handle, "d");
    });

    // The link is what disappeared; the walked tree survives beside it, and
    // the outside target is untouched.
    await expect(lstat(join(projectDir, "d"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(join(projectDir, "d.aside"))).isDirectory()).toBe(true);
    expect(existsSync(join(homeRoot, "outside-dir"))).toBe(true);
    expect(existsSync(join(homeRoot, "outside-dir", ".git"))).toBe(false);
    await rm(join(projectDir, "d.aside"), { recursive: true, force: true });
    await rm(join(homeRoot, "outside-dir"), { recursive: true, force: true });
  });

  it("a directory planted at the name when unlink runs is walked", async () => {
    let first = true;
    const service = createFileService({
      unlink: async (path) => {
        if (!first) {
          // The real unlink for the entries of the planted directory.
          await rm(String(path), { force: true });
          return;
        }
        first = false;
        // The open answered ENOTDIR (a link was there); when the unlink runs,
        // the account has replaced the link with a real directory again.
        await rm(String(path), { force: true });
        await mkdir(String(path), { recursive: true });
        await writeFile(join(String(path), "late.txt"), "planted");
        const failure = new Error("illegal operation on a directory") as NodeJS.ErrnoException;
        failure.code = "EISDIR";
        throw failure;
      },
    });
    await symlink("/nowhere", join(projectDir, "e"));

    await withHandle(async (handle) => {
      await service.remove(handle, "e");
    });

    // The planted directory was walked once more and removed whole.
    await expect(lstat(join(projectDir, "e"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("a name that keeps flipping answers 409 after the bounded retries", async () => {
    let calls = 0;
    const service = createFileService({
      rmdir: async () => {
        calls += 1;
        const failure = new Error("not a directory") as NodeJS.ErrnoException;
        failure.code = "ENOTDIR";
        throw failure;
      },
      unlink: async () => {
        calls += 1;
        const failure = new Error("illegal operation on a directory") as NodeJS.ErrnoException;
        failure.code = "EISDIR";
        throw failure;
      },
    });
    await mkdir(join(projectDir, "f"), { recursive: true });

    await withHandle(async (handle) => {
      await expect(service.remove(handle, "f")).rejects.toMatchObject({
        status: 409,
        code: "conflict",
        message: "this entry changed while it was being removed",
      });
    });
    // Bounded: the walk stops after a fixed number of flips.
    expect(calls).toBeLessThan(12);
  });
});

// The parent descriptor of an upload lives from the stage to the commit or
// the discard, so a refusal at commit time can still remove the temporary
// file, and a consumed record is inert.
describe("staged records and their held parents", () => {
  it("a commit refused because the folder left the project leaves no part file", async () => {
    const service = createFileService();
    const movedTo = join(homeRoot, "moved-away");
    await mkdir(join(projectDir, "gone"), { recursive: true });
    await withHandle(async (handle) => {
      const staged = await service.stageUploaded(
        handle,
        "gone",
        "report.txt",
        Readable.from([Buffer.from("hi")]),
        100,
      );
      // Between the stage and the commit the account renames the staged
      // directory out of the project; the held descriptor pins the same
      // inode, whose real path now lies outside the project.
      await rename(join(projectDir, "gone"), movedTo);
      await expect(service.commitUploads(handle, [staged])).rejects.toMatchObject({
        status: 403,
        code: "forbidden",
      });
    });
    // The temporary file went with the refusal, through the held descriptor.
    expect((await readdir(movedTo)).filter((name) => name.endsWith(".part"))).toEqual([]);
    await rm(movedTo, { recursive: true, force: true });
  });

  it("a discard after a commit and a double discard are no-ops", async () => {
    const service = createFileService();
    await withHandle(async (handle) => {
      const staged = await service.stageUploaded(
        handle,
        "",
        "consumed.txt",
        Readable.from([Buffer.from("hi")]),
        100,
      );
      await service.commitUploads(handle, [staged]);
      expect(await readFile(join(projectDir, "consumed.txt"), "utf8")).toBe("hi");

      // The commit consumed the held descriptor; discarding is inert and
      // must not remove the committed file nor throw on a closed descriptor.
      await service.discardUploads([staged]);
      await service.discardUploads([staged]);
      expect(await readFile(join(projectDir, "consumed.txt"), "utf8")).toBe("hi");
      await rm(join(projectDir, "consumed.txt"), { force: true });
    });
  });
});

// The descriptor pins the directory it opened: an ancestor renamed mid-request
// still receives the request's writes, and a lookup judged after the rename
// answers 403, because the produced real path no longer lies below the
// handle's.
describe("a handle whose directory is renamed while it is open", () => {
  it("the pinned directory still receives writes; new opens answer 403", async () => {
    const service = createFileService();
    const movedTo = `${projectDir}.moved`;
    await mkdir(join(projectDir, "sub"), { recursive: true });
    await writeFile(join(projectDir, "sub", "note.txt"), "sub\n");
    await withHandle(async (handle) => {
      await rename(projectDir, movedTo);
      try {
        // The pinned inode still serves what it holds and receives writes,
        // through the descriptor's own path (a read judged by name would now
        // answer 403, and that is the rule below).
        await writeFile(join(handle.path, "note.txt"), "01\n");
        expect(readFileSync(`${handle.path}/note.txt`, "utf8")).toBe("01\n");
        await mkdir(join(handle.path, "made-later"), { recursive: true });
        expect(existsSync(join(movedTo, "made-later"))).toBe(true);

        // A lookup that judges the produced descriptor after the rename
        // refuses: the produced real path is outside the handle's.
        await expect(service.list(handle, "sub")).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
        });
        await expect(service.open(handle, "note.txt")).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
        });
        await expect(service.open(handle, "sub/note.txt")).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
        });
      } finally {
        await rename(movedTo, projectDir);
      }
    });
  });
});

// The listing judges containment before the kind: an outside file and an
// outside directory both answer 403, whatever their kinds.
describe("listing an outside target", () => {
  it("a link to an outside file answers 403 like a link to an outside directory", async () => {
    const service = createFileService();
    const outside = join(homeRoot, "listing-outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "target.txt"), "outside");
    await symlink(join(outside, "target.txt"), join(projectDir, "to-file"));
    await symlink(outside, join(projectDir, "to-dir"));

    await withHandle(async (handle) => {
      await expect(service.list(handle, "to-file")).rejects.toMatchObject({
        status: 403,
        code: "forbidden",
      });
      await expect(service.list(handle, "to-dir")).rejects.toMatchObject({
        status: 403,
        code: "forbidden",
      });
      // A listing whose path continues through the outside file answers the
      // link's 403 like every route below it: the chain judges the link's
      // descriptor before it opens anything through it.
      await expect(service.list(handle, "to-file/keep.txt")).rejects.toMatchObject({
        status: 403,
        code: "forbidden",
      });
    });
    expect(await readFile(join(outside, "target.txt"), "utf8")).toBe("outside");
    await rm(join(projectDir, "to-file"), { force: true });
    await rm(join(projectDir, "to-dir"), { force: true });
    await rm(outside, { recursive: true, force: true });
  });
});

// A folder that gains an entry while its removal is emptying it: the final
// `rmdir` answers ENOTEMPTY, and the walk runs once more so one late file
// goes with the folder instead of the request ending in a raw error.
describe("a folder that gains an entry during its removal", () => {
  it("a file planted before the final rmdir goes with the folder", async () => {
    let planted = false;
    const service = createFileService({
      rmdir: async (path) => {
        // Once, exactly what an agent writing into the folder does: a file
        // appears between the walk and the final rmdir, which then answers
        // ENOTEMPTY for real.
        if (!planted) {
          planted = true;
          await writeFile(join(String(path), "late.txt"), "late");
        }
        await rmDir(path);
      },
    });
    await mkdir(join(projectDir, "d"), { recursive: true });
    await withHandle(async (handle) => {
      await service.remove(handle, "d");
    });
    // The request completes: the folder is gone, the planted file with it.
    await expect(lstat(join(projectDir, "d"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("a folder that keeps gaining entries answers 409 and keeps the last one", async () => {
    let calls = 0;
    const service = createFileService({
      rmdir: async (path) => {
        calls += 1;
        await writeFile(join(String(path), `late-${calls}.txt`), "late");
        const failure = new Error("directory not empty") as NodeJS.ErrnoException;
        failure.code = "ENOTEMPTY";
        throw failure;
      },
    });
    await mkdir(join(projectDir, "d"), { recursive: true });
    await withHandle(async (handle) => {
      await expect(service.remove(handle, "d")).rejects.toMatchObject({
        status: 409,
        code: "conflict",
        message: "this entry changed while it was being removed",
      });
    });
    // Bounded exactly at the walk's bound; each round's walk removed the
    // file the call before it planted, so the last one is what stays.
    expect(calls).toBe(MAX_REMOVAL_ATTEMPTS);
    expect(await readdir(join(projectDir, "d"))).toEqual([`late-${MAX_REMOVAL_ATTEMPTS}.txt`]);
    await rm(join(projectDir, "d"), { recursive: true, force: true });
  });
});

// A folder the account the service acts for cannot change (mode 0500: the
// opens and the listing still work, no write does). Every write operation
// answers the same Desk 403, never a raw error; the mode is restored in
// `finally`, and a removal that was refused midway has kept whatever it
// already removed.
describe("a folder the desk account cannot change", () => {
  async function withLocked(run: (locked: string) => Promise<void>): Promise<void> {
    const locked = join(projectDir, "locked");
    await mkdir(locked, { recursive: true });
    await writeFile(join(locked, "kept.txt"), "kept");
    await chmod(locked, 0o500);
    try {
      await run(locked);
    } finally {
      await chmod(locked, 0o755);
    }
    await rm(locked, { recursive: true, force: true });
  }

  it("remove of a file inside answers 403", async () => {
    const service = createFileService();
    await withLocked(async (locked) => {
      await withHandle(async (handle) => {
        await expect(service.remove(handle, "locked/kept.txt")).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
          message: "this folder cannot be changed",
        });
      });
      expect(await readFile(join(locked, "kept.txt"), "utf8")).toBe("kept");
    });
  });

  it("rename from inside answers 403", async () => {
    const service = createFileService();
    await withLocked(async () => {
      await withHandle(async (handle) => {
        await expect(service.rename(handle, "locked/kept.txt", "moved.txt")).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
          message: "this folder cannot be changed",
        });
      });
    });
  });

  it("upload into it answers 403 and leaves no part file", async () => {
    const service = createFileService();
    await withLocked(async (locked) => {
      await withHandle(async (handle) => {
        await expect(
          service.stageUploaded(
            handle,
            "locked",
            "up.txt",
            Readable.from([Buffer.from("hi")]),
            100,
          ),
        ).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
          message: "this folder cannot be changed",
        });
      });
      expect((await readdir(locked)).filter((name) => name.endsWith(".part"))).toEqual([]);
    });
  });

  it("mkdir inside answers 403, not the 404 a missing parent gets", async () => {
    const service = createFileService();
    await withLocked(async () => {
      await withHandle(async (handle) => {
        await expect(service.mkdir(handle, "locked", "made")).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
          message: "this folder cannot be changed",
        });
      });
    });
  });

  it("emptying a read-only sub-folder answers 403 and keeps what the walk could not remove", async () => {
    const service = createFileService();
    const tree = join(projectDir, "tree");
    const sub = join(tree, "sub");
    await mkdir(sub, { recursive: true });
    await writeFile(join(sub, "inner.txt"), "x");
    await writeFile(join(tree, "loose.txt"), "x");
    await chmod(sub, 0o500);
    try {
      await withHandle(async (handle) => {
        await expect(service.remove(handle, "tree")).rejects.toMatchObject({
          status: 403,
          code: "forbidden",
          message: "this folder cannot be changed",
        });
      });
      // The read-only sub-folder and its file survive; which other entries
      // the walk had already removed depends on the listing order, so that
      // is not asserted here.
      expect(existsSync(join(sub, "inner.txt"))).toBe(true);
      expect(existsSync(sub)).toBe(true);
    } finally {
      await chmod(sub, 0o755);
    }
    await rm(tree, { recursive: true, force: true });
  });
});

// The pinned directory, by case, at the commit: a folder renamed inside the
// project still receives the write (the judge is a prefix test on the
// handle's real path), a folder moved out of the project is refused 403 with
// no part file (pinned above), and a deleted folder answers the commit's
// 404 with nothing landing and no part file left.
describe("an upload whose folder changes before the commit", () => {
  it("a folder renamed inside the project receives the commit", async () => {
    const service = createFileService();
    await mkdir(join(projectDir, "gone"), { recursive: true });
    await withHandle(async (handle) => {
      const staged = await service.stageUploaded(
        handle,
        "gone",
        "report.txt",
        Readable.from([Buffer.from("hi")]),
        100,
      );
      await rename(join(projectDir, "gone"), join(projectDir, "gone2"));
      await service.commitUploads(handle, [staged]);
      // The write followed the folder, not its name.
      expect(await readFile(join(projectDir, "gone2", "report.txt"), "utf8")).toBe("hi");
    });
    expect(existsSync(join(projectDir, "gone"))).toBe(false);
    await rm(join(projectDir, "gone2"), { recursive: true, force: true });
  });

  it("a folder deleted before the commit answers 404 with nothing landing", async () => {
    const service = createFileService();
    await mkdir(join(projectDir, "gone"), { recursive: true });
    await withHandle(async (handle) => {
      const staged = await service.stageUploaded(
        handle,
        "gone",
        "report.txt",
        Readable.from([Buffer.from("hi")]),
        100,
      );
      await rm(join(projectDir, "gone"), { recursive: true, force: true });
      await expect(service.commitUploads(handle, [staged])).rejects.toMatchObject({
        status: 404,
        code: "not_found",
        message: "this file does not exist",
      });
    });
    // Nothing landed anywhere and no temporary file stays.
    expect(existsSync(join(projectDir, "gone"))).toBe(false);
    const names = await readdir(projectDir);
    expect(names.filter((name) => name.endsWith(".part"))).toEqual([]);
  });
});

// A file the desk account cannot open (mode 000 in this single-account test,
// the way mode 600 under the user's uid is in the deployment) is read through
// the project's owning server when the service is wired with `readAsOwner`.
// Desk still enforces containment and hidden entries before asking.
describe("owner fallback for unreadable files", () => {
  async function streamText(stream: Readable): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks).toString("utf8");
  }

  it("reads a mode-000 file and materializes an office source", async () => {
    const file = join(projectDir, "owner-only.txt");
    await writeFile(file, "secret text");
    await chmod(file, 0o000);
    const requested: string[] = [];
    const service = createFileService({
      readAsOwner: async (_handle, relative) => {
        requested.push(relative);
        const body = Buffer.from("secret text");
        return {
          stream: Readable.from([body]),
          size: body.length,
          mtime: new Date(1_700_000_000_000),
        };
      },
    });
    try {
      await withHandle(async (handle) => {
        const opened = await service.open(handle, "owner-only.txt");
        expect(await streamText(opened.stream)).toBe("secret text");
        expect(opened.size).toBe(11);
        expect(opened.mtime.getTime()).toBe(1_700_000_000_000);

        const source = await service.openSource(handle, "owner-only.txt");
        try {
          expect(await readFile(`/proc/self/fd/${source.fd}`, "utf8")).toBe("secret text");
          expect(source.size).toBe(11);
          expect(source.mtimeMs).toBe(1_700_000_000_000);
        } finally {
          closeSync(source.fd);
        }
      });
      expect(requested).toEqual(["owner-only.txt", "owner-only.txt"]);
    } finally {
      await chmod(file, 0o600).catch(() => {});
      await rm(file, { force: true });
    }
  });

  it("requests the resolved target of an in-project symlink", async () => {
    const target = join(projectDir, "owner-target.txt");
    const alias = join(projectDir, "owner-alias.txt");
    await writeFile(target, "through a link");
    await chmod(target, 0o000);
    await symlink("owner-target.txt", alias);
    const requested: string[] = [];
    const service = createFileService({
      readAsOwner: async (_handle, relative) => {
        requested.push(relative);
        const body = Buffer.from("through a link");
        return {
          stream: Readable.from([body]),
          size: body.length,
          mtime: new Date(1_700_000_000_000),
        };
      },
    });
    try {
      await withHandle(async (handle) => {
        const opened = await service.open(handle, "owner-alias.txt");
        expect(await streamText(opened.stream)).toBe("through a link");
      });
      expect(requested).toEqual(["owner-target.txt"]);
    } finally {
      await chmod(target, 0o600).catch(() => {});
      await rm(alias, { force: true });
      await rm(target, { force: true });
    }
  });

  it("does not fall back for hidden, outside, or missing targets", async () => {
    const hiddenDir = join(projectDir, ".opencode");
    await mkdir(hiddenDir, { recursive: true });
    const hidden = join(hiddenDir, "owner-hidden.txt");
    await writeFile(hidden, "hidden");
    await chmod(hidden, 0o000);
    const outside = join(homeRoot, "owner-outside.txt");
    await writeFile(outside, "outside");
    await chmod(outside, 0o000);
    const link = join(projectDir, "owner-outside-link.txt");
    await symlink(outside, link);
    let calls = 0;
    const service = createFileService({
      readAsOwner: async () => {
        calls += 1;
        throw new Error("the fallback must not be asked");
      },
    });
    try {
      await withHandle(async (handle) => {
        await expect(service.open(handle, ".opencode/owner-hidden.txt")).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });
        await expect(service.open(handle, "owner-outside-link.txt")).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });
        await expect(service.open(handle, "owner-missing.txt")).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });
      });
      expect(calls).toBe(0);
    } finally {
      await chmod(hidden, 0o600).catch(() => {});
      await chmod(outside, 0o600).catch(() => {});
      await rm(hidden, { force: true });
      await rm(link, { force: true });
      await rm(outside, { force: true });
    }
  });

  it("maps a missing owner read to 404 and a server fault to 503", async () => {
    const file = join(projectDir, "owner-errors.txt");
    await writeFile(file, "secret");
    await chmod(file, 0o000);
    try {
      const missing = createFileService({
        readAsOwner: async () => {
          throw new OpenCodeError("http", { status: 404, tag: "FileNotFoundError" });
        },
      });
      await withHandle(async (handle) => {
        await expect(missing.open(handle, "owner-errors.txt")).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });
      });

      const down = createFileService({
        readAsOwner: async () => {
          throw new OpenCodeError("network", {});
        },
      });
      await withHandle(async (handle) => {
        await expect(down.open(handle, "owner-errors.txt")).rejects.toMatchObject({
          status: 503,
          code: "opencode_unavailable",
        });
      });
    } finally {
      await chmod(file, 0o600).catch(() => {});
      await rm(file, { force: true });
    }
  });

  it("closes the remote stream when the target changes during the read", async () => {
    const target = join(projectDir, "owner-swap.txt");
    const alias = join(projectDir, "owner-swap-link.txt");
    const outside = join(homeRoot, "owner-swap-outside.txt");
    await writeFile(target, "secret");
    await chmod(target, 0o000);
    await symlink("owner-swap.txt", alias);
    await writeFile(outside, "outside");
    let remoteStream: Readable | null = null;
    const service = createFileService({
      readAsOwner: async () => {
        remoteStream = Readable.from([Buffer.from("secret")]);
        await chmod(target, 0o600);
        await rm(target);
        await symlink(outside, target);
        return { stream: remoteStream, size: 6, mtime: new Date(1_700_000_000_000) };
      },
    });
    try {
      await withHandle(async (handle) => {
        await expect(service.open(handle, "owner-swap-link.txt")).rejects.toMatchObject({
          status: 404,
          code: "not_found",
        });
      });
      expect(remoteStream?.destroyed).toBe(true);
    } finally {
      await rm(alias, { force: true });
      await rm(target, { force: true });
      await rm(outside, { force: true });
    }
  });
});
