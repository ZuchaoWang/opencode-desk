import type { FileEntry } from "@desk/contract";
import { describe, expect, it } from "vitest";
import { compareEntries, sortEntries } from "../../src/utils/file-sort";

function entry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: "file.txt",
    path: "file.txt",
    kind: "file",
    size: 12,
    modifiedAt: null,
    ...overrides,
  };
}

describe("compareEntries", () => {
  it("puts directories before files", () => {
    expect(compareEntries(entry({ kind: "file" }), entry({ kind: "dir" }))).toBe(1);
    expect(compareEntries(entry({ kind: "dir" }), entry({ kind: "file" }))).toBe(-1);
    expect(compareEntries(entry({ kind: "dir" }), entry({ kind: "dir" }))).toBe(0);
  });

  it("sorts names case-insensitively", () => {
    expect(compareEntries(entry({ name: "beta.txt" }), entry({ name: "Alpha.md" }))).toBe(1);
    expect(compareEntries(entry({ name: "Alpha.md" }), entry({ name: "beta.txt" }))).toBe(-1);
    expect(compareEntries(entry({ name: "notes.md" }), entry({ name: "NOTES2.md" }))).toBeLessThan(
      0,
    );
  });

  it("sorts numbers inside names naturally", () => {
    expect(compareEntries(entry({ name: "report10.csv" }), entry({ name: "report2.csv" }))).toBe(1);
  });

  it("treats names that differ only by case as equal", () => {
    expect(compareEntries(entry({ name: "Notes.md" }), entry({ name: "notes.md" }))).toBe(0);
    expect(compareEntries(entry({ name: "notes.md" }), entry({ name: "Notes.md" }))).toBe(0);
  });
});

describe("sortEntries", () => {
  it("orders directories first, then case-insensitive names", () => {
    const sorted = sortEntries([
      entry({ name: "zebra.txt", path: "zebra.txt" }),
      entry({ name: "References", path: "References", kind: "dir" }),
      entry({ name: "alpha.md", path: "alpha.md" }),
      entry({ name: "output", path: "output", kind: "dir" }),
    ]);
    expect(sorted.map((file) => file.name)).toEqual([
      "output",
      "References",
      "alpha.md",
      "zebra.txt",
    ]);
  });

  it("does not modify the given array", () => {
    const files = [entry({ name: "b.txt" }), entry({ name: "a.txt" })];
    sortEntries(files);
    expect(files.map((file) => file.name)).toEqual(["b.txt", "a.txt"]);
  });
});
