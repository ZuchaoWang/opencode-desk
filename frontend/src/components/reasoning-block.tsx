import type { MessagePart } from "@desk/contract";
import { Button } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/conversation.module.css";
import { formatDuration } from "../utils/duration";
import { previewWords, REASONING_PREVIEW_WORDS } from "../utils/words";

type ReasoningPart = Extract<MessagePart, { type: "reasoning" }>;

// One block of the model's reasoning, where it ran among the parts: how long
// it took, its first hundred words, and a link to the whole text. The text is
// model output and is shown as plain text. A block that is still running
// draws nothing: the thinking line stands for it.
export function ReasoningBlock({ part, streaming }: { part: ReasoningPart; streaming: boolean }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (streaming && part.completedAt === null) return null;
  if (part.text.trim() === "") return null;

  const preview = previewWords(part.text, REASONING_PREVIEW_WORDS);
  const whole = expanded || !preview.cut;
  const duration =
    part.completedAt === null ? null : formatDuration(part.completedAt - part.startedAt);

  return (
    <div className={styles.reasoning} data-reasoning>
      <div className={styles.reasoningHeading}>
        {duration === null ? t("Thinking") : t("Thinking · {duration}", { duration })}
      </div>
      <div className={styles.reasoningText} data-reasoning-text>
        {whole ? part.text.trimEnd() : `${preview.text} …`}
      </div>
      {preview.cut ? (
        <Button
          variant="subtle"
          size="compact-xs"
          className={styles.reasoningToggle}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t("Show less") : t("Show all")}
        </Button>
      ) : null}
    </div>
  );
}
