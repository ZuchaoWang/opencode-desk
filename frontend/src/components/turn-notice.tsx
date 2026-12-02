import type { DeskMessage } from "@desk/contract";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/conversation.module.css";

type NoticeMessage = Extract<DeskMessage, { role: "notice" }>;

// How a turn ended. A successful turn needs no line; the reply speaks for
// itself.
export function TurnNotice({ message }: { message: NoticeMessage }) {
  const { t } = useTranslation();
  if (message.outcome === "succeeded") return null;

  const text =
    message.outcome === "interrupted"
      ? t("Turn interrupted")
      : message.error === null || message.error === ""
        ? t("Turn failed")
        : t("Turn failed: {error}", { error: message.error });

  return (
    <div className={styles.turnNotice} role="status">
      <IconAlertTriangle size={15} aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}
