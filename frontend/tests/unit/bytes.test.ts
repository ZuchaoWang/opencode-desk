import { describe, expect, it } from "vitest";
import { formatBytes } from "../../src/utils/bytes";

describe("formatBytes", () => {
  it("shows bytes under a kilobyte, and nothing without a size", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(null)).toBe("");
  });

  it("shows kilobytes from a kilobyte up to a megabyte", () => {
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(12 * 1024)).toBe("12 KB");
    expect(formatBytes(478_363)).toBe("467 KB");
  });

  it("shows megabytes from a megabyte up to a gigabyte", () => {
    expect(formatBytes(1024 * 1024)).toBe("1 MB");
    expect(formatBytes(2_516_582)).toBe("2.4 MB");
    expect(formatBytes(8_654_761)).toBe("8.3 MB");
  });

  it("shows gigabytes and terabytes above that", () => {
    expect(formatBytes(25 * 1024 * 1024 * 1024)).toBe("25 GB");
    expect(formatBytes(1.5 * 1024 ** 4)).toBe("1.5 TB");
    expect(formatBytes(3 * 1024 ** 4)).toBe("3 TB");
  });
});
