import { describe, expect, it } from "vitest";
import { validateEntryName } from "../../src/utils/file-name";

describe("validateEntryName", () => {
  it("accepts ordinary names", () => {
    expect(validateEntryName("notes.md")).toBeNull();
    expect(validateEntryName("References")).toBeNull();
    expect(validateEntryName("报告 2026.docx")).toBeNull();
  });

  it("rejects an empty and a blank name", () => {
    expect(validateEntryName("")).toBe("empty");
    expect(validateEntryName("   ")).toBe("empty");
  });

  it("rejects a name containing a path separator", () => {
    expect(validateEntryName("a/b")).toBe("separator");
    expect(validateEntryName("a\\b")).toBe("separator");
  });

  it("rejects reserved names", () => {
    expect(validateEntryName(".")).toBe("reserved");
    expect(validateEntryName("..")).toBe("reserved");
    expect(validateEntryName(".git")).toBe("reserved");
  });

  it("rejects control characters", () => {
    expect(validateEntryName("bad\u0007name")).toBe("control");
    expect(validateEntryName("bad\nname")).toBe("control");
  });

  it("rejects names beyond the contract's length limit", () => {
    expect(validateEntryName("a".repeat(255))).toBeNull();
    expect(validateEntryName("a".repeat(256))).toBe("too_long");
  });
});
