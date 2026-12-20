import { describe, expect, it } from "vitest";
import { formatDateTime, scheduleClock } from "../../src/utils/date-time";

// The expected strings are for UTC+8; the times below are given in UTC.
process.env.TZ = "Asia/Shanghai";

describe("formatDateTime", () => {
  it("names the day, the month, the year and the time in English", () => {
    expect(formatDateTime(Date.UTC(2026, 11, 3, 6, 25), "en")).toBe("3 Dec 2026, 14:25");
    expect(formatDateTime(Date.UTC(2026, 0, 1, 0, 5), "en")).toBe("1 Jan 2026, 08:05");
  });

  it("does the same in Chinese", () => {
    expect(formatDateTime(Date.UTC(2026, 11, 3, 6, 25), "zh")).toBe("2026年12月3日 14:25");
    expect(formatDateTime(Date.UTC(2026, 0, 1, 0, 5), "zh")).toBe("2026年1月1日 08:05");
  });
});

describe("scheduleClock", () => {
  const instant = Date.UTC(2026, 11, 3, 6, 25);
  it("adds a zone only when it differs from the browser's zone", () => {
    expect(scheduleClock("en", "Asia/Shanghai").format(instant)).toBe("3 Dec 2026, 14:25");
    expect(scheduleClock("en", "America/New_York").format(instant)).toBe(
      "3 Dec 2026, 01:25 (America/New_York)",
    );
  });
  it("falls back to the local time when the zone is invalid", () => {
    expect(scheduleClock("zh", "Missing/Zone").format(instant)).toBe(formatDateTime(instant, "zh"));
  });
});
