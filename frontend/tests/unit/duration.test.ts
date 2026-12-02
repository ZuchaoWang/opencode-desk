import { describe, expect, it } from "vitest";
import { formatDuration, formatElapsed } from "../../src/utils/duration";

describe("formatDuration", () => {
  it("shows one decimal place of seconds under a minute", () => {
    expect(formatDuration(1234)).toBe("1.2s");
    expect(formatDuration(3200)).toBe("3.2s");
    expect(formatDuration(100)).toBe("0.1s");
  });

  it("shows minutes and zero-padded seconds from a minute up", () => {
    expect(formatDuration(65_000)).toBe("1m 05s");
    expect(formatDuration(60_000)).toBe("1m 00s");
    expect(formatDuration(84_400)).toBe("1m 24s");
  });

  it("shows hours and zero-padded minutes from an hour up", () => {
    expect(formatDuration(3_600_000)).toBe("1h 00m");
    expect(formatDuration(3_930_000)).toBe("1h 05m");
  });

  it("never shows a negative or broken value", () => {
    expect(formatDuration(-10)).toBe("0.0s");
    expect(formatDuration(Number.NaN)).toBe("0.0s");
  });
});

describe("formatElapsed", () => {
  it("shows whole seconds while a tool or turn is running", () => {
    expect(formatElapsed(8_000)).toBe("8s");
    expect(formatElapsed(12_900)).toBe("12s");
    expect(formatElapsed(0)).toBe("0s");
  });

  it("shows minutes and zero-padded seconds past a minute", () => {
    expect(formatElapsed(84_000)).toBe("1m 24s");
  });

  it("shows hours past an hour", () => {
    expect(formatElapsed(3_660_000)).toBe("1h 01m");
  });

  it("never shows a negative value", () => {
    expect(formatElapsed(-5)).toBe("0s");
  });
});
