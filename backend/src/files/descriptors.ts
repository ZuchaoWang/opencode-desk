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

// The open below the project failed because the name stopped naming a usable
// entry: gone (`ENOENT`), a component that is not a directory or a link loop
// (`ENOTDIR`/`ELOOP`), or one `desk` cannot open (`EACCES`). None of these is
// a server fault; the caller maps them to the answer its route gives today.
const REFUSED_OPEN_CODES = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EACCES"]);

export function refusedOpen(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && REFUSED_OPEN_CODES.has(code);
}

export function forbidden(): DeskError {
  return new DeskError(403, "forbidden", "the path leaves the project");
}

// Judged containment for what an open below the project produced: inside the
// project's real path, and free of hidden entries in the remainder unless the
// caller allows them (a listing or a removal by alias).
function judge(
  project: ProjectHandle,
  fd: number,
  options: { hiddenAllowed?: boolean; onHidden?: () => DeskError },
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

// Opens `parts` below the project as a chain of directories, following links,
// and judges the descriptor that was produced. Every intermediate descriptor
// is closed; a failed judgment closes the produced one too.
export async function openBelow(
  project: ProjectHandle,
  parts: readonly string[],
  options: { hiddenAllowed?: boolean; onHidden?: () => DeskError } = {},
): Promise<FileHandle> {
  let current = project.fd;
  const opened: FileHandle[] = [];
  try {
    if (parts.length === 0) {
      // The project root itself: a fresh descriptor for the pinned directory.
      const handle = await open(fdPath(project.fd), C.O_RDONLY | C.O_DIRECTORY);
      opened.push(handle);
      current = handle.fd;
    }
    for (const part of parts) {
      const handle = await open(fdPath(current, part), C.O_RDONLY | C.O_DIRECTORY);
      opened.push(handle);
      current = handle.fd;
    }
    judge(project, current, options);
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
// it a second time. The final component is opened with `O_NONBLOCK`, so a
// FIFO that replaced the file cannot block the request; the caller checks the
// kind on the descriptor.
export function openFileBelow(
  project: ProjectHandle,
  parts: readonly string[],
  onHidden: () => DeskError,
): number {
  let current = project.fd;
  const opened: number[] = [];
  try {
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      const flags = last ? C.O_RDONLY | C.O_NONBLOCK : C.O_RDONLY | C.O_DIRECTORY;
      const fd = openSync(fdPath(current, part), flags);
      opened.push(fd);
      current = fd;
    }
    judge(project, current, { onHidden });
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
