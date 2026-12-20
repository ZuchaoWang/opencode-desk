import type { AutomationTrigger } from "@desk/contract";
import { type Language, translate } from "../i18n";
import type { scheduleClock } from "./date-time";

// OpenCode stores durations as text. Localize simple English units, but
// keep an unfamiliar expression intact rather than guessing its meaning.
function duration(value: string, language: Language) {
  if (language === "en") return value;
  const match = /^(\d+) (second|minute|hour|day|week|month|year)s?$/.exec(value);
  if (!match) return value;
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: match[2] as string,
    unitDisplay: "long",
  }).format(Number(match[1]));
}

function cronDescription(cron: string, language: Language): string {
  const raw = translate(language, "Schedule {cron}", { cron });
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return raw;
  const [minute = "", hour = "", day = "", month, weekday = ""] = fields;
  if (month !== "*") return raw;
  if (hour === "*" && day === "*" && weekday === "*") {
    if (minute === "0") return translate(language, "Every hour");
    const step = minute.match(/^\*\/(\d{1,2})$/)?.[1];
    if (!step || Number(step) < 1 || Number(step) > 59) return raw;
    return translate(language, Number(step) === 1 ? "Every minute" : "Every {count} minutes", {
      count: Number(step),
    });
  }
  if (
    !/^\d{1,2}$/.test(minute) ||
    Number(minute) > 59 ||
    !/^\d{1,2}$/.test(hour) ||
    Number(hour) > 23
  )
    return raw;
  const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (day === "*" && weekday === "*") return translate(language, "Every day at {time}", { time });
  if (day === "*" && /^[0-7]$/.test(weekday)) {
    const date = new Date(Date.UTC(2023, 0, 1 + Number(weekday))); // 1 January was Sunday.
    const name = date.toLocaleDateString(language, { weekday: "long", timeZone: "UTC" });
    return translate(language, "Every {weekday} at {time}", { weekday: name, time });
  }
  if (weekday === "*" && /^\d{1,2}$/.test(day) && Number(day) >= 1 && Number(day) <= 31) {
    return translate(language, "Every month on day {day} at {time}", { day: Number(day), time });
  }
  return raw;
}

export function describeTrigger(
  trigger: AutomationTrigger,
  language: Language,
  clock: ReturnType<typeof scheduleClock>,
) {
  switch (trigger.type) {
    case "at": {
      const value = trigger.at.trim();
      const wallTime = /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?)?$/.test(value);
      const instant = Date.parse(wallTime ? `${value}Z` : value);
      if (!Number.isFinite(instant)) return translate(language, "Once, {at}", { at: trigger.at });
      return translate(language, "Once, on {date}", {
        date: wallTime ? clock.wallTime(instant) : clock.format(instant),
      });
    }
    case "every":
      return translate(language, "Every {every}", { every: duration(trigger.every, language) });
    case "event":
      return translate(language, "When {server} sends {event}", {
        server: trigger.server,
        event: trigger.event,
      });
    case "cron":
      return cronDescription(trigger.cron, language) + clock.suffix;
  }
}
