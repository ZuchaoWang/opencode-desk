import type { DeskForm, DeskMessage, PendingMessage } from "@desk/contract";
import { Text, Title } from "@mantine/core";
import { IconLoader2 } from "@tabler/icons-react";
import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormAnswer } from "../hooks/use-conversation";
import { useTranslation } from "../hooks/use-language";
import { useNow } from "../hooks/use-now";
import { useAppSelector } from "../store";
import { THINKING_DELAY_MS, thinkingSince } from "../store/thinking";
import styles from "../styles/conversation.module.css";
import { formatDuration } from "../utils/duration";
import { MessageItem } from "./message-item";
import { MessageTime } from "./message-time";
import { QuestionForm } from "./question-form";

// Distance from the bottom that still counts as "the user is reading the end".
const STICK_THRESHOLD_PX = 48;

export interface TranscriptProps {
  projectId: string;
  // The conversation on screen; `null` for New Chat until the first send.
  chatId: string | null;
  messages: readonly DeskMessage[];
  pending: readonly PendingMessage[];
  forms: readonly DeskForm[];
  onReply: (formId: string, answer: FormAnswer) => Promise<{ ok: boolean; message: string }>;
}

// True once the phase that began at `since` is older than the delay. The
// transcript re-renders when it turns true, so the view follows the line that
// appears at its end.
function useAfterDelay(since: number | null): boolean {
  const [shownFor, setShownFor] = useState<number | null>(null);

  useEffect(() => {
    if (since === null) return;
    const wait = Math.max(0, THINKING_DELAY_MS - (Date.now() - since));
    const timer = setTimeout(() => setShownFor(since), wait);
    return () => clearTimeout(timer);
  }, [since]);

  return since !== null && shownFor === since;
}

// "Thinking… 23.0s": what the turn shows while nothing else reports its
// progress. It ticks ten times a second, and only this line re-renders.
function ThinkingLine({ since }: { since: number }) {
  const { t } = useTranslation();
  const now = useNow(true, 100);
  return (
    <div className={styles.thinking} data-thinking>
      <IconLoader2 size={15} className={styles.toolSpin} aria-hidden="true" />
      {t("Thinking… {duration}", { duration: formatDuration(Math.max(0, now - since)) })}
    </div>
  );
}

// The scrollable transcript. New content scrolls into view only when the user
// was already at the bottom, so reading an earlier reply is never interrupted.
// Memoized so that typing in the composer does not re-render the messages; the
// conversation's arrays, the reply callback and the project id stay the same
// across a draft change.
export const Transcript = memo(function Transcript({
  projectId,
  chatId,
  messages,
  pending,
  forms,
  onReply,
}: TranscriptProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const conversation = useAppSelector((state) =>
    chatId === null ? undefined : state.conversation.byId[chatId],
  );
  const lastChangeAt = useAppSelector((state) =>
    chatId === null ? undefined : state.conversation.lastChangeAt[chatId],
  );
  const since = conversation === undefined ? null : thinkingSince(conversation, lastChangeAt);
  const afterDelay = useAfterDelay(since);
  // A pending question is the turn's progress; the line would contradict it.
  const thinking = afterDelay && forms.length === 0;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element !== null && stick.current) element.scrollTop = element.scrollHeight;
  });

  // Content or the scroll box can change size without a render — typing a
  // multiline draft shrinks the box, and an image or diagram finishing inside
  // the newest reply grows the thread. The observer's callback runs after
  // layout and before paint, so re-pinning there does not flicker. Setting
  // scrollTop changes neither size, so it cannot loop.
  useEffect(() => {
    const scroll = scrollRef.current;
    const thread = threadRef.current;
    if (scroll === null || thread === null) return;
    const observer = new ResizeObserver(() => {
      if (stick.current) scroll.scrollTop = scroll.scrollHeight;
    });
    observer.observe(scroll);
    observer.observe(thread);
    return () => observer.disconnect();
  }, []);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (element === null) return;
    stick.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD_PX;
  };

  const empty = messages.length === 0 && forms.length === 0;

  return (
    <div className={styles.scroll} ref={scrollRef} onScroll={handleScroll}>
      <div className={styles.thread} ref={threadRef}>
        {empty ? (
          <div className={styles.emptyThread}>
            <Title order={2} className={styles.emptyTitle}>
              {t("How can I help?")}
            </Title>
            <Text c="dimmed" size="sm">
              {t("Start a conversation about your research or investigation.")}
            </Text>
          </div>
        ) : null}
        {messages.map((message) => (
          <MessageItem key={message.id} message={message} projectId={projectId} />
        ))}
        {pending.map((item) => (
          <Fragment key={item.id}>
            <MessageTime at={item.createdAt} className={styles.messageTime} />
            <div className={`${styles.userMessage} ${styles.pendingMessage}`} data-pending>
              {item.text}
            </div>
          </Fragment>
        ))}
        {thinking && since !== null ? <ThinkingLine since={since} /> : null}
        {forms.map((form) => (
          <QuestionForm key={form.id} form={form} onReply={onReply} />
        ))}
      </div>
    </div>
  );
});
