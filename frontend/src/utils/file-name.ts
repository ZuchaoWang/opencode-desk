// Local validation for a new entry name (rename and mkdir), mirroring the
// backend's checks (`backend/src/files/paths.ts`) so an obviously invalid
// name never makes the round trip. The server stays authoritative.

import { FILE_NAME_MAX_LENGTH } from "@desk/contract";

export type EntryNameProblem = "empty" | "too_long" | "reserved" | "separator" | "control";

export function validateEntryName(rawName: string): EntryNameProblem | null {
  const name = rawName.trim();
  if (name === "") return "empty";
  if (name.length > FILE_NAME_MAX_LENGTH) return "too_long";
  if (name === "." || name === ".." || name === ".git") return "reserved";
  if (name.includes("/") || name.includes("\\")) return "separator";
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return "control";
  }
  return null;
}
