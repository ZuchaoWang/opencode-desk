import type { Dirent } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  appendFileChain,
  isPathChanged,
  lstatChain,
  openDirectoryChain,
  openNewFileChain,
  readFileChain,
  renameChain,
  splitPath,
  unlinkChain,
  writeNewFileChain,
} from "./descriptors.js";

// Publishing is the only place a snapshot writes into the project's own
// `.git`. Every path goes through a descriptor chain opened on the repository
// directory once per snapshot with `O_NOFOLLOW`: a symlink planted at
// `objects`, a fan-out directory, `refs/heads`, or a reflog file is refused
// instead of followed, and a directory renamed after it was opened still
// receives the write.

const HEAD = Buffer.from("HEAD");
const BRANCH_PREFIX = Buffer.from("refs/heads/");
const INDEX = Buffer.from("index");
const PACKED_REFS = Buffer.from("packed-refs");
const OBJECT_TAIL = /^[0-9a-f]{38,62}$/;
// Caps on the project-controlled files Desk reads into memory. A file above
// its cap fails the snapshot loudly instead of being read.
const HEAD_MAX = 4 * 1024;
const REF_MAX = 1024;
const PACKED_REFS_MAX = 64 * 1024 * 1024;
const FANOUT = /^[0-9a-f]{2}$/;
const OBJECT_ID = /^[0-9a-f]{40,64}$/;

function codeOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

function unsupported(error: unknown): Error {
  if (isPathChanged(error, "ELOOP")) {
    return new Error("the repository path is a symbolic link");
  }
  return error instanceof Error ? error : new Error(String(error));
}

export interface HeadState {
  // The full ref name under `refs/heads/`, or null for a detached HEAD.
  ref: Buffer | null;
  // The commit the ref names, or null for an unborn branch.
  id: string | null;
}

function parseId(data: Buffer, what: string): string | null {
  const text = data.toString("latin1").trim();
  if (text === "") return null;
  if (!OBJECT_ID.test(text)) throw new Error(`the ${what} is not an object id`);
  return text;
}

// The branch name is the owner's bytes and its components become descriptor
// paths, so it is validated before it is used anywhere. The rules are
// `git check-ref-format`'s, so Desk accepts exactly the branch names Git could
// have written: a branch under `refs/heads/`; no component empty, beginning
// with `.` or ending with `.lock`; no `..`, no `@{`; no ASCII control
// character, space, `~`, `^`, `:`, `?`, `*`, `[`, or backslash; the name does
// not end with `.`. Git's rule that the whole refname is not `@` cannot apply
// to a name under `refs/heads/`. Bytes at or above `0x80` stay allowed.
// Anything else refuses the snapshot, because a crafted `HEAD` must not walk a
// write out of the repository and a ref Git would ignore must not be written.
const REF_FORBIDDEN = new Set([0x20, 0x7e, 0x5e, 0x3a, 0x3f, 0x2a, 0x5b, 0x5c]);

function usableBranch(ref: Buffer): boolean {
  const prefix = BRANCH_PREFIX.length;
  if (ref.length <= prefix) return false;
  if (!ref.subarray(0, prefix).equals(BRANCH_PREFIX)) return false;
  const name = ref.subarray(prefix);
  if (name[0] === 0x2e) return false;
  if (name[name.length - 1] === 0x2e) return false;
  if (name.some((byte) => byte < 0x20 || byte === 0x7f || REF_FORBIDDEN.has(byte))) return false;
  const text = name.toString("latin1");
  // The full ref is never `@` here (it starts with `refs/heads/`), so only the
  // rules on the rest of the name are left.
  if (text.includes("..") || text.includes("@{")) return false;
  return splitPath(name).every(
    (part) =>
      part.length > 0 &&
      part[0] !== 0x2e &&
      !(part.length > 5 && part.subarray(part.length - 5).equals(Buffer.from(".lock"))),
  );
}

// Reads `HEAD` through the repository descriptor: a symref under
// `refs/heads/`, or a detached object id. A symlinked HEAD is refused.
export async function readHead(gitFd: number): Promise<HeadState> {
  let data: Buffer;
  try {
    data = await readFileChain(gitFd, HEAD, HEAD_MAX, "repository HEAD");
  } catch (error) {
    if (isPathChanged(error, "ENOENT")) throw new Error("the repository has no HEAD");
    throw unsupported(error);
  }
  const text = data.toString("latin1").trim();
  if (text.startsWith("ref: ")) {
    const ref = Buffer.from(text.slice(5).trim(), "latin1");
    if (!usableBranch(ref)) {
      throw new Error("the repository HEAD does not name a usable branch");
    }
    return { ref, id: await readRef(gitFd, ref) };
  }
  const id = parseId(Buffer.from(text, "latin1"), "repository HEAD");
  if (id === null) throw new Error("the repository has no HEAD");
  return { ref: null, id };
}

// The current value of one ref: a loose file first, then `packed-refs`. A
// symlink anywhere on the ref's path fails the snapshot instead of being
// followed.
export async function readRef(gitFd: number, ref: Buffer): Promise<string | null> {
  const parts = splitPath(ref);
  let dir: FileHandle;
  try {
    dir = await openDirectoryChain(gitFd, parts.slice(0, -1));
  } catch (error) {
    // A ref that is not there may live in `packed-refs`; any other refusal
    // (a symlink, a component that is not a directory) fails the snapshot.
    if (isPathChanged(error, "ENOENT")) return packedRef(gitFd, ref);
    throw unsupported(error);
  }
  try {
    const value = await readFileChain(dir.fd, parts[parts.length - 1]!, REF_MAX, "reference value");
    return parseId(value, "reference");
  } catch (error) {
    if (isPathChanged(error, "ENOENT")) return packedRef(gitFd, ref);
    if (isPathChanged(error)) throw new Error("the reference path is not readable");
    throw error;
  } finally {
    await dir.close();
  }
}

async function packedRef(gitFd: number, ref: Buffer): Promise<string | null> {
  let data: Buffer;
  try {
    data = await readFileChain(gitFd, PACKED_REFS, PACKED_REFS_MAX, "packed references");
  } catch (error) {
    if (isPathChanged(error, "ENOENT")) return null;
    throw unsupported(error);
  }
  // The id from a pack line never enters a path: it is validated here and used
  // as a value only. The ref name did enter one, and the caller validated it.
  const wanted = ref.toString("latin1");
  for (const line of data.toString("latin1").split("\n")) {
    if (line === "" || line.startsWith("#") || line.startsWith("^")) continue;
    const space = line.indexOf(" ");
    if (space < 0) continue;
    if (line.slice(space + 1).trim() === wanted) {
      const id = line.slice(0, space).trim();
      if (!OBJECT_ID.test(id)) throw new Error("a packed reference is not an object id");
      return id;
    }
  }
  return null;
}

// Moves every object the private store holds into the project's store. An
// existing target is left alone: Git names an object by its content, so the
// bytes are the same by construction. A symlink at an object path fails the
// snapshot instead of being written through.
export async function publishObjects(gitFd: number, privateDir: string): Promise<void> {
  const privateObjects = join(privateDir, "objects");
  let entries: Dirent[];
  try {
    entries = await readdir(privateObjects, { withFileTypes: true });
  } catch {
    return;
  }
  let objects: FileHandle | null = null;
  try {
    for (const entry of entries) {
      if (!entry.isDirectory() || !FANOUT.test(entry.name)) continue;
      if (objects === null) {
        objects = await openDirectoryChain(gitFd, [Buffer.from("objects")], { create: true });
      }
      let fanout: FileHandle;
      try {
        fanout = await openDirectoryChain(objects.fd, [Buffer.from(entry.name)], {
          create: true,
        });
      } catch (error) {
        throw unsupported(error);
      }
      try {
        const files = await readdir(join(privateObjects, entry.name), { withFileTypes: true });
        for (const file of files) {
          if (!file.isFile() || !OBJECT_TAIL.test(file.name)) continue;
          const name = Buffer.from(file.name);
          let existing = null;
          try {
            existing = await lstatChain(fanout.fd, [name]);
          } catch (error) {
            if (!isPathChanged(error, "ENOENT")) throw unsupported(error);
          }
          if (existing !== null) {
            if (!existing.isFile()) {
              throw new Error("an object path in the repository is not a regular file");
            }
            continue;
          }
          const data = await readFile(join(privateObjects, entry.name, file.name));
          const temporary = Buffer.from(`${file.name}.desk-${process.pid}-${Date.now()}`);
          try {
            await writeNewFileChain(fanout.fd, temporary, data, 0o444);
            await renameChain(fanout.fd, temporary, fanout.fd, name);
          } catch (error) {
            // The helper may have created the temporary before failing.
            await unlinkChain(fanout.fd, temporary).catch(() => {});
            throw error;
          }
        }
      } finally {
        await fanout.close();
      }
    }
  } finally {
    if (objects !== null) await objects.close();
  }
}

// Replaces the project's index with the one the snapshot wrote, under the
// index lock Git itself uses: an existing lock means the user's Git is writing
// and the snapshot fails loudly instead of overwriting it.
export async function publishIndex(gitFd: number, privateDir: string): Promise<void> {
  let data: Buffer;
  try {
    data = await readFile(join(privateDir, "index"));
  } catch (error) {
    if (codeOf(error) === "ENOENT") return;
    throw error;
  }
  const lock = Buffer.from("index.lock");
  let handle: FileHandle;
  try {
    handle = await openNewFileChain(gitFd, lock);
  } catch (error) {
    if (codeOf(error) === "EEXIST") throw new Error("the repository index is locked");
    throw unsupported(error);
  }
  let closed = false;
  try {
    await handle.writeFile(data);
    await handle.chmod(0o644);
    await handle.close();
    closed = true;
    await renameChain(gitFd, lock, gitFd, INDEX);
  } catch (error) {
    // A lock left behind would block the user's own Git and every later
    // snapshot, so any failure after the lock was taken removes it.
    if (!closed) await handle.close().catch(() => {});
    await unlinkChain(gitFd, lock).catch(() => {});
    throw error;
  }
}

// Writes the branch. The lock is taken first, then the value the snapshot used
// as the parent is compared with the value on disk: a branch moved in the
// window fails the snapshot instead of losing the other write.
export async function publishRef(
  gitFd: number,
  head: HeadState,
  commit: string,
  parent: string | null,
): Promise<void> {
  if (head.ref === null) {
    let handle: FileHandle;
    try {
      handle = await openNewFileChain(gitFd, Buffer.from("HEAD.lock"));
    } catch (error) {
      if (codeOf(error) === "EEXIST") throw new Error("the repository HEAD is locked");
      throw unsupported(error);
    }
    let closed = false;
    try {
      const current = await readHead(gitFd);
      if (current.ref !== null || current.id !== parent) {
        throw new Error("the branch moved during the snapshot");
      }
      await handle.writeFile(`${commit}\n`);
      await handle.chmod(0o644);
      await handle.close();
      closed = true;
      await renameChain(gitFd, Buffer.from("HEAD.lock"), gitFd, HEAD);
    } catch (error) {
      if (!closed) await handle.close().catch(() => {});
      await unlinkChain(gitFd, Buffer.from("HEAD.lock")).catch(() => {});
      throw error;
    }
    return;
  }

  const parts = splitPath(head.ref);
  let dir: FileHandle;
  try {
    dir = await openDirectoryChain(gitFd, parts.slice(0, -1), { create: true });
  } catch (error) {
    throw unsupported(error);
  }
  const leaf = parts[parts.length - 1]!;
  const lock = Buffer.concat([leaf, Buffer.from(".lock")]);
  try {
    let handle: FileHandle;
    try {
      handle = await openNewFileChain(dir.fd, lock);
    } catch (error) {
      if (codeOf(error) === "EEXIST") throw new Error("the branch is locked");
      throw unsupported(error);
    }
    let closed = false;
    try {
      const current = await readRef(gitFd, head.ref);
      if (current !== parent) throw new Error("the branch moved during the snapshot");
      await handle.writeFile(`${commit}\n`);
      await handle.chmod(0o644);
      await handle.close();
      closed = true;
      await renameChain(dir.fd, lock, dir.fd, leaf);
    } catch (error) {
      if (!closed) await handle.close().catch(() => {});
      await unlinkChain(dir.fd, lock).catch(() => {});
      throw error;
    }
  } finally {
    await dir.close();
  }
}

// One line per updated ref, in Git's own format. A reflog is a convenience,
// so a failure is logged at debug and never fails the snapshot; a symlink there
// is refused by `O_NOFOLLOW`, never followed.
export async function appendReflog(
  gitFd: number,
  head: HeadState,
  commit: string,
  parent: string | null,
  message: string,
  log: { debug?(message: string): void },
): Promise<void> {
  const old = parent ?? "0".repeat(commit.length);
  const seconds = Math.floor(Date.now() / 1000);
  const oneLine = message.replace(/[\r\n]+/g, " ");
  const line = Buffer.from(
    `${old} ${commit} OpenCode Desk <desk@localhost> ${seconds} +0000\tcommit: ${oneLine}\n`,
  );
  const targets: Buffer[][] = [[Buffer.from("logs"), HEAD]];
  if (head.ref !== null) targets.push([Buffer.from("logs"), ...splitPath(head.ref)]);
  for (const parts of targets) {
    try {
      const dir = await openDirectoryChain(gitFd, parts.slice(0, -1), { create: true });
      try {
        await appendFileChain(dir.fd, parts[parts.length - 1]!, line);
      } finally {
        await dir.close();
      }
    } catch {
      log.debug?.("snapshot: a reflog line could not be written");
    }
  }
}

export interface PublishOptions {
  privateDir: string;
  commit: string;
  parent: string | null;
  head: HeadState;
  message: string;
  log: { debug?(message: string): void };
}

// The repository directory descriptor, the private directory it publishes
// from, and the commit the snapshot built: objects, then the index, then the
// branch, then its reflog line.
export async function publishCommit(gitFd: number, options: PublishOptions): Promise<void> {
  await publishObjects(gitFd, options.privateDir);
  await publishIndex(gitFd, options.privateDir);
  await publishRef(gitFd, options.head, options.commit, options.parent);
  await appendReflog(
    gitFd,
    options.head,
    options.commit,
    options.parent,
    options.message,
    options.log,
  );
}
