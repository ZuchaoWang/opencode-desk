// The thinking line. While a turn runs and the transcript shows nothing
// new, its end says "Thinking… 23.0s". The line is derived from what the
// page holds, so it reads the same after a reload as it did before.

import type { Conversation } from "@desk/contract";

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
  const last = conversation.messages.at(-1);
  const lastPart = last?.role === "assistant" ? last.parts.at(-1) : undefined;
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

// The time a read's answer leaves for the change it ends with. Storage dates
// some changes and not others: the creation of a message and the end of a
// tool call are dated, the text of a reply is not. A reasoning part is not
// shown, so it dates nothing and the part before it speaks. What storage
// does not date is taken to have happened at the time of the read.
export function changeTimeOf(conversation: Conversation, now: number): number {
  const last = conversation.messages.at(-1);
  if (last === undefined) return now;
  if (last.role === "user") return last.createdAt;
  if (last.role !== "assistant") return now;
  for (let index = last.parts.length - 1; index >= 0; index--) {
    const part = last.parts[index];
    if (part === undefined || part.type === "reasoning") continue;
    if (part.type === "tool") return part.completedAt ?? part.startedAt;
    return now;
  }
  return last.createdAt;
}
