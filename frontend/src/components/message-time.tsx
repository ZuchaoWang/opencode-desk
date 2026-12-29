import { useTranslation } from "../hooks/use-language";
import { formatDateTime } from "../utils/date-time";

// When a message was sent or its reply started, in the browser's time zone.
// A user bubble and a pending bubble carry it above the bubble; a reply
// carries it beside the OpenCode label. A message with no time (0, a reply the
// stream created before its snapshot) shows none.
export function MessageTime({ at, className }: { at: number; className?: string | undefined }) {
  const { language } = useTranslation();
  if (at === 0) return null;
  const date = new Date(at);
  // A value outside the date range would crash the formatter; show no time.
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time className={className} dateTime={date.toISOString()}>
      {formatDateTime(at, language)}
    </time>
  );
}
