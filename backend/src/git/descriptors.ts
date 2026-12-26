import { constants as C } from "node:fs";
import { type FileHandle, lstat, mkdir, open, readlink, rename, unlink } from "node:fs/promises";

// Paths are bytes: Git's `-z` output is split on NUL and every component is a
// Buffer, so a name that is not valid UTF-8 survives unchanged. The helpers in
// this module never take an absolute path below the root they were given: each
// component is opened relative to a descriptor for the previous one.
//
// A descriptor pins the inode it was opened on. Whoever renames or replaces a
// directory afterwards, the descriptor still refers to the directory Desk
// opened, and `O_NOFOLLOW` refuses a symbolic link at every component. `O_NOFOLLOW`
// does not stop `.` or `..`, which the kernel resolves inside the pinned
// directory's parent, so no chain accepts either: a component is a name.

// A path that could not be opened because it changed during the snapshot
// (removed, replaced by a link, no longer a directory). Such a path is left out
// of this snapshot; the next one records it.
export class PathChangedError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`the path changed during the snapshot (${code})`);
    this.code = code;
  }
}

const CHANGED_CODES = new Set(["ELOOP", "ENOENT", "ENOTDIR", "EINVAL"]);

function codeOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

function changed(error: unknown, extra: readonly string[] = []): Error {
  const code = codeOf(error);
  if (code !== null && (CHANGED_CODES.has(code) || extra.includes(code))) {
    return new PathChangedError(code);
  }
  return error instanceof Error ? error : new Error(String(error));
}

export function isPathChanged(error: unknown, code?: string): error is PathChangedError {
  return error instanceof PathChangedError && (code === undefined || error.code === code);
}

// `/proc/self/fd/<fd>/<name>`: the kernel resolves the descriptor to the
// directory it pins, so no ancestor of `name` is looked up by path.
function procPath(fd: number, name: Buffer | string): Buffer {
  const bytes = typeof name === "string" ? Buffer.from(name) : name;
  // `.` and `..` would walk the chain out of the directory its descriptor pins,
  // and an empty component names the directory itself. Neither is a path a
  // caller builds, so the primitive refuses both instead of resolving them.
  if (
    bytes.length === 0 ||
    (bytes[0] === 0x2e && (bytes.length === 1 || (bytes.length === 2 && bytes[1] === 0x2e)))
  ) {
    throw new Error("a path component is empty, `.` or `..`");
  }
  return Buffer.concat([Buffer.from(`/proc/self/fd/${fd}/`), bytes]);
}

export function splitPath(path: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let position = 0; position <= path.length; position += 1) {
    if (position === path.length || path[position] === 0x2f) {
      parts.push(path.subarray(start, position));
      start = position + 1;
    }
  }
  return parts;
}

// Opens a directory the snapshot was told about once, refusing a symlink.
export async function openDirectory(path: string): Promise<FileHandle> {
  try {
    return await open(path, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
  } catch (error) {
    throw changed(error);
  }
}

// Opens (and optionally creates) `parts` relative to `baseFd`, one component at
// a time, each with `O_NOFOLLOW`. The returned handle pins the last component;
// every handle opened on the way is closed.
export async function openDirectoryChain(
  baseFd: number,
  parts: readonly Buffer[],
  options: { create?: boolean } = {},
): Promise<FileHandle> {
  if (parts.length === 0) throw new Error("an empty directory chain was requested");
  const opened: FileHandle[] = [];
  try {
    let current = baseFd;
    for (const part of parts) {
      let next: FileHandle;
      try {
        next = await open(procPath(current, part), C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
      } catch (error) {
        if (options.create === true && codeOf(error) === "ENOENT") {
          try {
            await mkdir(procPath(current, part));
          } catch (createError) {
            if (codeOf(createError) !== "EEXIST") throw createError;
          }
          next = await open(procPath(current, part), C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
        } else {
          throw error;
        }
      }
      opened.push(next);
      current = next.fd;
    }
    const last = opened.pop();
    if (last === undefined) throw new Error("an empty directory chain was requested");
    try {
      for (const handle of opened) await handle.close();
    } catch (error) {
      // A failed close of an intermediate must not leak the handle the caller
      // was about to receive.
      await last.close().catch(() => {});
      throw error;
    }
    return last;
  } catch (error) {
    for (const handle of opened) await handle.close().catch(() => {});
    throw changed(error);
  }
}

// Opens a file relative to a pinned directory, never following a symlink at the
// final component. `O_NONBLOCK` keeps a FIFO that replaced the file from
// blocking the snapshot; the caller checks the opened kind.
export async function openFileChain(dirFd: number, name: Buffer): Promise<FileHandle> {
  try {
    return await open(procPath(dirFd, name), C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  } catch (error) {
    throw changed(error);
  }
}

// The stat of a path relative to a pinned directory, with the final component
// not followed. A missing intermediate component or a symlink is reported as a
// changed path.
export async function lstatChain(dirFd: number, parts: readonly Buffer[]) {
  if (parts.length === 0) throw new Error("an empty path was requested");
  const parent =
    parts.length === 1
      ? null
      : await openDirectoryChain(dirFd, parts.slice(0, -1)).catch((error: unknown) => {
          throw changed(error);
        });
  try {
    return await lstat(procPath(parent === null ? dirFd : parent.fd, parts[parts.length - 1]!), {
      bigint: true,
    });
  } catch (error) {
    throw changed(error);
  } finally {
    if (parent !== null) await parent.close();
  }
}

// The target of a symlink relative to a pinned directory, as bytes. The link
// itself is read; nothing it names is opened.
export async function readLinkChain(dirFd: number, name: Buffer): Promise<Buffer> {
  try {
    return await readlink(procPath(dirFd, name), { encoding: "buffer" });
  } catch (error) {
    throw changed(error);
  }
}

// Reads a whole file that Desk is about to parse as bytes. Desk owns the
// maximum: the file is project-controlled, and a huge one would be read into
// the backend's memory. The refusal names the role, never a path.
export async function readFileChain(
  dirFd: number,
  name: Buffer,
  maxBytes: number,
  what: string,
): Promise<Buffer> {
  const handle = await openFileChain(dirFd, name);
  try {
    const stat = await handle.stat({ bigint: true });
    if (stat.size > BigInt(maxBytes)) {
      throw new Error(`the ${what} is larger than ${maxBytes} bytes`);
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

// Opens a new file (refusing an existing one) through a pinned directory. The
// caller writes and closes it, so a lock can be taken before the value it
// guards is compared.
export async function openNewFileChain(dirFd: number, name: Buffer): Promise<FileHandle> {
  try {
    return await open(
      procPath(dirFd, name),
      C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    throw changed(error);
  }
}

// Creates a new file (refusing an existing one) through a pinned directory and
// writes the bytes into it.
export async function writeNewFileChain(
  dirFd: number,
  name: Buffer,
  data: Buffer,
  mode: number,
): Promise<void> {
  let handle: FileHandle;
  try {
    handle = await open(
      procPath(dirFd, name),
      C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    throw changed(error);
  }
  try {
    await handle.writeFile(data);
    await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

// Appends to a file through a pinned directory, creating it when missing. A
// symlink at the name is refused, never followed. A new reflog is created
// group-writable so the user's own Git can append to it, regardless of the
// caller's umask and the directory's ACL mask.
export async function appendFileChain(dirFd: number, name: Buffer, data: Buffer): Promise<void> {
  let handle: FileHandle;
  let created = false;
  try {
    handle = await open(
      procPath(dirFd, name),
      C.O_WRONLY | C.O_APPEND | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW,
      0o664,
    );
    created = true;
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw changed(error);
    try {
      handle = await open(procPath(dirFd, name), C.O_WRONLY | C.O_APPEND | C.O_NOFOLLOW);
    } catch (openError) {
      throw changed(openError);
    }
  }
  try {
    await handle.writeFile(data);
    if (created) await handle.chmod(0o664);
  } finally {
    await handle.close();
  }
}

export async function renameChain(
  fromDirFd: number,
  fromName: Buffer,
  toDirFd: number,
  toName: Buffer,
): Promise<void> {
  await rename(procPath(fromDirFd, fromName), procPath(toDirFd, toName));
}

export async function unlinkChain(dirFd: number, name: Buffer): Promise<void> {
  await unlink(procPath(dirFd, name));
}

// The kernel's own answer for "which directory does this descriptor pin",
// used once to name the resolved repository directory to Git.
export function descriptorPath(fd: number): string {
  return `/proc/self/fd/${fd}`;
}
