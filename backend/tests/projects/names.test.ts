import { PROJECT_NAME_MAX_LENGTH } from "@desk/contract";
import { describe, expect, it } from "vitest";
import { validateProjectName } from "../../src/projects/names.js";

describe("validateProjectName", () => {
  it("rejects empty names", () => {
    expect(validateProjectName("", [])).toBe("empty");
    expect(validateProjectName("   ", [])).toBe("empty");
  });

  it("rejects names longer than the contract maximum", () => {
    expect("a".repeat(PROJECT_NAME_MAX_LENGTH)).toHaveLength(80);
    expect(validateProjectName("a".repeat(PROJECT_NAME_MAX_LENGTH + 1), [])).toBe("too_long");
  });

  it("rejects path separators", () => {
    expect(validateProjectName("a/b", [])).toBe("separator");
    expect(validateProjectName("a\\b", [])).toBe("separator");
  });

  it("rejects leading dots", () => {
    expect(validateProjectName(".hidden", [])).toBe("leading_dot");
  });

  it("rejects the reserved directory shorthands", () => {
    expect(validateProjectName(".", [])).toBe("reserved");
    expect(validateProjectName("..", [])).toBe("reserved");
  });

  it("rejects control characters", () => {
    expect(validateProjectName("a\u0000b", [])).toBe("control_char");
    expect(validateProjectName("a\nb", [])).toBe("control_char");
    expect(validateProjectName("a\u007fb", [])).toBe("control_char");
  });

  it("rejects names that exist, case-insensitively", () => {
    expect(validateProjectName("Analysis", ["analysis"])).toBe("exists");
    expect(validateProjectName("ANALYSIS", ["Analysis", "other"])).toBe("exists");
  });

  it("accepts ordinary names, unicode names, and 80-character names", () => {
    expect(validateProjectName("Diabetes research 2026", [])).toBeNull();
    expect(validateProjectName("统计", [])).toBeNull();
    expect(validateProjectName("a".repeat(80), [])).toBeNull();
    expect(validateProjectName("Diabetes research 2026", ["other"])).toBeNull();
  });
});
