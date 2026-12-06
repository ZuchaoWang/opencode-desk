import type { DeskMessage } from "@desk/contract";
import { Markdown } from "../components_reusable/markdown";
import styles from "../styles/conversation.module.css";
import { ReasoningBlock } from "./reasoning-block";
import { ToolRow } from "./tool-row";
import { TurnNotice } from "./turn-notice";

// One transcript item: a user bubble, an agent reply (Markdown, reasoning
// blocks, and tool rows, in the order they ran), or the line that says how a
// turn ended.
export function MessageItem({ message }: { message: DeskMessage }) {
  if (message.role === "user") {
    return <div className={styles.userMessage}>{message.text}</div>;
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
        <div className={styles.who}>OpenCode</div>
        {message.parts.map((part, index) =>
          part.type === "text" ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the contract gives text parts no id
            <div key={index} className={styles.markdown}>
              <Markdown>{part.text}</Markdown>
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
}
