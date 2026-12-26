import { randomBytes } from "node:crypto";
import {
  constants as C,
  closeSync,
  createReadStream,
  createWriteStream,
  type Dirent,
  fstatSync,
  openSync,
  type PathLike,
  type Stats,
} from "node:fs";
import {
  chmod,
  type FileHandle,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative as relativePathOf, sep } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  errorCodes,
  type FileEntry,
  type FilesResponse,
  fileEntrySchema,
  filesResponseSchema,
} from "@desk/contract";
import { DeskError } from "../common/errors.js";
import { fdPath } from "../common/fds.js";
import { OpenCodeError } from "../opencode/errors.js";
import type { ProjectHandle } from "../projects/service.js";
import { judgeDescriptor, openBelow, openFileBelow, refusedOpen } from "./descriptors.js";
import {
  checkPath,
  hasHiddenEntry,
  isHiddenEntry,
  isInside,
  MAX_ENTRY_NAME_BYTES,
  validateEntryName,
} from "./paths.js";

// The deployment keeps workspaces group-writable so the user's OpenCode server
// can change what Desk writes (deploy.md §2.2).
const FILE_MODE = 0o664;
const DIRECTORY_MODE = 0o2775;

// How many times the removal tolerates the entry changing under it before
// the answer is the Desk 409. Exported for the test that pins the bound.
export const MAX_REMOVAL_ATTEMPTS = 4;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

// The name of a temporary entry next to `name`: the name with a random suffix
// when that fits the filesystem's limit of 255 bytes, the suffix alone when it
// does not. A staged upload uses it, and so does the entry that is moved aside
// before the upload replaces it; without it a name near the limit could be
// uploaded once but never replaced.
function temporaryName(name: string, suffix: string): string {
  const preferred = `${name}.${suffix}.part`;
  return Buffer.byteLength(preferred, "utf8") <= MAX_ENTRY_NAME_BYTES
    ? preferred
    : `${suffix}.part`;
}

export type OpenedFile = { stream: Readable; size: number; mtime: Date };

// One part of an upload, written to its temporary file but not yet visible in
// the project. The route stages every part first and commits the whole request
// once, so a failure on a later part leaves nothing behind. The record is
// plain data; the service keeps the parent directory descriptor it staged
// through in a private map, and that descriptor lives from the stage to the
// commit or the discard, so a refusal at commit time can still remove the
// temporary file.
export type StagedUpload = {
  relative: string;
  filename: string;
  directory: string;
  temp: string;
  size: number;
};

// One open, verified project file: a regular file inside the project, judged
// through its descriptor. The descriptor is a raw number — the office preview
// copies from its `/proc/self/fd` path — and the caller closes it once.
export type OpenedSource = { fd: number; size: number; mtimeMs: number };

export type FileService = {
  list(handle: ProjectHandle, dirRelative: string): Promise<FilesResponse>;
  mkdir(handle: ProjectHandle, dirRelative: string, name: string): Promise<FileEntry>;
  rename(handle: ProjectHandle, relative: string, newName: string): Promise<FileEntry>;
  remove(handle: ProjectHandle, relative: string): Promise<void>;
  open(handle: ProjectHandle, relative: string): Promise<OpenedFile>;
  // The verified descriptor the office preview copies its source from.
  openSource(handle: ProjectHandle, relative: string): Promise<OpenedSource>;
  stageUploaded(
    handle: ProjectHandle,
    dirRelative: string,
    filename: string,
    stream: Readable,
    maxBytes: number,
  ): Promise<StagedUpload>;
  commitUploads(handle: ProjectHandle, staged: readonly StagedUpload[]): Promise<FileEntry[]>;
  discardUploads(staged: readonly StagedUpload[]): Promise<void>;
};

function notFound(message: string): DeskError {
  return new DeskError(404, errorCodes.notFound, message);
}

function conflict(message: string): DeskError {
  return new DeskError(409, errorCodes.conflict, message);
}

function invalid(message: string): DeskError {
  return new DeskError(400, errorCodes.invalidRequest, message);
}

function forbiddenError(message: string): DeskError {
  return new DeskError(403, errorCodes.forbidden, message);
}

function invalidName(problem: string): DeskError {
  return invalid(`this name cannot be used (${problem})`);
}

// Hidden configuration entries may not be created, renamed onto, or written
// inside. `.git` is already refused earlier as a reserved name.
function refuseHiddenSegments(parts: readonly string[]): void {
  if (hasHiddenEntry(parts)) throw forbiddenError("this path is not part of the files view");
}

const hiddenWriteAnswer = (): DeskError =>
  forbiddenError("this path is not part of the files view");
const hiddenReadAnswer = (): DeskError => notFound("this file does not exist");

function joinRelative(directory: string, name: string): string {
  return directory === "" ? name : `${directory}/${name}`;
}

function parentOf(relative: string): string {
  const cut = relative.lastIndexOf("/");
  return cut === -1 ? "" : relative.slice(0, cut);
}

async function lstatOrNull(path: PathLike): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch {
    return null;
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

// Opens a directory below the project for a listing. The open is in file
// mode and the judgment decides containment first, so an outside target
// answers 403 whatever its kind; the kind is decided afterwards, on the
// descriptor. A missing or dangling path is 404, a path that is not a folder
// (an intermediate component, a file, a FIFO, a socket) is 400, an
// inaccessible one is 403 — the mapping the listing has always given.
async function openListedDirectory(
  handle: ProjectHandle,
  dirRelative: string,
): Promise<FileHandle> {
  const parts = checkPath(dirRelative);
  let directory: FileHandle;
  try {
    directory = await openBelow(handle, parts, { hiddenAllowed: true });
  } catch (error) {
    if (error instanceof DeskError) throw error;
    if (!refusedOpen(error)) throw error;
    if (errorCode(error) === "ENOTDIR" || errorCode(error) === "ENXIO") {
      throw invalid("this path is not a folder");
    }
    if (errorCode(error) === "EACCES") throw forbiddenError("this folder is not accessible");
    throw notFound("this folder does not exist");
  }
  const info = fstatSync(directory.fd);
  if (!info.isDirectory()) {
    await directory.close();
    throw invalid("this path is not a folder");
  }
  return directory;
}

// Opens the parent directory of an entry a write acts on. The judgment runs
// before the kind is decided: a parent whose target is outside the project
// answers the judge's 403 whatever the target is; a parent that is gone,
// not a folder, a socket, or inaccessible answers `missing`, the 404 the
// checks have always given for that shape. `hiddenAllowed` keeps removal by
// alias working: removing is allowed where serving and writing are not.
async function openParentDirectory(
  handle: ProjectHandle,
  dirRelative: string,
  missing: DeskError,
  options: { hiddenAllowed?: boolean } = {},
): Promise<FileHandle> {
  const parts = checkPath(dirRelative);
  let parent: FileHandle;
  try {
    parent = await openBelow(handle, parts, {
      onHidden: hiddenWriteAnswer,
      ...options,
    });
  } catch (error) {
    if (error instanceof DeskError) throw error;
    if (!refusedOpen(error)) throw error;
    throw missing;
  }
  const info = fstatSync(parent.fd);
  if (!info.isDirectory()) {
    await parent.close();
    throw missing;
  }
  return parent;
}

// A file the owning OpenCode server reads, for a project file the desk
// account cannot open itself (mode 600, or an ACL that gives it nothing).
// The server runs as the project's account, so it can open the file; Desk
// still decides containment and hidden entries before asking it.
export type RemoteFile = { stream: Readable; size: number; mtime: Date };

type ReadAttempt = { kind: "fd"; fd: number } | { kind: "remote"; remote: RemoteFile };

// The project-relative path of a fallback target as its resolved real path
// names it, or null when it is gone, outside the project, hidden, or not a
// regular file. A link that stays inside the project resolves to its target,
// which is what the owning server is asked for; a link that leaves the
// project never reaches the server.
async function fallbackTarget(handle: ProjectHandle, relative: string): Promise<string | null> {
  let real: string;
  try {
    real = await realpath(join(handle.realPath, relative));
  } catch {
    return null;
  }
  if (!isInside(handle.realPath, real)) return null;
  const remainder = relativePathOf(handle.realPath, real);
  if (remainder === "") return null;
  const parts = remainder.split(sep);
  if (parts.some(isHiddenEntry)) return null;
  try {
    const info = await stat(real);
    if (!info.isFile()) return null;
  } catch {
    return null;
  }
  return parts.join("/");
}

async function entryAt(parentFd: number, name: string, relative: string): Promise<FileEntry> {
  const info = await lstat(fdPath(parentFd, name));
  const kind: FileEntry["kind"] = info.isDirectory() ? "dir" : "file";
  return fileEntrySchema.parse({
    name,
    path: relative,
    kind,
    size: kind === "file" ? info.size : null,
    modifiedAt: Math.floor(info.mtimeMs),
  });
}

async function unlinkIgnoringMissing(
  path: string,
  options: { directory?: boolean } = {},
): Promise<void> {
  try {
    if (options.directory === true) await rmdir(path);
    else await unlink(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

// The smallest seams needed to drive failures in tests; production uses the
// real `fs/promises` functions. The removal seam (`unlink`, `rmdir`) exists
// so a test can change an entry's kind at the exact moment the walk reaches
// the final removal.
export interface FileServiceDependencies {
  rename?: (oldPath: PathLike, newPath: PathLike) => Promise<void>;
  unlink?: (path: PathLike) => Promise<void>;
  rmdir?: (path: PathLike) => Promise<void>;
  // Reads one resolved, non-hidden project file as the project's account,
  // used only when the desk account's own open answers EACCES.
  readAsOwner?: (handle: ProjectHandle, relative: string) => Promise<RemoteFile>;
}

export function createFileService(dependencies: FileServiceDependencies = {}): FileService {
  const renameFile = dependencies.rename ?? rename;
  const unlinkEntry = dependencies.unlink ?? unlink;
  const removeDirectoryEntry = dependencies.rmdir ?? rmdir;
  const readAsOwner = dependencies.readAsOwner;

  // The parent directory each staged record holds from its stage to its
  // commit or discard, keyed by the record inside the service so the exported
  // `StagedUpload` shape stays plain. An entry is deleted exactly when its
  // handle has been closed — the commit and the discard both do that — so a
  // discard after a commit, or a second discard, is a no-op, and a commit
  // refusal can still remove the temporary file through the held descriptor.
  const heldParents = new WeakMap<StagedUpload, FileHandle>();

  // Asks the project's owning OpenCode server for the bytes when the desk
  // account's open answered EACCES. The resolved target is checked again after
  // the server answers, so a name swapped for a hidden or outside target
  // while the request ran closes the stream instead of serving it.
  async function fallbackFile(handle: ProjectHandle, relative: string): Promise<RemoteFile | null> {
    if (readAsOwner === undefined) return null;
    const target = await fallbackTarget(handle, relative);
    if (target === null) return null;
    let remote: RemoteFile;
    try {
      remote = await readAsOwner(handle, target);
    } catch (error) {
      if (error instanceof DeskError) throw error;
      if (error instanceof OpenCodeError) {
        if (error.kind === "http" && error.status === 404) {
          throw notFound("this file does not exist");
        }
        throw new DeskError(
          503,
          errorCodes.opencodeUnavailable,
          "OpenCode cannot be reached right now",
        );
      }
      throw error;
    }
    const after = await fallbackTarget(handle, relative);
    if (after === null || after !== target) {
      remote.stream.destroy();
      throw notFound("this file does not exist");
    }
    return remote;
  }

  // Opens one project file, judged through its descriptor. A name that is
  // gone, stops mid-path, is too long, or cannot be opened answers 404 — what
  // the checks have always answered when `stat` failed — an entry that exists
  // but is not a file (a socket, like a FIFO) answers 400, and a link that
  // leaves the project answers 403 when its target exists and can be opened.
  // An EACCES open of a regular file inside the project falls back to the
  // owning server when one is wired; a target that is hidden, outside, or not
  // a file keeps the same 404.
  async function openForRead(handle: ProjectHandle, relative: string): Promise<ReadAttempt> {
    if (relative === "") throw invalid("the project root is not a file");
    const parts = checkPath(relative);
    if (hasHiddenEntry(parts)) throw notFound("this file does not exist");
    try {
      return { kind: "fd", fd: openFileBelow(handle, parts, hiddenReadAnswer) };
    } catch (error) {
      if (error instanceof DeskError) throw error;
      if (!refusedOpen(error)) throw error;
      if (errorCode(error) === "ENXIO") throw invalid("this path is not a file");
      if (errorCode(error) === "EACCES") {
        const remote = await fallbackFile(handle, relative);
        if (remote !== null) return { kind: "remote", remote };
      }
      throw notFound("this file does not exist");
    }
  }

  // Writes a remote source's bytes into a private temporary file and returns
  // an open descriptor to it. The directory is removed before returning; the
  // descriptor keeps the bytes readable through `/proc/self/fd/<fd>` for the
  // office conversion's copy.
  async function materialize(remote: RemoteFile): Promise<number> {
    const directory = await mkdtemp(join(tmpdir(), "desk-source-"));
    const path = join(directory, "source");
    try {
      await pipeline(remote.stream, createWriteStream(path, { flags: "wx", mode: 0o600 }));
      const fd = openSync(path, C.O_RDONLY);
      await unlink(path).catch(() => {});
      await rmdir(directory).catch(() => {});
      return fd;
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  // The final removal of one entry through its parent's pinned descriptor,
  // tolerant of the entry changing kind between the walk and this call:
  // `rmdir` answering ENOTDIR means a link or a regular file sits at the
  // name now, and that entry is what disappears (it is unlinked); `unlink`
  // answering EISDIR means a directory sits there now, and the walk runs
  // once more before removing it; `rmdir` answering ENOTEMPTY means an
  // entry arrived while the walk emptied the folder, and the walk runs once
  // more so one late file does not turn the request into an error. The
  // flip-flop is bounded; past the bound the answer is the Desk 409, never
  // a raw error. The account being unable to change the folder (EACCES,
  // EPERM) is the 403 below. ENOENT stays ignored.
  async function removeEntryFinal(
    parentFd: number,
    name: string,
    expectDirectory: boolean,
    attempt = 0,
  ): Promise<void> {
    if (attempt >= MAX_REMOVAL_ATTEMPTS) {
      throw conflict("this entry changed while it was being removed");
    }
    try {
      if (expectDirectory) await removeDirectoryEntry(fdPath(parentFd, name));
      else await unlinkEntry(fdPath(parentFd, name));
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT") return;
      if (code === "EACCES" || code === "EPERM") {
        throw forbiddenError("this folder cannot be changed");
      }
      if (expectDirectory && code === "ENOTDIR") {
        return removeEntryFinal(parentFd, name, false, attempt + 1);
      }
      if (expectDirectory && code === "ENOTEMPTY") {
        await removeTree(parentFd, name, attempt + 1);
        return;
      }
      if (!expectDirectory && code === "EISDIR") {
        await removeTree(parentFd, name, attempt + 1);
        return;
      }
      throw error;
    }
  }

  // Walks one directory and removes it through descriptors. The entries are
  // read through the descriptor, each child directory is opened with
  // `O_DIRECTORY | O_NOFOLLOW` — a link is unlinked, never entered — and the
  // directory itself is removed through its parent's descriptor, whose last
  // component the kernel never follows. Nothing outside the tree is ever
  // listed or removed; an entry that disappears mid-walk is already gone,
  // and one that changes kind under the walk ends in `removeEntryFinal`'s
  // Desk answer, never a raw error.
  async function removeTree(parentFd: number, name: string, attempt = 0): Promise<void> {
    let directory: FileHandle | null = null;
    let entryChanged = false;
    try {
      directory = await open(fdPath(parentFd, name), C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
    } catch (error) {
      if (errorCode(error) === "EACCES") {
        throw forbiddenError("this folder is not accessible");
      }
      if (!refusedOpen(error)) throw error;
      // The entry stopped being a directory (or is gone): what sits at the
      // name now is removed by the final call below.
      if (errorCode(error) !== "ENOENT") entryChanged = true;
    }
    if (directory !== null) {
      try {
        const entries: Dirent[] = await readdir(fdPath(directory.fd), { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            await removeTree(directory.fd, entry.name, attempt);
          } else {
            // A symlink at a child name is the entry that disappears.
            await removeEntryFinal(directory.fd, entry.name, false, attempt);
          }
        }
      } finally {
        await directory.close();
      }
    }
    if (directory !== null || entryChanged) {
      await removeEntryFinal(parentFd, name, directory !== null, attempt);
    }
  }

  // The bytes of one part. A failure while reading them is the multipart
  // parser's (it destroys the part's stream when the body is incomplete or
  // malformed): the body is unusable, which is the client's fault, answered
  // in Desk's words with none of the parser's text.
  async function* chunksOf(stream: Readable): AsyncGenerator<Buffer> {
    try {
      for await (const chunk of stream) {
        yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      }
    } catch {
      throw new DeskError(
        400,
        errorCodes.invalidRequest,
        "the multipart body is malformed or incomplete",
      );
    }
  }

  // Validates one part and writes it to a temporary file next to its target,
  // through the pinned parent directory. Nothing becomes visible here:
  // `commitUploads` renames the whole request into place, so a later part's
  // failure can still discard this one. The parent descriptor stays open past
  // the return, held for the commit or the discard; every failure path on the
  // way closes it.
  async function stageUploaded(
    handle: ProjectHandle,
    dirRelative: string,
    filename: string,
    stream: Readable,
    maxBytes: number,
  ): Promise<StagedUpload> {
    const problem = validateEntryName(filename);
    if (problem !== null) throw invalidName(problem);
    const parts = checkPath(dirRelative);
    refuseHiddenSegments([...parts, filename]);
    const parent = await openParentDirectory(
      handle,
      dirRelative,
      notFound("this folder does not exist"),
    );
    try {
      const existing = await lstatOrNull(fdPath(parent.fd, filename));
      if (existing?.isDirectory()) {
        throw conflict("an entry with this name already exists");
      }

      const suffix = randomBytes(6).toString("hex");
      const temp = temporaryName(filename, suffix);

      let file: FileHandle;
      try {
        file = await open(fdPath(parent.fd, temp), "w", FILE_MODE);
      } catch (error) {
        // The parent was judged, so a refusal here is the account being
        // unable to change the folder it sits in, not the path leaving.
        if (errorCode(error) === "EACCES" || errorCode(error) === "EPERM") {
          throw forbiddenError("this folder cannot be changed");
        }
        throw error;
      }
      let written = 0;
      let tooLarge = false;
      try {
        for await (const buffer of chunksOf(stream)) {
          if (tooLarge) continue; // drain the request, keep nothing
          written += buffer.length;
          if (written > maxBytes) {
            tooLarge = true;
            continue;
          }
          let offset = 0;
          while (offset < buffer.length) {
            const { bytesWritten } = await file.write(buffer, offset, buffer.length - offset);
            offset += bytesWritten;
          }
        }
      } catch (error) {
        await file.close().catch(() => {});
        await unlinkIgnoringMissing(fdPath(parent.fd, temp)).catch(() => {});
        throw error;
      }
      if (tooLarge) {
        // Release the bytes before the file goes, but a failure in releasing
        // or closing must not keep the temporary file.
        await file.truncate(0).catch(() => {});
        await file.close().catch(() => {});
        await unlinkIgnoringMissing(fdPath(parent.fd, temp));
        throw new DeskError(413, errorCodes.tooLarge, "this file is larger than the upload limit");
      }
      try {
        await file.close();
        await chmod(fdPath(parent.fd, temp), FILE_MODE);
      } catch (error) {
        await unlinkIgnoringMissing(fdPath(parent.fd, temp)).catch(() => {});
        throw error;
      }
      const record: StagedUpload = {
        relative: joinRelative(dirRelative, filename),
        filename,
        directory: dirRelative,
        temp,
        size: written,
      };
      heldParents.set(record, parent);
      return record;
    } catch (error) {
      await parent.close().catch(() => {});
      throw error;
    }
  }

  // Removes the temporary files through the descriptors their records hold.
  // A record whose handle is already consumed (a discard after a commit, or a
  // second discard) is a no-op. Best effort, as `rm force` was: an
  // undiscardable part stays a `.part` file beside its target.
  async function discardUploads(staged: readonly StagedUpload[]): Promise<void> {
    for (const upload of staged) {
      const parent = heldParents.get(upload);
      if (parent === undefined) continue;
      heldParents.delete(upload);
      try {
        await unlinkIgnoringMissing(fdPath(parent.fd, upload.temp));
      } catch {
        // The part stays behind; the answer of the request is unaffected.
      } finally {
        await parent.close().catch(() => {});
      }
    }
  }

  // All or none: the temporary files are already written, so this only
  // renames — through the parent descriptors the stage held, judged once more
  // at commit time. A parent whose real path no longer sits inside the
  // project (the folder was renamed away, or a hidden entry was planted
  // below it) refuses the whole request, and its temporary file is removed
  // through the same descriptor before it closes: a failed upload lands
  // nothing. An entry that already exists is moved aside first and put back
  // when a later rename fails. Two parts may name the same file; renaming in
  // request order keeps exactly one file, the last part's content, as before.
  async function commitUploads(
    handle: ProjectHandle,
    staged: readonly StagedUpload[],
  ): Promise<FileEntry[]> {
    const parents = new Map<string, FileHandle>();
    const held: FileHandle[] = [];
    const seen = new Set<number>();
    for (const upload of staged) {
      const parent = heldParents.get(upload);
      if (parent === undefined) {
        throw new Error("the staged upload has no held parent directory");
      }
      if (!seen.has(parent.fd)) {
        seen.add(parent.fd);
        held.push(parent);
      }
      if (!parents.has(upload.directory)) parents.set(upload.directory, parent);
    }
    const targets: string[] = [];
    for (const upload of staged) {
      const key = joinRelative(upload.directory, upload.filename);
      if (!targets.includes(key)) targets.push(key);
    }
    const releaseHeld = async (): Promise<void> => {
      for (const upload of staged) heldParents.delete(upload);
      for (const parent of held) await parent.close().catch(() => {});
    };
    try {
      // The judgment runs before anything moves. A refusal removes every
      // temporary file through the descriptor it was staged through, so the
      // user's folder keeps no `.part` file from a refused commit.
      try {
        for (const parent of held) {
          judgeDescriptor(handle, parent.fd, { onHidden: hiddenWriteAnswer });
        }
      } catch (error) {
        for (const upload of staged) {
          const heldParent = heldParents.get(upload);
          if (heldParent !== undefined) {
            await unlinkIgnoringMissing(fdPath(heldParent.fd, upload.temp)).catch(() => {});
          }
        }
        throw error;
      }
      const backups = new Map<string, string | null>();
      try {
        for (const target of targets) {
          const [directory, filename] = splitTarget(target);
          const parent = parents.get(directory) as FileHandle;
          const existing = await lstatOrNull(fdPath(parent.fd, filename));
          if (existing?.isDirectory()) throw conflict("an entry with this name already exists");
          if (existing === null) {
            backups.set(target, null);
            continue;
          }
          const backup = temporaryName(filename, randomBytes(6).toString("hex"));
          await renameFile(fdPath(parent.fd, filename), fdPath(parent.fd, backup));
          backups.set(target, backup);
        }
        for (const upload of staged) {
          const parent = parents.get(upload.directory) as FileHandle;
          await renameFile(fdPath(parent.fd, upload.temp), fdPath(parent.fd, upload.filename));
        }
      } catch (error) {
        // Nothing may land: put the original entries back, delete what this
        // request already renamed into place, and drop every temporary file
        // through the descriptor it was staged through.
        for (const target of [...targets].reverse()) {
          const [directory, filename] = splitTarget(target);
          const parent = parents.get(directory) as FileHandle;
          const backup = backups.get(target);
          if (backup === null) {
            await unlinkIgnoringMissing(fdPath(parent.fd, filename)).catch(() => {});
          } else if (backup !== undefined) {
            await renameFile(fdPath(parent.fd, backup), fdPath(parent.fd, filename)).catch(
              () => {},
            );
          }
        }
        for (const upload of staged) {
          const heldParent = heldParents.get(upload);
          if (heldParent !== undefined) {
            await unlinkIgnoringMissing(fdPath(heldParent.fd, upload.temp)).catch(() => {});
          }
        }
        const code = errorCode(error);
        if (code === "ENOENT") throw notFound("this file does not exist");
        if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR") {
          throw conflict("an entry with this name already exists");
        }
        throw error;
      }
      for (const [target, backup] of backups) {
        if (backup !== null) {
          const [directory] = splitTarget(target);
          const parent = parents.get(directory) as FileHandle;
          await unlinkIgnoringMissing(fdPath(parent.fd, backup)).catch(() => {});
        }
      }
      return await Promise.all(
        staged.map(async (upload) => {
          const parent = parents.get(upload.directory) as FileHandle;
          return entryAt(parent.fd, upload.filename, upload.relative);
        }),
      );
    } finally {
      await releaseHeld();
    }
  }

  return {
    async list(handle, dirRelative) {
      const directory = await openListedDirectory(handle, dirRelative);
      try {
        const dirents: Dirent[] = await readdir(fdPath(directory.fd), { withFileTypes: true });
        const entries = await Promise.all(
          dirents
            .filter((dirent) => !isHiddenEntry(dirent.name))
            .map(async (dirent): Promise<FileEntry> => {
              const info = await lstatOrNull(fdPath(directory.fd, dirent.name));
              const kind: FileEntry["kind"] = dirent.isDirectory() ? "dir" : "file";
              return {
                name: dirent.name,
                path: joinRelative(dirRelative, dirent.name),
                kind,
                size: kind === "file" && info !== null ? info.size : null,
                modifiedAt: info !== null ? Math.floor(info.mtimeMs) : null,
              };
            }),
        );
        entries.sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
          return collator.compare(a.name, b.name);
        });
        return filesResponseSchema.parse({ path: dirRelative, entries });
      } finally {
        await directory.close();
      }
    },

    async mkdir(handle, dirRelative, name) {
      const problem = validateEntryName(name);
      if (problem !== null) throw invalidName(problem);
      const parts = checkPath(dirRelative);
      refuseHiddenSegments([...parts, name]);
      const parent = await openParentDirectory(
        handle,
        dirRelative,
        notFound("this folder does not exist"),
      );
      try {
        try {
          await mkdir(fdPath(parent.fd, name), { mode: DIRECTORY_MODE });
        } catch (error) {
          if (errorCode(error) === "EEXIST") {
            throw conflict("an entry with this name already exists");
          }
          // The parent was judged and opened, so a refusal here is the
          // account being unable to change it; every other refused code is
          // the shape the checks have always answered 404 for.
          if (errorCode(error) === "EACCES" || errorCode(error) === "EPERM") {
            throw forbiddenError("this folder cannot be changed");
          }
          if (refusedOpen(error)) throw notFound("this folder does not exist");
          throw error;
        }
        // The mode keeps the setgid bit the directory convention asks for
        // whatever the umask did; the entry is brand new, judged by the open.
        await chmod(fdPath(parent.fd, name), DIRECTORY_MODE);
        return await entryAt(parent.fd, name, joinRelative(dirRelative, name));
      } finally {
        await parent.close();
      }
    },

    async rename(handle, relative, newName) {
      if (relative === "") throw invalid("the project root cannot be renamed");
      const problem = validateEntryName(newName);
      if (problem !== null) throw invalidName(problem);
      const sourceParts = checkPath(relative);
      refuseHiddenSegments(sourceParts);
      const missing = notFound("this entry does not exist");
      const sourceParent = await openParentDirectory(handle, parentOf(relative), missing);
      try {
        const sourceName = sourceParts[sourceParts.length - 1] as string;
        // The entry itself is addressed by name through the pinned parent, so
        // a symlink is what moves; its target keeps its place.
        const sourceInfo = await lstatOrNull(fdPath(sourceParent.fd, sourceName));
        if (sourceInfo === null) throw missing;
        const targetRelative = joinRelative(parentOf(relative), newName);
        refuseHiddenSegments(checkPath(targetRelative));
        const targetParent = await openParentDirectory(handle, parentOf(targetRelative), missing);
        try {
          const samePlace =
            parentOf(relative) === parentOf(targetRelative) && sourceName === newName;
          if (!samePlace) {
            const existing = await lstatOrNull(fdPath(targetParent.fd, newName));
            if (existing !== null) throw conflict("an entry with this name already exists");
            try {
              await rename(fdPath(sourceParent.fd, sourceName), fdPath(targetParent.fd, newName));
            } catch (error) {
              if (errorCode(error) === "ENOENT") throw missing;
              if (errorCode(error) === "EACCES" || errorCode(error) === "EPERM") {
                throw forbiddenError("this folder cannot be changed");
              }
              if (errorCode(error) === "EEXIST" || errorCode(error) === "ENOTEMPTY") {
                throw conflict("an entry with this name already exists");
              }
              throw error;
            }
          }
          return await entryAt(targetParent.fd, newName, targetRelative);
        } finally {
          await targetParent.close();
        }
      } finally {
        await sourceParent.close();
      }
    },

    async remove(handle, relative) {
      if (relative === "") throw invalid("the project root cannot be removed");
      const parts = checkPath(relative);
      const missing = notFound("this entry does not exist");
      const parent = await openParentDirectory(handle, parentOf(relative), missing, {
        hiddenAllowed: true,
      });
      try {
        const name = parts[parts.length - 1] as string;
        const info = await lstatOrNull(fdPath(parent.fd, name));
        if (info === null) throw missing;
        if (info.isDirectory()) {
          await removeTree(parent.fd, name);
        } else {
          // A link is what disappears, never its target.
          await removeEntryFinal(parent.fd, name, false);
        }
      } finally {
        await parent.close();
      }
    },

    async open(handle, relative) {
      const attempt = await openForRead(handle, relative);
      if (attempt.kind === "remote") {
        return {
          stream: attempt.remote.stream,
          size: attempt.remote.size,
          mtime: attempt.remote.mtime,
        };
      }
      const { fd } = attempt;
      // The stream owns the descriptor: it closes it when the response has
      // been sent (or on error), so no request leaks one.
      const info = fstatSync(fd);
      if (!info.isFile()) {
        closeSync(fd);
        throw invalid("this path is not a file");
      }
      let stream: Readable;
      try {
        stream = createReadStream("", { fd, autoClose: true, start: 0 });
      } catch (error) {
        closeSync(fd);
        throw error;
      }
      return { stream, size: info.size, mtime: info.mtime };
    },

    async openSource(handle, relative) {
      const attempt = await openForRead(handle, relative);
      if (attempt.kind === "remote") {
        const fd = await materialize(attempt.remote);
        return {
          fd,
          size: attempt.remote.size,
          mtimeMs: attempt.remote.mtime.getTime(),
        };
      }
      const { fd } = attempt;
      const info = fstatSync(fd);
      if (!info.isFile()) {
        closeSync(fd);
        throw invalid("this path is not a file");
      }
      return { fd, size: info.size, mtimeMs: info.mtimeMs };
    },

    stageUploaded,
    commitUploads,
    discardUploads,
  };
}

function splitTarget(target: string): [directory: string, filename: string] {
  const cut = target.lastIndexOf("/");
  return cut === -1 ? ["", target] : [target.slice(0, cut), target.slice(cut + 1)];
}
