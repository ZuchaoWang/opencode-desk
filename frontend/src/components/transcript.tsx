import type { DeskForm, DeskMessage } from "@desk/contract";
import { Text, Title } from "@mantine/core";
import { useLayoutEffect, useRef } from "react";
import type { FormAnswer } from "../hooks/use-conversation";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/conversation.module.css";
import { MessageItem } from "./message-item";
import { QuestionForm } from "./question-form";

// Distance from the bottom that still counts as "the user is reading the end".
const STICK_THRESHOLD_PX = 48;

export interface TranscriptProps {
  messages: readonly DeskMessage[];
  forms: readonly DeskForm[];
  onReply: (formId: string, answer: FormAnswer) => Promise<{ ok: boolean; message: string }>;
}

// The scrollable transcript. New content scrolls into view only when the user
// was already at the bottom, so reading an earlier reply is never interrupted.
export function Transcript({ messages, forms, onReply }: TranscriptProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element !== null && stick.current) element.scrollTop = element.scrollHeight;
  });

  const handleScroll = () => {
    const element = scrollRef.current;
    if (element === null) return;
    stick.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD_PX;
  };

  const empty = messages.length === 0 && forms.length === 0;

  return (
    <div className={styles.scroll} ref={scrollRef} onScroll={handleScroll}>
      <div className={styles.thread}>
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
          <MessageItem key={message.id} message={message} />
        ))}
        {forms.map((form) => (
          <QuestionForm key={form.id} form={form} onReply={onReply} />
        ))}
      </div>
    </div>
  );
}
