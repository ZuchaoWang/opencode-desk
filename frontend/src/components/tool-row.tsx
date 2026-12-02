import type { MessagePart } from "@desk/contract";
import { IconCircleCheck, IconCircleX, IconLoader2 } from "@tabler/icons-react";
import { useTranslation } from "../hooks/use-language";
import { useNow } from "../hooks/use-now";
import styles from "../styles/conversation.module.css";
import { formatDuration, formatElapsed } from "../utils/duration";

type ToolPart = Extract<MessagePart, { type: "tool" }>;

// A tool call shows its name, status, and elapsed time. Arguments, output, and
// reasoning are not part of the contract and have no way to appear here.
export function ToolRow({ part }: { part: ToolPart }) {
  const { t } = useTranslation();
  const running = part.status === "running";
  const now = useNow(running);

  const finishedAt = part.completedAt ?? now;
  const duration = Math.max(0, finishedAt - part.startedAt);
  let timing = formatDuration(duration);
  if (running) timing = t("Running · {duration}", { duration: formatElapsed(duration) });
  else if (part.status === "error") {
    timing = t("Failed · {duration}", { duration: formatDuration(duration) });
  }

  return (
    <div className={styles.tool} data-status={part.status}>
      {part.status === "completed" ? (
        <IconCircleCheck size={15} className={styles.toolOk} aria-hidden="true" />
      ) : null}
      {part.status === "running" ? (
        <IconLoader2 size={15} className={styles.toolSpin} aria-hidden="true" />
      ) : null}
      {part.status === "error" ? (
        <IconCircleX size={15} className={styles.toolFail} aria-hidden="true" />
      ) : null}
      <span className={styles.toolName}>{part.name}</span>
      <span className={styles.toolTime}>{timing}</span>
    </div>
  );
}
