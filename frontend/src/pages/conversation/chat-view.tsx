import { Center, Loader } from "@mantine/core";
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

  // A saved conversation waits for its snapshot; New Chat starts empty.
  if (chatId !== null && conversation.conversation === null) {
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
        messages={current?.messages ?? []}
        forms={current?.forms ?? []}
        onReply={conversation.replyForm}
      />
      <Composer
        canSend={conversation.canSend}
        sendState={conversation.sendState}
        send={conversation.send}
        stop={conversation.stop}
        running={current?.state === "running"}
        opencodeReady={opencode === "ready"}
        notice={conversation.notice}
      />
    </div>
  );
}
