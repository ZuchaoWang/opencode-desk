import { existsSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { errorCodes } from "@desk/contract";
import { DeskError } from "../common/errors.js";

// Project entries Desk keeps out of the files view. `.git` is refused outright
// everywhere. `.opencode` and the project-level configuration files are the
// user's own OpenCode configuration: listings hide them, their content is never
// served (`raw` and `preview` answer 404 as if they did not exist), and
// `mkdir`, `upload`, and `rename` refuse them with 403. `remove` stays allowed
// so a file the agent created can be deleted.
export const HIDDEN_ENTRIES = [".git", ".opencode", "opencode.json", "opencode.jsonc"] as const;

export const MAX_ENTRY_NAME_BYTES = 255;

export function isHiddenEntry(name: string): boolean {
  return HIDDEN_ENTRIES.some((entry) => entry === name);
}

// True when any path segment is a hidden entry. Callers pass segments that
// already passed `resolveInside`, which refuses `.git` on its own.
export function hasHiddenEntry(parts: readonly string[]): boolean {
  return parts.some((part) => isHiddenEntry(part));
}

// A project-internal symlink can point at a hidden entry while the requested
// segments look ordinary. `resolveInside` has already confined the path; this
// canonical check makes "never served" hold for aliases too. A missing target
// is not reported here: the caller's `stat` answers 404 for it.
export function hasHiddenRealPath(projectDir: string, absolute: string): boolean {
  let base: string;
  let target: string;
  try {
    base = realpathSync(projectDir);
    target = realpathSync(absolute);
  } catch {
    return false;
  }
  if (target === base || !isInside(base, target)) return false;
  const relative = target.slice(base.endsWith(sep) ? base.length : base.length + 1);
  return relative.split(sep).some((part) => isHiddenEntry(part));
}

function invalid(message: string): DeskError {
  return new DeskError(400, errorCodes.invalidRequest, message);
}

function forbidden(message: string): DeskError {
  return new DeskError(403, errorCodes.forbidden, message);
}

// The structural rules every project-relative path follows: relative to the
// project, no backslashes or control characters, and each segment a plain
// name. Shared by `resolveInside` and `resolveEntryInside` so both refuse
// the same paths, and the segment rules are written once.
function checkPath(relative: string): string[] {
  if (relative === "") return [];
  if (relative.startsWith("/")) throw invalid("the path must be relative to the project");
  if (relative.includes("\\")) throw invalid("the path may not contain backslashes");
  if (hasControlCharacters(relative)) throw invalid("the path may not contain control characters");
  const parts: string[] = [];
  for (const segment of relative.split("/")) {
    if (segment === "") throw invalid("the path may not contain empty segments");
    if (segment === "." || segment === "..") throw invalid("the path may not contain . or ..");
    if (segment === ".git") throw forbidden("Git metadata is not available");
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

function isInside(base: string, candidate: string): boolean {
  return candidate === base || candidate.startsWith(base.endsWith(sep) ? base : base + sep);
}

// Resolves a project-relative path to an absolute path that stays inside the
// project. Structural problems are 400 `invalid_request`; Git metadata and
// symlink escapes are 403 `forbidden`. The deepest existing ancestor is
// canonicalized, so a symlinked directory cannot carry the path outside.
export function resolveInside(
  projectDir: string,
  relative: string,
): { path: string; parts: string[] } {
  let base: string;
  try {
    base = realpathSync(projectDir);
  } catch {
    throw new DeskError(404, errorCodes.notFound, "this project does not exist");
  }
  if (relative === "") return { path: base, parts: [] };
  const parts = checkPath(relative);

  // Walk down until the first component that does not exist, then canonicalize
  // that ancestor. Everything below it is a name that cannot be a symlink yet.
  let existing = base;
  let index = 0;
  while (index < parts.length) {
    const next = join(existing, parts[index] as string);
    if (!existsSync(next)) break;
    existing = next;
    index += 1;
  }
  const realExisting = realpathSync(existing);
  if (!isInside(base, realExisting)) throw forbidden("the path leaves the project");
  const path = index < parts.length ? join(realExisting, ...parts.slice(index)) : realExisting;
  return { path, parts };
}

// Resolves a project-relative path whose final segment names an entry that
// rename and remove act on: the parent directory is canonicalized exactly
// like `resolveInside`, and the entry's own name is joined without following
// it. A symlink is therefore the entry that moves or disappears — never its
// target — while the structural rules and the parent's containment rules are
// the same as every other path's.
export function resolveEntryInside(
  projectDir: string,
  relative: string,
): { path: string; parts: string[] } {
  if (relative === "") return resolveInside(projectDir, "");
  const parts = checkPath(relative);
  const name = parts.at(-1) as string;
  const parentRelative = parts.slice(0, -1).join("/");
  const parent = resolveInside(projectDir, parentRelative);
  return { path: join(parent.path, name), parts };
}

// Validates one new entry name. Returns a stable problem code, or null when the
// name is a single, safe path segment within the byte limit.
export function validateEntryName(name: string): string | null {
  if (name.length === 0) return "empty";
  if (Buffer.byteLength(name, "utf8") > MAX_ENTRY_NAME_BYTES) return "too_long";
  if (name === "." || name === ".." || name === ".git") return "reserved";
  if (name.includes("/") || name.includes("\\")) return "separator";
  if (hasControlCharacters(name)) return "control_char";
  return null;
}
