import { randomBytes } from "node:crypto";
import { createReadStream, type Dirent, type PathLike, type Stats } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Readable } from "node:stream";
import {
  errorCodes,
  type FileEntry,
  type FilesResponse,
  fileEntrySchema,
  filesResponseSchema,
} from "@desk/contract";
import type { UserContext } from "../common/config.js";
import { DeskError } from "../common/errors.js";
import type { ProjectService } from "../projects/service.js";
import {
  hasHiddenEntry,
  hasHiddenRealPath,
  isHiddenEntry,
  MAX_ENTRY_NAME_BYTES,
  resolveEntryInside,
  resolveInside,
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
// once, so a failure on a later part leaves nothing behind.
export type StagedUpload = {
  relative: string;
  filename: string;
  target: string;
  temp: string;
  size: number;
};

export type FileService = {
  list(user: UserContext, projectId: string, dirRelative: string): Promise<FilesResponse>;
  mkdir(
    user: UserContext,
    projectId: string,
    dirRelative: string,
    name: string,
  ): Promise<FileEntry>;
  rename(
    user: UserContext,
    projectId: string,
    relative: string,
    newName: string,
  ): Promise<FileEntry>;
  remove(user: UserContext, projectId: string, relative: string): Promise<void>;
  open(user: UserContext, projectId: string, relative: string): Promise<OpenedFile>;
  stageUploaded(
    user: UserContext,
    projectId: string,
    dirRelative: string,
    filename: string,
    stream: Readable,
    maxBytes: number,
  ): Promise<StagedUpload>;
  commitUploads(staged: readonly StagedUpload[]): Promise<FileEntry[]>;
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

function forbidden(message: string): DeskError {
  return new DeskError(403, errorCodes.forbidden, message);
}

function invalidName(problem: string): DeskError {
  return invalid(`this name cannot be used (${problem})`);
}

// Hidden configuration entries may not be created, renamed onto, or written
// inside. `.git` is already refused earlier as a reserved name.
function refuseHiddenSegments(parts: readonly string[]): void {
  if (hasHiddenEntry(parts)) throw forbidden("this path is not part of the files view");
}

function joinRelative(directory: string, name: string): string {
  return directory === "" ? name : `${directory}/${name}`;
}

function parentOf(relative: string): string {
  const cut = relative.lastIndexOf("/");
  return cut === -1 ? "" : relative.slice(0, cut);
}

async function statOrNull(path: PathLike): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch {
    return null;
  }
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

async function entryAt(relative: string, name: string, absolute: string): Promise<FileEntry> {
  const info = await lstat(absolute);
  const kind: FileEntry["kind"] = info.isDirectory() ? "dir" : "file";
  return fileEntrySchema.parse({
    name,
    path: relative,
    kind,
    size: kind === "file" ? info.size : null,
    modifiedAt: Math.floor(info.mtimeMs),
  });
}

// The smallest seam needed to drive a rename failure in tests; production uses
// the real `fs/promises` function.
export interface FileServiceDependencies {
  rename?: (oldPath: PathLike, newPath: PathLike) => Promise<void>;
}

export function createFileService(
  projects: ProjectService,
  dependencies: FileServiceDependencies = {},
): FileService {
  const renameFile = dependencies.rename ?? rename;

  function requireProject(user: UserContext, projectId: string): string {
    const dir = projects.resolveDir(user, projectId);
    if (dir === null) throw notFound("this project does not exist");
    return dir;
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

  // Validates one part and writes it to a temporary file next to its target.
  // Nothing becomes visible here: `commitUploads` renames the whole request
  // into place, so a later part's failure can still discard this one.
  async function stageUploaded(
    user: UserContext,
    projectId: string,
    dirRelative: string,
    filename: string,
    stream: Readable,
    maxBytes: number,
  ): Promise<StagedUpload> {
    const problem = validateEntryName(filename);
    if (problem !== null) throw invalidName(problem);
    const projectDir = requireProject(user, projectId);
    const directory = resolveInside(projectDir, dirRelative);
    refuseHiddenSegments([...directory.parts, filename]);
    const directoryInfo = await statOrNull(directory.path);
    if (directoryInfo === null || !directoryInfo.isDirectory()) {
      throw notFound("this folder does not exist");
    }
    const relative = joinRelative(dirRelative, filename);
    const target = resolveInside(projectDir, relative).path;
    const existing = await lstatOrNull(target);
    if (existing?.isDirectory()) {
      throw conflict("an entry with this name already exists");
    }

    const suffix = randomBytes(6).toString("hex");
    const temp = join(directory.path, temporaryName(filename, suffix));

    const handle = await open(temp, "w", FILE_MODE);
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
          const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
          offset += bytesWritten;
        }
      }
    } catch (error) {
      await handle.close().catch(() => {});
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
    if (tooLarge) {
      // Release the bytes before the file goes, but a failure in releasing or
      // closing must not keep the temporary file.
      await handle.truncate(0).catch(() => {});
      await handle.close().catch(() => {});
      await rm(temp, { force: true });
      throw new DeskError(413, errorCodes.tooLarge, "this file is larger than the upload limit");
    }
    try {
      await handle.close();
      await chmod(temp, FILE_MODE);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
    return { relative, filename, target, temp, size: written };
  }

  async function discardUploads(staged: readonly StagedUpload[]): Promise<void> {
    await Promise.all(staged.map((upload) => rm(upload.temp, { force: true }).catch(() => {})));
  }

  // All or none: the temporary files are already written, so this only renames.
  // An entry that already exists is moved aside first and put back when a
  // later rename fails. Two parts may name the same file; renaming in request
  // order keeps exactly one file, the last part's content, as before.
  async function commitUploads(staged: readonly StagedUpload[]): Promise<FileEntry[]> {
    const targets: string[] = [];
    for (const upload of staged) {
      if (!targets.includes(upload.target)) targets.push(upload.target);
    }
    const backups = new Map<string, string | null>();
    try {
      for (const target of targets) {
        const existing = await lstatOrNull(target);
        if (existing?.isDirectory()) throw conflict("an entry with this name already exists");
        if (existing === null) {
          backups.set(target, null);
          continue;
        }
        const backup = join(
          dirname(target),
          temporaryName(basename(target), randomBytes(6).toString("hex")),
        );
        await renameFile(target, backup);
        backups.set(target, backup);
      }
      for (const upload of staged) {
        await renameFile(upload.temp, upload.target);
      }
    } catch (error) {
      // Nothing may land: put the original entries back, delete what this
      // request already renamed into place, and drop every temporary file.
      for (const target of [...targets].reverse()) {
        const backup = backups.get(target);
        if (backup === null) {
          await rm(target, { force: true }).catch(() => {});
        } else if (backup !== undefined) {
          await renameFile(backup, target).catch(() => {});
        }
      }
      await discardUploads(staged);
      const code = errorCode(error);
      if (code === "ENOENT") throw notFound("this file does not exist");
      if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR") {
        throw conflict("an entry with this name already exists");
      }
      throw error;
    }
    for (const backup of backups.values()) {
      if (backup !== null) await rm(backup, { force: true }).catch(() => {});
    }
    return await Promise.all(
      staged.map((upload) => entryAt(upload.relative, upload.filename, upload.target)),
    );
  }

  return {
    async list(user, projectId, dirRelative) {
      const projectDir = requireProject(user, projectId);
      const resolved = resolveInside(projectDir, dirRelative);
      let dirents: Dirent[];
      try {
        dirents = await readdir(resolved.path, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === "ENOENT") throw notFound("this folder does not exist");
        if (errorCode(error) === "ENOTDIR") throw invalid("this path is not a folder");
        if (errorCode(error) === "EACCES")
          throw new DeskError(403, errorCodes.forbidden, "this folder is not accessible");
        throw error;
      }

      const entries = await Promise.all(
        dirents
          .filter((dirent) => !isHiddenEntry(dirent.name))
          .map(async (dirent): Promise<FileEntry> => {
            const absolute = join(resolved.path, dirent.name);
            const relative = joinRelative(dirRelative, dirent.name);
            const info = await lstatOrNull(absolute);
            const kind: FileEntry["kind"] = dirent.isDirectory() ? "dir" : "file";
            return {
              name: dirent.name,
              path: relative,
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
    },

    async mkdir(user, projectId, dirRelative, name) {
      const problem = validateEntryName(name);
      if (problem !== null) throw invalidName(problem);
      const projectDir = requireProject(user, projectId);
      const parent = resolveInside(projectDir, dirRelative);
      refuseHiddenSegments([...parent.parts, name]);
      const parentInfo = await statOrNull(parent.path);
      if (parentInfo === null || !parentInfo.isDirectory()) {
        throw notFound("this folder does not exist");
      }
      const relative = joinRelative(dirRelative, name);
      const target = resolveInside(projectDir, relative).path;
      try {
        await mkdir(target, { mode: DIRECTORY_MODE });
      } catch (error) {
        if (errorCode(error) === "EEXIST") throw conflict("an entry with this name already exists");
        if (errorCode(error) === "ENOENT") throw notFound("this folder does not exist");
        throw error;
      }
      await chmod(target, DIRECTORY_MODE);
      return entryAt(relative, name, target);
    },

    async rename(user, projectId, relative, newName) {
      if (relative === "") throw invalid("the project root cannot be renamed");
      const problem = validateEntryName(newName);
      if (problem !== null) throw invalidName(problem);
      const projectDir = requireProject(user, projectId);
      // The entry itself is resolved without following it, so a symlink is
      // what moves; its target keeps its place.
      const source = resolveEntryInside(projectDir, relative);
      refuseHiddenSegments(source.parts);
      const sourceInfo = await lstatOrNull(source.path);
      if (sourceInfo === null) throw notFound("this entry does not exist");
      const targetRelative = joinRelative(parentOf(relative), newName);
      const targetResolved = resolveEntryInside(projectDir, targetRelative);
      refuseHiddenSegments(targetResolved.parts);
      const target = targetResolved.path;
      if (target !== source.path) {
        const existing = await lstatOrNull(target);
        if (existing !== null) throw conflict("an entry with this name already exists");
        try {
          await rename(source.path, target);
        } catch (error) {
          if (errorCode(error) === "ENOENT") throw notFound("this entry does not exist");
          if (errorCode(error) === "EEXIST" || errorCode(error) === "ENOTEMPTY") {
            throw conflict("an entry with this name already exists");
          }
          throw error;
        }
      }
      return entryAt(targetRelative, newName, target);
    },

    async remove(user, projectId, relative) {
      if (relative === "") throw invalid("the project root cannot be removed");
      const projectDir = requireProject(user, projectId);
      // Like rename: the link is what disappears, never its target.
      const resolved = resolveEntryInside(projectDir, relative);
      const info = await lstatOrNull(resolved.path);
      if (info === null) throw notFound("this entry does not exist");
      await rm(resolved.path, { recursive: true, force: false });
    },

    async open(user, projectId, relative) {
      if (relative === "") throw invalid("the project root is not a file");
      const projectDir = requireProject(user, projectId);
      const resolved = resolveInside(projectDir, relative);
      if (hasHiddenEntry(resolved.parts) || hasHiddenRealPath(projectDir, resolved.path)) {
        throw notFound("this file does not exist");
      }
      const info = await statOrNull(resolved.path);
      if (info === null) throw notFound("this file does not exist");
      if (!info.isFile()) throw invalid("this path is not a file");
      return { stream: createReadStream(resolved.path), size: info.size, mtime: info.mtime };
    },

    stageUploaded,
    commitUploads,
    discardUploads,
  };
}
