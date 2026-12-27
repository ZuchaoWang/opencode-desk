import { describe, expect, it } from "vitest";
import { checkPath, isHiddenEntry, validateEntryName } from "../../src/files/paths.js";

// The structural rules every project-relative path follows. They run before
// anything is opened, so a malformed path answers 400 `invalid_request` and
// Git metadata answers 403 `forbidden` exactly as before; the descriptor
// machinery then judges what the open produced (link containment and hidden
// entries are covered by the file service and route tests).
describe("checkPath", () => {
  it("splits a plain relative path into its segments", () => {
    expect(checkPath("")).toEqual([]);
    expect(checkPath("a/b.txt")).toEqual(["a", "b.txt"]);
    expect(checkPath("notes 2026/统计.docx")).toEqual(["notes 2026", "统计.docx"]);
  });

  it.each([
    ["..", 400, "invalid_request"],
    ["a/../b", 400, "invalid_request"],
    ["/etc/passwd", 400, "invalid_request"],
    ["a\\b", 400, "invalid_request"],
    ["a/./b", 400, "invalid_request"],
    ["a\0b", 400, "invalid_request"],
    ["a//b", 400, "invalid_request"],
    ["a/", 400, "invalid_request"],
    ["a\nb", 400, "invalid_request"],
    [".git/config", 403, "forbidden"],
    ["a/.git/x", 403, "forbidden"],
  ])("refuses %j with %i", (relative, status, code) => {
    expectDeskError(() => checkPath(relative), status, code);
  });
});

function expectDeskError(run: () => unknown, status: number, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Object);
    expect((error as { status?: number }).status).toBe(status);
    expect((error as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error("expected checkPath to throw");
}

describe("isHiddenEntry", () => {
  it.each([
    [".git", true],
    [".opencode", false],
    ["opencode.json", false],
    ["opencode.jsonc", false],
    ["opencode.json5", false],
    [".gitignore", false],
    ["README.md", false],
  ])("isHiddenEntry(%j) is %s", (name, hidden) => {
    expect(isHiddenEntry(name)).toBe(hidden);
  });
});

describe("validateEntryName", () => {
  it.each([
    ["", "empty"],
    ["a/b", "separator"],
    ["a\\b", "separator"],
    [".", "reserved"],
    ["..", "reserved"],
    [".git", "reserved"],
    ["x\0y", "control_char"],
    ["x\ny", "control_char"],
    ["a".repeat(256), "too_long"],
    ["é".repeat(128), "too_long"],
    ["a".repeat(255), null],
    ["é".repeat(127), null],
    ["notes 2026.txt", null],
    ["统计.docx", null],
    ["opencode.json", null],
  ])("returns the problem for %j", (name, problem) => {
    expect(validateEntryName(name)).toBe(problem);
  });
});
