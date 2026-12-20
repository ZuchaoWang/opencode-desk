import { describe, expect, it } from "vitest";
import { scheduleClock } from "../../src/utils/date-time";
import { describeTrigger } from "../../src/utils/schedule";

const clock = scheduleClock("en", Intl.DateTimeFormat().resolvedOptions().timeZone);

describe("automation schedules", () => {
  it.each([
    ["5 8 * * *", "Every day at 08:05"],
    ["0 9 * * 1", "Every Monday at 09:00"],
    ["59 23 * * 7", "Every Sunday at 23:59"],
    ["0 0 * * 0", "Every Sunday at 00:00"],
    ["30 14 31 * *", "Every month on day 31 at 14:30"],
    ["0 * * * *", "Every hour"],
    ["*/5 * * * *", "Every 5 minutes"],
    ["*/1 * * * *", "Every minute"],
  ])("describes %s", (cron, expected) => {
    expect(describeTrigger({ type: "cron", cron }, "en", clock)).toBe(expected);
  });
  it.each([
    "0 9 * * 1-5",
    "* * * * *",
    "0 9 1 2 *",
    "0 9 * *",
    "10 1 * * * *",
    "60 0 * * *",
    "0 24 * * *",
    "0 9 0 * *",
    "0 9 32 * *",
    "0 9 * * 8",
    "*/0 * * * *",
    "*/60 * * * *",
    "x  7 * * *",
  ])("keeps an unsupported schedule intact: %s", (cron) => {
    expect(describeTrigger({ type: "cron", cron }, "en", clock)).toBe(`Schedule ${cron}`);
  });
  it("converts instants but keeps a schedule's wall clock time", () => {
    const shanghai = scheduleClock("en", "Asia/Shanghai");
    for (const at of ["2026-12-03T06:25:00Z", "2026-12-03T14:25"]) {
      expect(describeTrigger({ type: "at", at }, "en", shanghai)).toBe(
        `Once, on 3 Dec 2026, 14:25${shanghai.suffix}`,
      );
    }
  });
  it("describes durations, events and relative times", () => {
    expect(describeTrigger({ type: "at", at: "in 10 minutes" }, "en", clock)).toBe(
      "Once, in 10 minutes",
    );
    expect(describeTrigger({ type: "every", every: "5 minutes" }, "en", clock)).toBe(
      "Every 5 minutes",
    );
    expect(describeTrigger({ type: "every", every: "5 minutes" }, "zh", clock)).toMatch(
      /每隔 5\s*分钟 运行一次/,
    );
    expect(
      describeTrigger({ type: "event", server: "calendar", event: "start" }, "en", clock),
    ).toBe("When calendar sends start");
    expect(describeTrigger({ type: "cron", cron: "0 9 * * 1" }, "zh", clock)).toBe(
      "每个星期一 09:00 运行",
    );
  });
});
