import { sep } from "node:path";
import { errorCodes } from "@desk/contract";
import { DeskError } from "../common/errors.js";

export const MAX_ENTRY_NAME_BYTES = 255;

// Apply the same rule to directory listings, requested names and resolved links.
export function isHiddenEntry(name: string): boolean {
  return name === ".git";
}

function invalid(message: string): DeskError {
  return new DeskError(400, errorCodes.invalidRequest, message);
}

function forbidden(message: string): DeskError {
  return new DeskError(403, errorCodes.forbidden, message);
}

// The structural rules every project-relative path follows: relative to the
// project, no backslashes or control characters, and each segment a plain
// name. Every file operation runs these checks before anything is opened, so
// a malformed path answers 400 `invalid_request` and Git metadata answers
// 403 `forbidden` exactly as before. The segments are what the descriptor
// machinery opens below the project's pinned directory.
export function checkPath(relative: string): string[] {
  if (relative === "") return [];
  if (relative.startsWith("/")) throw invalid("the path must be relative to the project");
  if (relative.includes("\\")) throw invalid("the path may not contain backslashes");
  if (hasControlCharacters(relative)) throw invalid("the path may not contain control characters");
  const parts: string[] = [];
  for (const segment of relative.split("/")) {
    if (segment === "") throw invalid("the path may not contain empty segments");
    if (segment === "." || segment === "..") throw invalid("the path may not contain . or ..");
    if (isHiddenEntry(segment)) throw forbidden("Git metadata is not available");
    parts.push(segment);
  }
  return parts;
}

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

// True when `candidate` is `base` or a path below it. Shared by the
// descriptor judgment, which compares real paths.
export function isInside(base: string, candidate: string): boolean {
  return candidate === base || candidate.startsWith(base.endsWith(sep) ? base : base + sep);
}

// Validates one new entry name. Returns a stable problem code, or null when the
// name is a single, safe path segment within the byte limit.
export function validateEntryName(name: string): string | null {
  if (name.length === 0) return "empty";
  if (Buffer.byteLength(name, "utf8") > MAX_ENTRY_NAME_BYTES) return "too_long";
  if (name === "." || name === ".." || isHiddenEntry(name)) return "reserved";
  if (name.includes("/") || name.includes("\\")) return "separator";
  if (hasControlCharacters(name)) return "control_char";
  return null;
}
