import { constants as C, closeSync, openSync, readlinkSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { relative, sep } from "node:path";
import { DeskError } from "../common/errors.js";
import { fdPath } from "../common/fds.js";
import type { ProjectHandle } from "../projects/service.js";
import { isHiddenEntry, isInside } from "./paths.js";

// The use half of the file rules. The structural checks (`checkPath`) have
// already vetted the segments; this module opens them below the project's
// pinned directory and judges the descriptor, not the name: what the open
// produced must sit inside the project and name no hidden entry. A link that
// stays inside the project is followed (the specification allows it); a link
// that leaves it is closed and refused. Because the descriptor is what is
// used, a name swapped while the request runs cannot redirect the work.
//
// Every component — the last one included — is opened as a file is opened
// (`O_RDONLY | O_NONBLOCK`, no `O_DIRECTORY`), and the caller decides the
// kind afterwards with `fstat`. An open cannot tell an outside directory
// from an outside file before the judgment, and the judgment must be what
// answers for both (403), so no route reveals the kind of an outside path.

// The open below the project failed because the name stopped naming a usable
// entry: gone (`ENOENT`), a component that is not a directory or a link loop
// (`ENOTDIR`/`ELOOP`), one `desk` cannot open (`EACCES`), an entry the open
// in file mode cannot serve (`ENXIO`, a socket), or a name too long for the
// filesystem (`ENAMETOOLONG`). None of these is a server fault; the caller
// maps them to the answer its route gives today.
const REFUSED_OPEN_CODES = new Set([
  "ENOENT",
  "ENOTDIR",
  "ELOOP",
  "EACCES",
  "ENXIO",
  "ENAMETOOLONG",
]);

export function refusedOpen(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && REFUSED_OPEN_CODES.has(code);
}

export function forbidden(): DeskError {
  return new DeskError(403, "forbidden", "the path leaves the project");
}

// Judged containment for what an open below the project produced: inside the
// project's real path, and free of hidden entries in the remainder unless the
// caller allows them (a listing or a removal by alias). Exported for the
// upload commit, which re-judges a parent descriptor it held from the stage.
export function judgeDescriptor(
  project: ProjectHandle,
  fd: number,
  options: { hiddenAllowed?: boolean; onHidden?: () => DeskError } = {},
): void {
  const real = readlinkSync(fdPath(fd));
  if (!isInside(project.realPath, real)) throw forbidden();
  if (options.hiddenAllowed !== true) {
    const remainder = relative(project.realPath, real);
    if (remainder !== "" && remainder.split(sep).some(isHiddenEntry)) {
      throw options.onHidden?.() ?? forbidden();
    }
  }
}

// Opens `parts` below the project as a chain, following links, and judges the
// descriptor the chain produced. Every component is opened in file mode, so
// the judgment — not the open — decides what an outside path is worth; the
// caller then decides the kind with `fstat`. Every intermediate descriptor is
// closed; a failed judgment closes the produced one too.
export async function openBelow(
  project: ProjectHandle,
  parts: readonly string[],
  options: { hiddenAllowed?: boolean; onHidden?: () => DeskError } = {},
): Promise<FileHandle> {
  let current = project.fd;
  const opened: FileHandle[] = [];
  try {
    if (parts.length === 0) {
      // The project root itself: a fresh descriptor for the pinned directory,
      // which is a directory by construction.
      const handle = await open(fdPath(project.fd), C.O_RDONLY | C.O_DIRECTORY);
      opened.push(handle);
      current = handle.fd;
    }
    for (const part of parts) {
      const handle = await open(fdPath(current, part), C.O_RDONLY | C.O_NONBLOCK);
      opened.push(handle);
      current = handle.fd;
    }
    judgeDescriptor(project, current, options);
    const last = opened.pop();
    if (last === undefined) throw new Error("an empty path was opened below a project");
    for (const handle of opened) await handle.close().catch(() => {});
    return last;
  } catch (error) {
    for (const handle of opened) await handle.close().catch(() => {});
    throw error;
  }
}

// The file twin of `openBelow`, synchronous and ending in a raw descriptor:
// the descriptor travels to `createReadStream`, which owns it and closes it,
// so it must not sit in a `FileHandle` whose garbage collection would close
// it a second time. Every component is opened with `O_RDONLY | O_NONBLOCK`,
// so a FIFO or a socket that replaced a component cannot block the request
// (a socket answers `ENXIO` here); the caller checks the kind on the
// descriptor after the judgment.
export function openFileBelow(
  project: ProjectHandle,
  parts: readonly string[],
  onHidden: () => DeskError,
): number {
  let current = project.fd;
  const opened: number[] = [];
  try {
    for (const part of parts) {
      const fd = openSync(fdPath(current, part), C.O_RDONLY | C.O_NONBLOCK);
      opened.push(fd);
      current = fd;
    }
    judgeDescriptor(project, current, { onHidden });
    const last = opened.pop();
    if (last === undefined) throw new Error("an empty path was opened below a project");
    for (const fd of opened) closeSync(fd);
    return last;
  } catch (error) {
    for (const fd of opened) {
      try {
        closeSync(fd);
      } catch {}
    }
    throw error;
  }
}
