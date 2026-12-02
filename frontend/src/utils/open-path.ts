// The open preview follows the listing. When the browser deletes or renames an
// entry, the Files page decides with these functions what happens to the open
// preview path: it closes when its file or a parent directory is gone, and it
// follows a rename to the new path. Pure functions; the caller applies the
// result to the route or the New Chat state.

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
