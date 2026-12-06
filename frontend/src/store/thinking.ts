// The thinking line. While a turn runs and the transcript shows nothing
// new, its end says "Thinking… 23.0s". The line is derived from what the
// page holds, so it reads the same after a reload as it did before.

import type { Conversation, MessagePart } from "@desk/contract";

// The line waits this long, so that the pause between two visible steps does
// not make it flicker.
export const THINKING_DELAY_MS = 1_000;

// When the phase that shows nothing began, or null when something is shown
// or no turn runs. `lastChangeAt` is when the page last applied a change to
// the conversation: a message snapshot, a text piece, or a read.
export function thinkingSince(
  conversation: Pick<Conversation, "state" | "messages">,
  lastChangeAt: number | undefined,
): number | null {
  if (conversation.state !== "running" || lastChangeAt === undefined) return null;
  // The prompt that started the turn may be the last message. The agent's
  // last step is the end of its last reply — unless a notice lies between,
  // which ended an earlier turn: the new one has shown no step yet.
  let lastPart: MessagePart | undefined;
  for (let index = conversation.messages.length - 1; index >= 0; index--) {
    const message = conversation.messages[index];
    if (message === undefined || message.role === "notice") break;
    if (message.role === "assistant") {
      lastPart = message.parts.at(-1);
      break;
    }
  }
  // A running tool call shows its own time on its row.
  if (lastPart?.type === "tool" && lastPart.status === "running") return null;
  return lastChangeAt;
}

export function showsThinking(
  conversation: Pick<Conversation, "state" | "messages">,
  lastChangeAt: number | undefined,
  now: number,
): boolean {
  const since = thinkingSince(conversation, lastChangeAt);
  return since !== null && now - since >= THINKING_DELAY_MS;
}

// The time a read's, or a message snapshot's, answer leaves for the change
// it ends with. Storage dates some changes and not others: the creation of a
// message and the end of a tool call are dated, the text of a reply is not.
// A block of reasoning dates nothing either: the page does not see it end —
// it arrives with the next tool call, text part, or step end — so a count
// from its own end would read differently before and after a reload. What
// storage does not date is taken to have happened when the answer was
// applied.
export function changeTimeOf(conversation: Conversation, now: number): number {
  const last = conversation.messages.at(-1);
  if (last === undefined) return now;
  if (last.role === "user") return noLaterThanNow(last.createdAt, now);
  if (last.role !== "assistant") return now;
  for (let index = last.parts.length - 1; index >= 0; index--) {
    const part = last.parts[index];
    if (part === undefined || part.type === "reasoning") continue;
    if (part.type === "tool") return noLaterThanNow(part.completedAt ?? part.startedAt, now);
    return now;
  }
  return noLaterThanNow(last.createdAt, now);
}

// A step's own time is the server's clock, and the line counts against the
// browser's. A time that lies ahead of the browser's is taken to be now: left
// as it is, it would hold the line back for as long as the two clocks
// differ.
function noLaterThanNow(time: number, now: number): number {
  return Math.min(time, now);
}
