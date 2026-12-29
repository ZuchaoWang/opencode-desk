import type { DeskMessage } from "@desk/contract";
import { memo } from "react";
import { Markdown } from "../components_reusable/markdown";
import styles from "../styles/conversation.module.css";
import { MessageTime } from "./message-time";
import { ReasoningBlock } from "./reasoning-block";
import { ToolRow } from "./tool-row";
import { TurnNotice } from "./turn-notice";

// One transcript item: a user bubble, an agent reply (Markdown, reasoning
// rows, and tool rows, in the order they ran), or the line that says how a
// turn ended. Memoized so a draft change in the composer does not re-render
// every message; the message object and the project id stay the same across
// one.
export const MessageItem = memo(function MessageItem({
  message,
  projectId,
}: {
  message: DeskMessage;
  projectId: string;
}) {
  if (message.role === "user") {
    return (
      <>
        <MessageTime at={message.createdAt} className={styles.messageTime} />
        <div className={styles.userMessage}>{message.text}</div>
      </>
    );
  }

  if (message.role === "notice") {
    return <TurnNotice message={message} />;
  }

  return (
    <div className={styles.agentMessage}>
      <div className={styles.avatar} aria-hidden="true">
        ✳
      </div>
      <div className={styles.response}>
        <div className={styles.who}>
          <span>OpenCode</span>
          <MessageTime at={message.createdAt} className={styles.replyTime} />
        </div>
        {message.parts.map((part, index) =>
          part.type === "text" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the contract gives text parts no id
            <div key={index} className={styles.markdown}>
              <Markdown project={projectId}>{part.text}</Markdown>
            </div>
          ) : part.type === "reasoning" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the contract gives reasoning parts no id
            <ReasoningBlock key={index} part={part} streaming={message.state === "streaming"} />
          ) : (
            <ToolRow key={part.id} part={part} />
          ),
        )}
      </div>
    </div>
  );
});
