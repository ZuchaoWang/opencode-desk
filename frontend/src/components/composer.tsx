import { IconSend, IconSquareFilled } from "@tabler/icons-react";
import { type FormEvent, type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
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
  send: (text: string) => Promise<SendOutcome>;
  stop: () => Promise<void>;
  running: boolean;
  opencodeReady: boolean;
  notice: SendNotice | null;
}

export function Composer({
  canSend,
  sendState,
  send,
  stop,
  running,
  opencodeReady,
  notice,
}: ComposerProps) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);

  const disabled = text.trim() === "" || !canSend || sendState === "sending";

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
  // through the ref, so the dependency is intentional.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the draft changes
  useLayoutEffect(resize, [text]);

  const submit = async () => {
    if (disabled) return;
    const draft = text;
    const outcome = await send(draft);
    // The draft is cleared when the send succeeded: the server answered 202,
    // or the uncertain-outcome probe proved the message was accepted
    // (`delivered`). Any other outcome keeps it so the user can send again.
    if (outcome.kind === "accepted" || outcome.kind === "delivered") {
      setText("");
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    // Always stop the browser's own submission: a composition + Enter must not
    // reload the page, and every real send goes through `submit` below.
    event.preventDefault();
    if (composing.current) return;
    void submit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void submit();
  };

  return (
    <div className={styles.composerWrap}>
      <form className={styles.composer} onSubmit={handleSubmit}>
        <textarea
          ref={textareaRef}
          className={styles.input}
          rows={1}
          value={text}
          placeholder={t("Message OpenCode…")}
          aria-label={t("Message")}
          onChange={(event) => setText(event.currentTarget.value)}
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
