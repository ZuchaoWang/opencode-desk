// The open preview follows the listing. When the browser deletes or renames an
// entry, the Files page decides with these functions what happens to the open
// preview path: it closes when its file or a parent directory is gone, and it
// follows a rename to the new path. When an upload by this browser answers
// with the entries it wrote, the page decides whether one of them is the open
// path, so the preview refetches. Pure functions; the caller applies the
// result to the route or the New Chat state.

import type { FileEntry } from "@desk/contract";

export function openPathAfterRemove(openPath: string | null, removedPath: string): string | null {
  if (openPath === null) return null;
  if (openPath === removedPath) return null;
  // Only a real parent directory closes the preview: removing `data` must not
  // touch a preview of `data2/x`.
  if (openPath.startsWith(`${removedPath}/`)) return null;
  return openPath;
}

export function openPathAfterRename(
  openPath: string | null,
  oldPath: string,
  newName: string,
): string | null {
  if (openPath === null) return null;
  const slash = oldPath.lastIndexOf("/");
  const parent = slash === -1 ? "" : oldPath.slice(0, slash + 1);
  const newPath = `${parent}${newName}`;
  if (openPath === oldPath) return newPath;
  if (openPath.startsWith(`${oldPath}/`)) return newPath + openPath.slice(oldPath.length);
  return openPath;
}

// Whether an upload wrote the path that is open at the moment it finishes:
// the upload's answer names the entries it wrote, and a written entry whose
// path equals the open path means the preview's bytes are stale. No size or
// time comparison — a replacement can keep both.
export function uploadTouchesOpenPath(
  entries: readonly FileEntry[],
  openPath: string | null,
): boolean {
  if (openPath === null) return false;
  return entries.some((entry) => entry.path === openPath);
}
