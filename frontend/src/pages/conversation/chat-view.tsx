import { Button, Center, Loader, Stack, Text } from "@mantine/core";
import { Composer } from "../../components/composer";
import { Transcript } from "../../components/transcript";
import { useConversation } from "../../hooks/use-conversation";
import { useTranslation } from "../../hooks/use-language";
import { useAppSelector } from "../../store";
import styles from "../../styles/conversation.module.css";

export interface ChatViewProps {
  projectId: string;
  // `null` for New Chat: no session exists until the first Send.
  chatId: string | null;
}

// The conversation body: transcript, question forms, and composer. The Files
// and Status panels live beside it (or replace it on mobile).
export function ChatView({ projectId, chatId }: ChatViewProps) {
  const { t } = useTranslation();
  const opencode = useAppSelector((state) => state.connection.opencode);
  const conversation = useConversation(projectId, chatId);

  // A saved conversation waits for its snapshot; New Chat starts empty. A load
  // that failed for any reason but 404 ends the wait with one retry action.
  if (chatId !== null && conversation.conversation === null) {
    if (conversation.loadFailed) {
      return (
        <div className={styles.body}>
          <Center h="100%">
            <Stack align="center" gap="sm">
              <Text c="dimmed">{t("This conversation could not be loaded.")}</Text>
              <Button variant="light" onClick={conversation.retryLoad}>
                {t("Try again")}
              </Button>
            </Stack>
          </Center>
        </div>
      );
    }
    return (
      <div className={styles.body}>
        <Center h="100%">
          <Loader aria-label={t("Loading…")} />
        </Center>
      </div>
    );
  }

  const current = conversation.conversation;

  return (
    <div className={styles.body}>
      <Transcript
        key={current?.id ?? "new-chat"}
        chatId={current?.id ?? null}
        messages={current?.messages ?? []}
        pending={current?.pending ?? []}
        forms={current?.forms ?? []}
        onReply={conversation.replyForm}
      />
      <Composer
        canSend={conversation.canSend}
        sendState={conversation.sendState}
        draft={conversation.draft}
        onDraftChange={conversation.setDraft}
        send={conversation.send}
        stop={conversation.stop}
        running={current?.state === "running"}
        opencodeReady={opencode === "ready"}
        notice={conversation.notice}
      />
    </div>
  );
}
