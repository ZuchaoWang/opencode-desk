import { IconSend, IconSquareFilled } from "@tabler/icons-react";
import { type FormEvent, type KeyboardEvent, useLayoutEffect, useRef } from "react";
import type { SendNotice } from "../hooks/use-conversation";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/conversation.module.css";
import type { SendOutcome, SendState } from "../utils/send";

// The composer grows to eight lines and then scrolls. Enter sends,
// Shift+Enter inserts a line break, and Enter during an input-method
// composition never sends (or reloads the page through the form).
const MAX_LINES = 8;
const FALLBACK_LINE_HEIGHT = 22;

export interface ComposerProps {
  canSend: boolean;
  sendState: SendState;
  // The unsent text this page holds, from the store: a draft survives a
  // switch to another page and back, and text typed while a send is on its
  // way reaches the same store the send's acceptance reads.
  draft: string;
  onDraftChange: (text: string) => void;
  send: (text: string) => Promise<SendOutcome>;
  stop: () => Promise<void>;
  running: boolean;
  opencodeReady: boolean;
  notice: SendNotice | null;
}

export function Composer({
  canSend,
  sendState,
  draft,
  onDraftChange,
  send,
  stop,
  running,
  opencodeReady,
  notice,
}: ComposerProps) {
  const { t } = useTranslation();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);

  const disabled = draft.trim() === "" || !canSend || sendState === "sending";

  const resize = () => {
    const element = textareaRef.current;
    if (element === null) return;
    element.style.height = "auto";
    const lineHeight = Number.parseFloat(window.getComputedStyle(element).lineHeight);
    const maxHeight = (Number.isFinite(lineHeight) ? lineHeight : FALLBACK_LINE_HEIGHT) * MAX_LINES;
    element.style.height = `${Math.min(element.scrollHeight, maxHeight)}px`;
    element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
  };

  // The textarea's height follows the draft; the effect reads the value only
  // through the ref, so the dependency is intentional. On mount it measures
  // the restored draft, so a returning draft is full-height from the start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the draft changes
  useLayoutEffect(resize, [draft]);

  // The send decides the stored draft's fate: on acceptance the hook clears
  // only the exact text it sent, so this composer's later typing stays, and
  // the clear happens even when the user has moved this view off screen.
  const submit = () => {
    if (disabled) return;
    void send(draft);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    // Always stop the browser's own submission: a composition + Enter must not
    // reload the page, and every real send goes through `submit` below.
    event.preventDefault();
    if (composing.current) return;
    submit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    submit();
  };

  return (
    <div className={styles.composerWrap}>
      <form className={styles.composer} data-composer onSubmit={handleSubmit}>
        <textarea
          ref={textareaRef}
          className={styles.input}
          rows={1}
          value={draft}
          placeholder={t("Message OpenCode…")}
          aria-label={t("Message")}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
        />
        <div className={styles.actions}>
          {running && opencodeReady ? (
            <button
              type="button"
              className={styles.stop}
              aria-label={t("Stop")}
              title={t("Stop")}
              onClick={() => void stop()}
            >
              <IconSquareFilled size={14} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="submit"
            className={styles.send}
            aria-label={t("Send message")}
            title={t("Send message")}
            disabled={disabled}
          >
            <IconSend size={17} aria-hidden="true" />
          </button>
        </div>
      </form>
      {notice === null ? null : (
        <p
          className={styles.composerNotice}
          data-kind={notice.kind}
          role={notice.kind === "error" ? "alert" : "status"}
        >
          {notice.message}
        </p>
      )}
      <p className={styles.hint}>{t("OpenCode can make mistakes. Review important results.")}</p>
    </div>
  );
}
