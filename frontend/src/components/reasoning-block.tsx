import type { MessagePart } from "@desk/contract";
import { IconCircleCheck } from "@tabler/icons-react";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/conversation.module.css";
import { formatDuration } from "../utils/duration";

type ReasoningPart = Extract<MessagePart, { type: "reasoning" }>;

// One block of the model's reasoning, where it ran among the parts: a row in
// the tool row's shape that says the model thought and for how long. Its text
// is not shown. A block that is still running draws nothing: the thinking line
// stands for it.
export function ReasoningBlock({ part, streaming }: { part: ReasoningPart; streaming: boolean }) {
  const { t } = useTranslation();
  if (streaming && part.completedAt === null) return null;
  if (part.text.trim() === "") return null;

  const duration =
    part.completedAt === null
      ? null
      : formatDuration(Math.max(0, part.completedAt - part.startedAt));

  return (
    <div className={styles.tool} data-reasoning>
      {part.completedAt === null ? (
        <span className={styles.reasoningSpacer} aria-hidden="true" />
      ) : (
        <IconCircleCheck size={15} className={styles.toolOk} aria-hidden="true" />
      )}
      <span className={styles.toolName}>{t("Thinking")}</span>
      {duration === null ? null : <span className={styles.toolTime}>{duration}</span>}
    </div>
  );
}
