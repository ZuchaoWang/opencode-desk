// The listing order for the file tree: directories first, then names in
// case-insensitive natural order, so `report2` comes before `report10`.

import type { FileEntry } from "@desk/contract";

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function compareEntries(a: FileEntry, b: FileEntry): number {
  if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
  return collator.compare(a.name, b.name);
}

export function sortEntries(entries: readonly FileEntry[]): FileEntry[] {
  return [...entries].sort(compareEntries);
}
