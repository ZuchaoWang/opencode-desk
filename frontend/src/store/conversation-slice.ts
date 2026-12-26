// Conversation state for the browser. OpenCode owns conversations; this slice
// is the live view built from the snapshot and the event stream, plus the
// cached summaries that the header and list views read.

import type { Conversation, ConversationSummary, PendingMessage } from "@desk/contract";
import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { signOut } from "./auth-slice";
import { handleEvent } from "./connection-slice";
import { sessionExpired } from "./session";
import { changeTimeOf } from "./thinking";

export interface ConversationState {
  byId: Record<string, Conversation>;
  summaries: Record<string, ConversationSummary>;
  openId: string | null;
  // Unsent composer text, keyed by `draftKey`: the draft belongs to the page
  // it was typed on, so a switch away and back shows it again. Browser memory
  // only — the whole slice is dropped on a session's end or a sign-out.
  drafts: Record<string, string>;
  // How many `files.changed` events arrived per project. The file browser and
  // non-media previews refetch when their project's count moves.
  filesVersions: Record<string, number>;
  // Events per [project, path]. Media previews watch their own path and the
  // project's null path so unrelated writes do not interrupt playback.
  filePathVersions: Record<string, number>;
  // How many turn ends the stream reported (a `conversation.updated` whose
  // summary goes idle). The file browser refetches on each one, because the
  // agent may have written files during the turn.
  turnEnds: number;
  // Conversations whose text pieces the page drops between a stored running
  // answer (its streaming part empty or behind the stream) and the copy's
  // snapshot, which would otherwise show a piece of the reply's middle. The
  // hold ends on evidence only — the next assistant snapshot the page
  // applies, a read that no longer says running, the conversation's
  // removal, or the slice's reset — never by time; the value records the
  // hold's begin and is not read for an expiry.
  holdsPieces: Record<string, number>;
  // The time of the last change the page applied to a conversation, by id. A
  // read and a message snapshot are dated by the step they end with
  // (changeTimeOf), a text piece by the moment it arrived. The thinking line
  // counts from it while a turn runs and shows nothing new.
  lastChangeAt: Record<string, number>;
}

export const initialConversationState: ConversationState = {
  byId: {},
  summaries: {},
  openId: null,
  drafts: {},
  filesVersions: {},
  filePathVersions: {},
  turnEnds: 0,
  holdsPieces: {},
  lastChangeAt: {},
};

// Where an unsent draft lives: with the conversation it was typed in, or with
// a project's New chat page while no session exists. The prefixes keep the
// two kinds of key apart — a conversation id is never a New chat key.
export function draftKey(projectId: string, chatId: string | null): string {
  return chatId === null ? `new-chat:${projectId}` : `chat:${chatId}`;
}

// The snapshot has no `updatedAt`; the newest message time is the closest
// equivalent and keeps the reducer deterministic.
function summaryOf(conversation: Conversation): ConversationSummary {
  let updatedAt = 0;
  for (const message of conversation.messages) {
    if (message.createdAt > updatedAt) updatedAt = message.createdAt;
  }
  return {
    id: conversation.id,
    title: conversation.title,
    state: conversation.state,
    outcome: conversation.outcome,
    updatedAt,
  };
}

// A `conversation.updated` that ends a turn (running → idle, or the first
// summary of a conversation) makes the browser reload the snapshot: the stored
// record then wins over the text deltas accumulated from the stream.
export function isTurnEnd(
  previous: ConversationSummary | undefined,
  next: ConversationSummary,
): boolean {
  return next.state === "idle" && (previous === undefined || previous.state === "running");
}

// A `conversation.updated` that changes what the project lists show: a
// conversation they have not seen, or one whose state or title moved. The
// browser invalidates its cached list answers for this, type-wide (the
// summary carries no project), while the open conversation's snapshot follows
// `isTurnEnd` alone.
export function isListChange(
  previous: ConversationSummary | undefined,
  next: ConversationSummary,
): boolean {
  return previous === undefined || previous.state !== next.state || previous.title !== next.title;
}

// A read whose answer says the turn still runs may have missed what the
// stream alone carried while this page held no record of the conversation.
// The page asks the backend for the stream's copy once after such a read.
export function readNeedsSync(conversation: Pick<Conversation, "state">): boolean {
  return conversation.state === "running";
}

// The request path for that copy — ids encoded like every other path.
export function conversationSyncPath(projectId: string, chatId: string): string {
  return `projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(chatId)}/sync`;
}

// The re-request after a copy whose request failed: at most three requests
// for one read, two seconds apart. `attempts` counts the requests already
// sent for the read, including the one that just failed. A request that
// keeps failing must not repeat without end; after the last attempt a lost
// copy leaves the reply as the stored answer has it until the next
// assistant snapshot — the part's end brings one.
export function syncRetryPauseMs(attempts: number): number | null {
  return attempts < 3 ? 2_000 : null;
}

function applySummary(state: ConversationState, summary: ConversationSummary): void {
  state.summaries[summary.id] = summary;
  const conversation = state.byId[summary.id];
  if (conversation !== undefined) {
    conversation.title = summary.title;
    conversation.state = summary.state;
    conversation.outcome = summary.outcome;
  }
}

// A change the page applied, at the time it happened: it dates the thinking
// line, and it moves the record's last activity until the next read brings
// the server's. That last activity never moves backwards, even when the
// browser's clock is behind the server's; the thinking line's own time may,
// since a change is dated by its step and a text piece by its arrival.
function markChanged(
  state: ConversationState,
  conversation: Conversation,
  at: number = Date.now(),
): void {
  state.lastChangeAt[conversation.id] = at;
  conversation.updatedAt = Math.max(conversation.updatedAt, at);
}

// A pending message whose delivered user message is already in the transcript
// is not shown twice: the two snapshots can arrive in either order.
function withoutDelivered(
  pending: readonly PendingMessage[],
  messages: readonly Conversation["messages"][number][],
): PendingMessage[] {
  const delivered = new Set(messages.map((message) => message.id));
  return pending.filter((item) => !delivered.has(item.id));
}

function applyPending(conversation: Conversation, pending: readonly PendingMessage[]): void {
  conversation.pending = withoutDelivered(pending, conversation.messages);
}

function applyMessage(
  state: ConversationState,
  update: { conversationId: string; message: Conversation["messages"][number] },
): void {
  const conversation = state.byId[update.conversationId];
  if (conversation === undefined) return;
  // The first assistant snapshot the page applies ends the hold: every such
  // snapshot carries the hub's text, so the pieces held while it travelled
  // are in it.
  if (update.message.role === "assistant") delete state.holdsPieces[update.conversationId];
  if (update.message.role === "user") {
    conversation.pending = conversation.pending.filter((item) => item.id !== update.message.id);
  }
  const index = conversation.messages.findIndex((message) => message.id === update.message.id);
  const held = conversation.messages[index];
  if (held === undefined) {
    conversation.messages.push(update.message);
  } else {
    // A snapshot never cuts a streaming reply back: when both messages are
    // streaming and end in a text part and the snapshot's text is a shorter
    // prefix of the page's, the snapshot is behind the page — storage that
    // has not caught up, or an entry begun elsewhere that is not placed. The
    // page keeps its own last text and takes everything else from the
    // snapshot. In every other case the snapshot replaces the message
    // wholesale.
    const heldStreaming = streamingTextReply([held]);
    const snapshotStreaming = streamingTextReply([update.message]);
    const keptPart = heldStreaming?.reply.parts.at(-1);
    conversation.messages[index] =
      update.message.role === "assistant" &&
      heldStreaming !== undefined &&
      snapshotStreaming !== undefined &&
      snapshotStreaming.text.length < heldStreaming.text.length &&
      heldStreaming.text.startsWith(snapshotStreaming.text) &&
      keptPart !== undefined
        ? { ...update.message, parts: [...update.message.parts.slice(0, -1), keptPart] }
        : update.message;
  }
  // A snapshot is dated by the step the conversation ends with, as a read is,
  // and not by its arrival. The copy the page asks for after a read that
  // found the turn running is a fresh read of what the read already brought:
  // dated by its arrival it would start the thinking line over after every
  // reload.
  markChanged(state, conversation, changeTimeOf(conversation, Date.now()));
}

function applyTextDelta(
  state: ConversationState,
  update: { conversationId: string; messageId: string; delta: string },
): void {
  const conversation = state.byId[update.conversationId];
  if (conversation === undefined) return;

  // Between a stored running answer and its copy the page drops this
  // conversation's pieces: a piece would append to the answer's stored part
  // and show a middle of the reply. The hold ends on evidence only — the
  // next assistant snapshot the page applies, a read that no longer says
  // running, the conversation's removal, or the slice's reset — never by
  // time: a piece let through before the copy appends to a part that is
  // empty or behind, and the reply's middle on the page is the fault fix 11
  // exists to remove. A copy that never comes leaves the stored text under
  // Stop until the next snapshot.
  if (state.holdsPieces[update.conversationId] !== undefined) return;

  const message = conversation.messages.find((candidate) => candidate.id === update.messageId);
  if (message === undefined) {
    // A delta can arrive before the message snapshot; hold the text until the
    // next `message.updated` replaces this placeholder.
    conversation.messages.push({
      id: update.messageId,
      role: "assistant",
      createdAt: 0,
      parts: [{ type: "text", text: update.delta }],
      state: "streaming",
      error: null,
    });
    markChanged(state, conversation);
    return;
  }
  if (message.role !== "assistant") return;

  // A delta appends to the last part when it is text; prose that arrives after
  // a tool call starts a new text part instead of joining the paragraph above
  // the tool row. The next `message.updated` replaces this arrangement anyway.
  const lastPart = message.parts.at(-1);
  if (lastPart !== undefined && lastPart.type === "text") lastPart.text += update.delta;
  else message.parts.push({ type: "text", text: update.delta });
  markChanged(state, conversation);
}

function removeConversation(state: ConversationState, id: string): void {
  delete state.byId[id];
  delete state.summaries[id];
  delete state.holdsPieces[id];
  delete state.lastChangeAt[id];
  if (state.openId === id) state.openId = null;
}

// The answer's last assistant message that is still streaming and ends in
// text — the one reply a read's answer may join the page's text onto.
function streamingTextReply(messages: Conversation["messages"]):
  | {
      index: number;
      reply: Extract<Conversation["messages"][number], { role: "assistant" }>;
      text: string;
    }
  | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const reply = messages[index];
    if (reply === undefined || reply.role !== "assistant") continue;
    if (reply.state !== "streaming") return undefined;
    const part = reply.parts.at(-1);
    return part !== undefined && part.type === "text"
      ? { index, reply, text: part.text }
      : undefined;
  }
  return undefined;
}

// A read's answer is a snapshot the backend took at one instant. Storing it
// wholesale would cut back a reply the stream is still writing: the deltas
// that arrived while the answer travelled would be lost until the turn's end
// re-read heals the text. The join keeps that reply — the page's text where it
// has moved past the answer's streaming reply, and a reply the stream began
// after the answer was read while the answer says the conversation still runs.
// Everything else is the answer's, and the answer itself is never changed.
function joinLoaded(held: Conversation | undefined, answer: Conversation): Conversation {
  if (held === undefined) return answer;

  let messages = answer.messages;
  // When the page's text for that reply is longer and begins with the
  // answer's, the page is ahead by the deltas of the read's window and its
  // text stays; otherwise the answer's text is used as it is.
  const streaming = streamingTextReply(answer.messages);
  if (streaming !== undefined) {
    const heldMessage = held.messages.find((message) => message.id === streaming.reply.id);
    const heldPart = heldMessage?.role === "assistant" ? heldMessage.parts.at(-1) : undefined;
    if (
      heldPart?.type === "text" &&
      heldPart.text.length > streaming.text.length &&
      heldPart.text.startsWith(streaming.text)
    ) {
      messages = answer.messages.slice();
      messages[streaming.index] = {
        ...streaming.reply,
        parts: [...streaming.reply.parts.slice(0, -1), { type: "text", text: heldPart.text }],
      };
    }
  }

  // A reply the stream began after the answer was read: the page holds it as
  // streaming and the answer does not hold it. It is kept after the answer's
  // messages while the answer says the conversation is running.
  if (answer.state === "running") {
    const answerIds = new Set(answer.messages.map((message) => message.id));
    const begun = held.messages.filter(
      (message) =>
        message.role === "assistant" && message.state === "streaming" && !answerIds.has(message.id),
    );
    if (begun.length > 0) messages = [...messages, ...begun];
  }

  return messages === answer.messages ? answer : { ...answer, messages };
}

const conversationSlice = createSlice({
  name: "conversation",
  initialState: initialConversationState,
  reducers: {
    // The current snapshot from `GET /api/projects/:id/conversations/:chatId`.
    // The answer replaces what the page held, except for the reply the stream
    // is still writing (joinLoaded above); the summary is seeded from the
    // record as stored.
    loaded(state, action: PayloadAction<Conversation>) {
      const joined = joinLoaded(state.byId[action.payload.id], action.payload);
      const stored =
        joined.pending.length === 0
          ? joined
          : { ...joined, pending: withoutDelivered(joined.pending, joined.messages) };
      state.byId[action.payload.id] = stored;
      state.summaries[action.payload.id] = summaryOf(stored);
      state.lastChangeAt[action.payload.id] = changeTimeOf(stored, Date.now());
      // A running answer whose record the page did not move past begins the
      // piece hold: its streaming part is stored empty or behind the stream,
      // and a piece would show a middle of the reply until the copy's
      // snapshot. When the join moved the page ahead of the answer (its own
      // text kept, or its own streaming reply) nothing is held. An answer
      // that does not say running clears the hold.
      if (action.payload.state !== "running" || stored !== action.payload) {
        delete state.holdsPieces[action.payload.id];
      } else {
        state.holdsPieces[action.payload.id] = Date.now();
      }
    },
    // The route names the conversation that is on screen; the event stream
    // reloads it after a reconnect or a turn end.
    opened(state, action: PayloadAction<string | null>) {
      state.openId = action.payload;
    },
    // The draft is whatever the composer of that page holds right now.
    draftChanged(state, action: PayloadAction<{ key: string; text: string }>) {
      state.drafts[action.payload.key] = action.payload.text;
    },
    // An accepted send clears the draft it sent, but only when the draft
    // still is that text: whatever the user typed while the send was on its
    // way stays in the composer.
    draftSent(state, action: PayloadAction<{ key: string; sent: string }>) {
      if (state.drafts[action.payload.key] === action.payload.sent) {
        delete state.drafts[action.payload.key];
      }
    },
    messageUpdated(
      state,
      action: PayloadAction<{ conversationId: string; message: Conversation["messages"][number] }>,
    ) {
      applyMessage(state, action.payload);
    },
    pendingUpdated(
      state,
      action: PayloadAction<{ conversationId: string; pending: PendingMessage[] }>,
    ) {
      const conversation = state.byId[action.payload.conversationId];
      if (conversation !== undefined) applyPending(conversation, action.payload.pending);
    },
    textDelta(
      state,
      action: PayloadAction<{ conversationId: string; messageId: string; delta: string }>,
    ) {
      applyTextDelta(state, action.payload);
    },
    formsUpdated(
      state,
      action: PayloadAction<{ conversationId: string; forms: Conversation["forms"] }>,
    ) {
      const conversation = state.byId[action.payload.conversationId];
      if (conversation !== undefined) conversation.forms = action.payload.forms;
    },
    subagentsUpdated(
      state,
      action: PayloadAction<{ conversationId: string; subagents: Conversation["subagents"] }>,
    ) {
      const conversation = state.byId[action.payload.conversationId];
      if (conversation !== undefined) conversation.subagents = action.payload.subagents;
    },
    conversationUpdated(state, action: PayloadAction<ConversationSummary>) {
      applySummary(state, action.payload);
    },
    conversationDeleted(state, action: PayloadAction<string>) {
      removeConversation(state, action.payload);
    },
    reset() {
      return initialConversationState;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(handleEvent, (state, action) => {
      const event = action.payload;
      switch (event.type) {
        case "conversation.updated": {
          const previous = state.summaries[event.conversation.id];
          applySummary(state, event.conversation);
          // A turn this browser watched move running → idle means the agent
          // finished writing; the file browser refetches. A first-time summary
          // is snapshot catch-up, not a turn end.
          if (
            previous !== undefined &&
            previous.state === "running" &&
            event.conversation.state === "idle"
          ) {
            state.turnEnds += 1;
          }
          break;
        }
        case "conversation.deleted":
          removeConversation(state, event.id);
          break;
        case "files.changed": {
          state.filesVersions[event.project] = (state.filesVersions[event.project] ?? 0) + 1;
          const key = JSON.stringify([event.project, event.path]);
          state.filePathVersions[key] = (state.filePathVersions[key] ?? 0) + 1;
          break;
        }
        case "message.updated":
          applyMessage(state, { conversationId: event.conversationId, message: event.message });
          break;
        case "pending.updated": {
          const conversation = state.byId[event.conversationId];
          if (conversation !== undefined) applyPending(conversation, event.pending);
          break;
        }
        case "text.delta":
          applyTextDelta(state, {
            conversationId: event.conversationId,
            messageId: event.messageId,
            delta: event.delta,
          });
          break;
        case "forms.updated": {
          const conversation = state.byId[event.conversationId];
          if (conversation !== undefined) conversation.forms = event.forms;
          break;
        }
        case "subagents.updated": {
          const conversation = state.byId[event.conversationId];
          if (conversation !== undefined) conversation.subagents = event.subagents;
          break;
        }
        default:
          break;
      }
    });
    // A session that ends or a user who signs out must not leave conversation
    // content in the store for the next account.
    builder.addCase(sessionExpired, () => initialConversationState);
    builder.addCase(signOut.fulfilled, () => initialConversationState);
  },
});

export const {
  loaded,
  opened,
  draftChanged,
  draftSent,
  messageUpdated,
  pendingUpdated,
  textDelta,
  formsUpdated,
  subagentsUpdated,
  conversationUpdated,
  conversationDeleted,
  reset,
} = conversationSlice.actions;

export const conversationReducer = conversationSlice.reducer;
