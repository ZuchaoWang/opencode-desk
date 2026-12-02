import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DeskError } from "../../src/common/errors.js";
import {
  HIDDEN_ENTRIES,
  isHiddenEntry,
  resolveInside,
  validateEntryName,
} from "../../src/files/paths.js";

let projectDir: string;
let outsideDir: string;

beforeAll(async () => {
  projectDir = await mkdtemp(join(tmpdir(), "desk-paths-project-"));
  outsideDir = await mkdtemp(join(tmpdir(), "desk-paths-outside-"));
  await mkdir(join(projectDir, "a"));
  await writeFile(join(projectDir, "a", "b.txt"), "ok");
  await mkdir(join(outsideDir, "x"));
  // A symlink inside the project that leaves it.
  await symlink(outsideDir, join(projectDir, "link"));
  // A symlink inside the project that stays inside it.
  await symlink(join(projectDir, "a"), join(projectDir, "inside"));
});

afterAll(async () => {
  await rm(projectDir, { recursive: true, force: true });
  await rm(outsideDir, { recursive: true, force: true });
});

function expectDeskError(run: () => unknown, status: number, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DeskError);
    expect((error as DeskError).status).toBe(status);
    expect((error as DeskError).code).toBe(code);
    return;
  }
  throw new Error("expected resolveInside to throw");
}

describe("resolveInside", () => {
  it("resolves the project root for the empty path", () => {
    expect(resolveInside(projectDir, "")).toEqual({
      path: realpathSync(projectDir),
      parts: [],
    });
  });

  it("resolves a nested path inside the project", () => {
    expect(resolveInside(projectDir, "a/b.txt")).toEqual({
      path: join(realpathSync(projectDir), "a", "b.txt"),
      parts: ["a", "b.txt"],
    });
  });

  it("follows a symlink that stays inside the project", () => {
    expect(resolveInside(projectDir, "inside/b.txt")).toEqual({
      path: join(realpathSync(projectDir), "a", "b.txt"),
      parts: ["inside", "b.txt"],
    });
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
    ["link/x", 403, "forbidden"],
  ])("refuses %j with %i", (relative, status, code) => {
    expectDeskError(() => resolveInside(projectDir, relative), status, code);
  });
});

describe("HIDDEN_ENTRIES", () => {
  it("lists the entries that never appear in file responses", () => {
    expect([...HIDDEN_ENTRIES].sort()).toEqual(
      [".git", ".opencode", "opencode.json", "opencode.jsonc"].sort(),
    );
  });

  it.each([
    [".git", true],
    [".opencode", true],
    ["opencode.json", true],
    ["opencode.jsonc", true],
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
