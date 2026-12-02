import { PROJECT_NAME_MAX_LENGTH } from "@desk/contract";

// Validates a new project name, which becomes a directory directly under the
// user's workspace. Returns a stable error code, or null when the name is fine.
// `existing` holds the current directory names; the comparison ignores case.
export type ProjectNameProblem =
  | "empty"
  | "too_long"
  | "separator"
  | "leading_dot"
  | "control_char"
  | "reserved"
  | "exists";

// "." and ".." never name a real directory and are refused outright. Names
// starting with a dot are hidden entries, also refused. Everything else that
// is a single path component within the length limit is allowed, including
// spaces and non-ASCII names.
export function validateProjectName(
  name: string,
  existing: readonly string[],
): ProjectNameProblem | null {
  if (name.trim().length === 0) return "empty";
  if (name === "." || name === "..") return "reserved";
  if (name.length > PROJECT_NAME_MAX_LENGTH) return "too_long";
  if (name.includes("/") || name.includes("\\")) return "separator";
  if (name.startsWith(".")) return "leading_dot";
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return "control_char";
  }
  const lowered = name.toLowerCase();
  if (existing.some((candidate) => candidate.toLowerCase() === lowered)) return "exists";
  return null;
}
