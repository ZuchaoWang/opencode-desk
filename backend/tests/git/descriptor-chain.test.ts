import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  lstatChain,
  openDirectory,
  openDirectoryChain,
  openFileChain,
  PathChangedError,
  readFileChain,
  readLinkChain,
  splitPath,
  writeNewFileChain,
} from "../../src/git/descriptors.js";

// The descriptor chain is the module every read and every publish goes
// through: each component is opened relative to the previous descriptor with
// `O_NOFOLLOW`, so a symlink at any component is refused and a directory
// renamed after it was opened still receives the writes.

let workspace: string;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "desk-descriptor-"));
});

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

let counter = 0;

async function scratch(): Promise<{ root: string; fd: Awaited<ReturnType<typeof openDirectory>> }> {
  counter += 1;
  const root = join(workspace, `root-${counter}`);
  await mkdir(root);
  return { root, fd: await openDirectory(root) };
}

async function pathChanged(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    throw new Error("the call succeeded");
  } catch (error) {
    expect(error).toBeInstanceOf(PathChangedError);
    return (error as PathChangedError).code;
  }
}

describe("the descriptor chain", () => {
  it("refuses a symlink at a middle component", async () => {
    const { root, fd } = await scratch();
    try {
      const outside = join(workspace, `outside-${counter}`);
      await mkdir(join(outside, "inner"), { recursive: true });
      await symlink(outside, join(root, "sub"));
      // A symlink opened with O_DIRECTORY reports ENOTDIR, one opened without
      // it reports ELOOP; both are a refusal, and neither follows the link.
      expect(
        await pathChanged(openDirectoryChain(fd.fd, [Buffer.from("sub"), Buffer.from("inner")])),
      ).toBe("ENOTDIR");
    } finally {
      await fd.close();
    }
  });

  it("refuses a symlink at the final component", async () => {
    const { root, fd } = await scratch();
    try {
      const outside = join(workspace, `outside-file-${counter}`);
      await writeFile(outside, "keep\n");
      await symlink(outside, join(root, "link.txt"));
      expect(await pathChanged(openFileChain(fd.fd, Buffer.from("link.txt")))).toBe("ELOOP");
    } finally {
      await fd.close();
    }
  });

  it("reads a symlink's target without following it", async () => {
    const { root, fd } = await scratch();
    try {
      const outside = join(workspace, `target-${counter}`);
      await writeFile(outside, "outside\n");
      await symlink("../elsewhere.txt", join(root, "link.txt"));
      expect((await readLinkChain(fd.fd, Buffer.from("link.txt"))).toString("utf8")).toBe(
        "../elsewhere.txt",
      );
      // The link itself is a link, not the file it names.
      const stat = await lstatChain(fd.fd, [Buffer.from("link.txt")]);
      expect(stat.isSymbolicLink()).toBe(true);
    } finally {
      await fd.close();
    }
  });

  it("still writes into a directory renamed after it was opened", async () => {
    const { root, fd } = await scratch();
    try {
      await mkdir(join(root, "a", "b"), { recursive: true });
      const a = await openDirectoryChain(fd.fd, [Buffer.from("a")]);
      const b = await openDirectoryChain(a.fd, [Buffer.from("b")]);
      try {
        await rename(join(root, "a"), join(root, "moved"));
        await writeNewFileChain(b.fd, Buffer.from("after.txt"), Buffer.from("data\n"), 0o644);
      } finally {
        await b.close();
        await a.close();
      }
      expect(await readFile(join(root, "moved", "b", "after.txt"), "utf8")).toBe("data\n");
      await expect(
        openDirectoryChain(fd.fd, [Buffer.from("a")]).then((handle) => handle.close()),
      ).rejects.toBeInstanceOf(PathChangedError);
    } finally {
      await fd.close();
    }
  });

  it("creates missing components when asked to", async () => {
    const { root, fd } = await scratch();
    try {
      const created = await openDirectoryChain(fd.fd, [Buffer.from("one"), Buffer.from("two")], {
        create: true,
      });
      try {
        await writeNewFileChain(created.fd, Buffer.from("x.txt"), Buffer.from("x\n"), 0o644);
      } finally {
        await created.close();
      }
      expect(await readFile(join(root, "one", "two", "x.txt"), "utf8")).toBe("x\n");
    } finally {
      await fd.close();
    }
  });

  it("passes names with invalid UTF-8 bytes through unchanged", async () => {
    const { root, fd } = await scratch();
    try {
      const name = Buffer.from([0x62, 0x61, 0x64, 0xff, 0x2e, 0x74, 0x78, 0x74]);
      await writeNewFileChain(fd.fd, name, Buffer.from("bytes\n"), 0o644);
      const handle = await openFileChain(fd.fd, name);
      try {
        expect((await handle.readFile()).toString("utf8")).toBe("bytes\n");
      } finally {
        await handle.close();
      }
      const names = await readdir(root, { encoding: "buffer" });
      expect(names.some((entry) => entry.equals(name))).toBe(true);
      expect((await lstatChain(fd.fd, [name])).isFile()).toBe(true);
    } finally {
      await fd.close();
    }
  });

  it("refuses an empty, `.`, and `..` component", async () => {
    const { root, fd } = await scratch();
    try {
      for (const name of [Buffer.alloc(0), Buffer.from("."), Buffer.from("..")]) {
        await expect(openDirectoryChain(fd.fd, [name])).rejects.toThrow(/path component/);
        await expect(lstatChain(fd.fd, [name])).rejects.toThrow(/path component/);
        await expect(openFileChain(fd.fd, name)).rejects.toThrow(/path component/);
      }
      await mkdir(join(root, "a"));
      await expect(
        openDirectoryChain(fd.fd, [Buffer.from("a"), Buffer.from("..")]),
      ).rejects.toThrow(/path component/);
    } finally {
      await fd.close();
    }
  });

  it("refuses a file above its cap before reading it", async () => {
    const { root, fd } = await scratch();
    try {
      await writeFile(join(root, "small"), "");
      await truncate(join(root, "small"), 4096);
      expect((await readFileChain(fd.fd, Buffer.from("small"), 4096, "capture")).length).toBe(4096);

      await writeFile(join(root, "big"), "");
      await truncate(join(root, "big"), 4097);
      const probe = await openFileChain(fd.fd, Buffer.from("big"));
      const handleProto = Object.getPrototypeOf(probe) as {
        readFile(): Promise<Buffer>;
      };
      const spy = vi.spyOn(handleProto, "readFile");
      try {
        await expect(readFileChain(fd.fd, Buffer.from("big"), 4096, "capture")).rejects.toThrow(
          /the capture is larger than 4096 bytes/,
        );
        // The refusal happens on the stat, before any byte is read.
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
        await probe.close();
      }
    } finally {
      await fd.close();
    }
  });

  it("reports a missing path as changed, not as a failure", async () => {
    const { fd } = await scratch();
    try {
      expect(await pathChanged(openFileChain(fd.fd, Buffer.from("missing.txt")))).toBe("ENOENT");
      expect(
        await pathChanged(lstatChain(fd.fd, [Buffer.from("missing"), Buffer.from("x.txt")])),
      ).toBe("ENOENT");
    } finally {
      await fd.close();
    }
  });

  it("splits a path on its separators without decoding it", async () => {
    const parts = splitPath(Buffer.from([0x61, 0x2f, 0x62, 0xff, 0x2f, 0x63]));
    expect(parts).toHaveLength(3);
    expect(parts[1]!.equals(Buffer.from([0x62, 0xff]))).toBe(true);
  });
});
