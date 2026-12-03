import type { DeskMessage, TurnFailureReason } from "@desk/contract";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useTranslation } from "../hooks/use-language";
import type { MessageKey } from "../i18n";
import styles from "../styles/conversation.module.css";

type NoticeMessage = Extract<DeskMessage, { role: "notice" }>;

// One catalog sentence per reason. The server classifies the provider's
// failure into this closed set and never forwards its text; each sentence
// names the next step for the user.
const FAILURE_TEXT: Record<TurnFailureReason, MessageKey> = {
  rate_limited: "Turn failed: OpenCode is rate limited. Wait a moment, then send again.",
  credential_rejected: "Turn failed: OpenCode's model credential was refused. Tell the operator.",
  quota_exhausted: "Turn failed: the model's quota or billing is exhausted. Tell the operator.",
  model_unavailable: "Turn failed: the model is not available. Tell the operator.",
  request_too_long:
    "Turn failed: this request is too long for the model. Start a new conversation.",
  service_unavailable: "Turn failed: OpenCode is overloaded or unavailable. Try again shortly.",
  timed_out: "Turn failed: the turn timed out. Send again.",
  other:
    "Turn failed. Try again; if it keeps failing, tell the operator. The reason is in OpenCode's own log.",
};

// How a turn ended. A successful turn needs no line; the reply speaks for
// itself.
export function TurnNotice({ message }: { message: NoticeMessage }) {
  const { t } = useTranslation();
  if (message.outcome === "succeeded") return null;

  const text =
    message.outcome === "interrupted"
      ? t("Turn interrupted")
      : message.error === null
        ? t("Turn failed")
        : t(FAILURE_TEXT[message.error]);

  return (
    <div className={styles.turnNotice} role="status">
      <IconAlertTriangle size={15} aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}
