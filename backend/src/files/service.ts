import { randomBytes } from "node:crypto";
import {
  constants as C,
  closeSync,
  createReadStream,
  type Dirent,
  fstatSync,
  type PathLike,
  type Stats,
} from "node:fs";
import {
  chmod,
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import type { Readable } from "node:stream";
import {
  errorCodes,
  type FileEntry,
  type FilesResponse,
  fileEntrySchema,
  filesResponseSchema,
} from "@desk/contract";
import { DeskError } from "../common/errors.js";
import { fdPath } from "../common/fds.js";
import type { ProjectHandle } from "../projects/service.js";
import { openBelow, openFileBelow, refusedOpen } from "./descriptors.js";
import {
  checkPath,
  hasHiddenEntry,
  isHiddenEntry,
  MAX_ENTRY_NAME_BYTES,
  validateEntryName,
} from "./paths.js";

// The deployment keeps workspaces group-writable so the user's OpenCode server
// can change what Desk writes (deploy.md §2.2).
const FILE_MODE = 0o664;
const DIRECTORY_MODE = 0o2775;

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
// once, so a failure on a later part leaves nothing behind. The parent
// directory is addressed by its segments: the commit re-opens and re-judges it
// through the project handle it is called with.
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
  discardUploads(handle: ProjectHandle, staged: readonly StagedUpload[]): Promise<void>;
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

// Opens a directory below the project for a listing. The answers follow the
// mapping the listing has always given: a missing folder is 404, a path that
// is not a folder is 400, an inaccessible one is 403.
async function openListedDirectory(
  handle: ProjectHandle,
  dirRelative: string,
): Promise<FileHandle> {
  const parts = checkPath(dirRelative);
  try {
    return await openBelow(handle, parts, { hiddenAllowed: true });
  } catch (error) {
    if (error instanceof DeskError) throw error;
    if (!refusedOpen(error)) throw error;
    if (errorCode(error) === "ENOTDIR") throw invalid("this path is not a folder");
    if (errorCode(error) === "EACCES") throw forbiddenError("this folder is not accessible");
    throw notFound("this folder does not exist");
  }
}

// Opens the parent directory of an entry a write acts on. A parent that is
// gone, not a folder, or inaccessible answers `missing`, the 404 the checks
// have always given for that shape. `hiddenAllowed` keeps removal by alias
// working: removing is allowed where serving and writing are not.
async function openParentDirectory(
  handle: ProjectHandle,
  dirRelative: string,
  missing: DeskError,
  options: { hiddenAllowed?: boolean } = {},
): Promise<FileHandle> {
  const parts = checkPath(dirRelative);
  try {
    return await openBelow(handle, parts, {
      onHidden: hiddenWriteAnswer,
      ...options,
    });
  } catch (error) {
    if (error instanceof DeskError) throw error;
    if (!refusedOpen(error)) throw error;
    throw missing;
  }
}

// Opens one project file, judged through its descriptor. A name that is gone,
// stops mid-path, or cannot be opened answers 404 — what the checks have
// always answered when `stat` failed — and a link that leaves the project
// answers 403 when its target exists and can be opened.
function openVerifiedFileDescriptor(handle: ProjectHandle, relative: string): number {
  if (relative === "") throw invalid("the project root is not a file");
  const parts = checkPath(relative);
  if (hasHiddenEntry(parts)) throw notFound("this file does not exist");
  try {
    return openFileBelow(handle, parts, hiddenReadAnswer);
  } catch (error) {
    if (error instanceof DeskError) throw error;
    if (!refusedOpen(error)) throw error;
    throw notFound("this file does not exist");
  }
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

// Removes one directory through its own descriptor: the entries are read
// through the descriptor, each child directory is opened with
// `O_DIRECTORY | O_NOFOLLOW` — a link is unlinked, never entered — and the
// directory itself is removed through its parent's descriptor, whose last
// component the kernel never follows. Nothing outside the tree is ever listed
// or removed, and an entry that disappears mid-walk is already gone.
async function removeDirectory(parentFd: number, name: string): Promise<void> {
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
    // name now is a link or a file, which the final unlink removes.
    if (errorCode(error) !== "ENOENT") entryChanged = true;
  }
  if (directory !== null) {
    try {
      const entries: Dirent[] = await readdir(fdPath(directory.fd), { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          await removeDirectory(directory.fd, entry.name);
        } else {
          // A symlink at a child name is the entry that disappears.
          await unlinkIgnoringMissing(fdPath(directory.fd, entry.name));
        }
      }
    } finally {
      await directory.close();
    }
  }
  if (directory !== null || entryChanged) {
    await unlinkIgnoringMissing(fdPath(parentFd, name), { directory: directory !== null });
  }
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

// The smallest seam needed to drive a rename failure in tests; production uses
// the real `fs/promises` function.
export interface FileServiceDependencies {
  rename?: (oldPath: PathLike, newPath: PathLike) => Promise<void>;
}

export function createFileService(dependencies: FileServiceDependencies = {}): FileService {
  const renameFile = dependencies.rename ?? rename;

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
  // failure can still discard this one.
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

      const file = await open(fdPath(parent.fd, temp), "w", FILE_MODE);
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
      return {
        relative: joinRelative(dirRelative, filename),
        filename,
        directory: dirRelative,
        temp,
        size: written,
      };
    } finally {
      await parent.close();
    }
  }

  async function discardUploads(
    handle: ProjectHandle,
    staged: readonly StagedUpload[],
  ): Promise<void> {
    await Promise.all(
      staged.map(async (upload) => {
        try {
          const parent = await openParentDirectory(
            handle,
            upload.directory,
            notFound("this folder does not exist"),
            { hiddenAllowed: true },
          );
          try {
            await unlinkIgnoringMissing(fdPath(parent.fd, upload.temp));
          } finally {
            await parent.close();
          }
        } catch {
          // Best effort, as `rm force` was: an undiscardable part stays a
          // `.part` file beside its target.
        }
      }),
    );
  }

  // All or none: the temporary files are already written, so this only
  // renames — through parent directories re-opened and re-judged at commit
  // time, so nothing moves into a directory that was swapped for a link. An
  // entry that already exists is moved aside first and put back when a later
  // rename fails. Two parts may name the same file; renaming in request order
  // keeps exactly one file, the last part's content, as before.
  async function commitUploads(
    handle: ProjectHandle,
    staged: readonly StagedUpload[],
  ): Promise<FileEntry[]> {
    const parents = new Map<string, FileHandle>();
    const targets: string[] = [];
    try {
      for (const upload of staged) {
        if (!parents.has(upload.directory)) {
          parents.set(
            upload.directory,
            await openParentDirectory(
              handle,
              upload.directory,
              notFound("this file does not exist"),
            ),
          );
        }
        const key = joinRelative(upload.directory, upload.filename);
        if (!targets.includes(key)) targets.push(key);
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
        // request already renamed into place, and drop every temporary file.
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
          const parent = parents.get(upload.directory) as FileHandle;
          await unlinkIgnoringMissing(fdPath(parent.fd, upload.temp)).catch(() => {});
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
      for (const parent of parents.values()) await parent.close().catch(() => {});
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
          await removeDirectory(parent.fd, name);
        } else {
          // A link is what disappears, never its target.
          await unlinkIgnoringMissing(fdPath(parent.fd, name));
        }
      } finally {
        await parent.close();
      }
    },

    async open(handle, relative) {
      const fd = openVerifiedFileDescriptor(handle, relative);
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
      const fd = openVerifiedFileDescriptor(handle, relative);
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
