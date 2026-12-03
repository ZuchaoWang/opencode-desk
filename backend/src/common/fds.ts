import { constants as C, closeSync, openSync, readlinkSync } from "node:fs";

// Primitive descriptor helpers shared by the services that act on a user's
// filesystem. A directory opened with `O_DIRECTORY | O_NOFOLLOW` is the
// directory itself: the kernel refuses a symbolic link at the name
// (`ENOTDIR` here, `ELOOP` on some systems), and a missing entry answers
// `ENOENT`. Every caller treats all three the same way: the name does not
// name a directory Desk can anchor itself to.

// `/proc/self/fd/<fd>` — and `<fd>/<name>` for one entry below a pinned
// directory. The kernel resolves the descriptor to the directory it pins, so
// no ancestor of `name` is looked up by name, and the last component is never
// followed by `rename`, `unlink`, `rmdir`, or `mkdir`.
export function fdPath(fd: number, name?: string): string {
  return name === undefined ? `/proc/self/fd/${fd}` : `/proc/self/fd/${fd}/${name}`;
}

// The kernel's own answer for which directory (or file) a descriptor pins:
// the real path of what was opened, whatever the name it was opened under.
export function realPathOfFd(fd: number): string {
  return readlinkSync(fdPath(fd));
}

// Opens a directory without following a link at its name; `null` when the
// name does not name a directory (a link, a missing entry, or one `desk`
// cannot open).
export function openDirectoryNoFollow(path: string): number | null {
  try {
    return openSync(path, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
  } catch {
    return null;
  }
}

export function closeDescriptor(fd: number): void {
  closeSync(fd);
}
