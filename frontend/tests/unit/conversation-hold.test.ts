// The page between a stored running answer and its copy (fix 11's amendment,
// round 2): pieces of a conversation the page just re-read as running are
// dropped until the copy's snapshot — however long that takes, never by time
// — unless the page is already ahead of the answer, and a whole-message
// snapshot never cuts a streaming reply back to a text shorter than the
// page's. DOM-free: every rule lives in the conversation slice's reducers.
import type { Conversation, DeskMessage } from "@desk/contract";
import { describe, expect, it, vi } from "vitest";
import {
  conversationReducer,
  initialConversationState,
  loaded,
  messageUpdated,
  textDelta,
} from "../../src/store/conversation-slice";

const chatId = "ses_hold0001";
const assistantId = "msg_hold0002";

type AssistantMessageDto = Extract<DeskMessage, { role: "assistant" }>;

function assistantMessage(
  text: string,
  overrides: Partial<AssistantMessageDto> = {},
): AssistantMessageDto {
  return {
    id: assistantId,
    role: "assistant",
    createdAt: 2000,
    parts: [{ type: "text", text }],
    state: "streaming",
    error: null,
    ...overrides,
  };
}

function conversation(
  messages: DeskMessage[],
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id: chatId,
    title: "A conversation",
    state: "running",
    outcome: null,
    startedAt: 2000,
    createdAt: 1000,
    updatedAt: 2000,
    messages: [{ id: "msg_hold0001", role: "user", text: "go", createdAt: 1000 }, ...messages],
    forms: [],
    subagents: [],
    pending: [],
    ...overrides,
  };
}

function replyTextOf(state: ReturnType<typeof conversationReducer>): string | null {
  const message = state.byId[chatId]?.messages.at(-1);
  if (message === undefined || message.role !== "assistant") return null;
  const part = message.parts.at(-1);
  return part !== undefined && part.type === "text" ? part.text : null;
}

describe("the hold between a stored running answer and its copy", () => {
  it("drops the pieces until the copy's snapshot, then appends again", () => {
    let state = conversationReducer(
      initialConversationState,
      // The answer of a running conversation: the streaming part is stored
      // empty while the server buffers the text.
      loaded(conversation([assistantMessage("")])),
    );
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: "Hel" }),
    );
    // The piece would have shown a middle of the reply; the hold drops it.
    expect(replyTextOf(state)).toBe("");

    // The copy's snapshot carries the hub's text: it ends the hold.
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: assistantMessage("Hello world") }),
    );
    expect(replyTextOf(state)).toBe("Hello world");

    // A piece after the snapshot appends as it did before.
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: "!" }),
    );
    expect(replyTextOf(state)).toBe("Hello world!");
  });

  it("holds nothing when the join kept a longer text: the page is ahead", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage("Hello wor")])),
    );
    // The same read the page re-sends stores the part empty; the join keeps
    // the page's longer text, so nothing is held.
    state = conversationReducer(state, loaded(conversation([assistantMessage("")])));
    expect(replyTextOf(state)).toBe("Hello wor");
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: "ld" }),
    );
    expect(replyTextOf(state)).toBe("Hello world");
  });

  it("holds nothing when the page holds a streaming reply the answer lacks", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage("fresh words")])),
    );
    // The answer was read before the reply began: it has the user message
    // only, and the join keeps the page's streaming reply after it.
    const answer = conversation([], { startedAt: null });
    answer.messages = answer.messages.slice(0, 1);
    state = conversationReducer(state, loaded(answer));
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: "!" }),
    );
    expect(replyTextOf(state)).toBe("fresh words!");
  });

  it("holds however long the clock runs: with no snapshot in sight, the piece is still dropped", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage("")])),
    );
    // The clock moved far past the old 2000 ms cap: without an assistant
    // snapshot, a read that does not say running, a removal, or a reset, the
    // hold stands and the piece is dropped. A piece let through would append
    // to the stored part and show the reply's middle.
    vi.setSystemTime(1_000_000 + 60_000);
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: "late piece" }),
    );
    expect(replyTextOf(state)).toBe("");
    // And again, a minute later: still nothing.
    vi.setSystemTime(1_000_000 + 120_000);
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " and more" }),
    );
    expect(replyTextOf(state)).toBe("");
    // The copy's snapshot ends the hold and carries the whole text.
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage("late piece and more — the whole reply"),
      }),
    );
    expect(replyTextOf(state)).toBe("late piece and more — the whole reply");
    vi.useRealTimers();
  });

  it("ends the hold at an answer whose state is not running", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage("")])),
    );
    state = conversationReducer(
      state,
      loaded(
        conversation([assistantMessage("whole now", { state: "complete" })], { state: "idle" }),
      ),
    );
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " stray" }),
    );
    // The reply is complete; a stray piece appends to its last text as it
    // does today, and nothing is held for the conversation any more.
    expect(replyTextOf(state)).toBe("whole now stray");
  });
});

describe("a whole-message snapshot never cuts a streaming reply back", () => {
  const longText = "x".repeat(200);

  it("keeps the page's last text when the snapshot's is a shorter prefix", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage(longText)])),
    );
    // The copy of a reconnect: the entry begun elsewhere is not placed, so
    // the snapshot carries the stored part, empty, after a tool part.
    const snapshot = assistantMessage("", {
      parts: [
        {
          type: "tool",
          id: "toolu_hold001",
          name: "read",
          status: "running",
          startedAt: 2000,
          completedAt: null,
        },
        { type: "text", text: "" },
      ],
    });
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: snapshot }),
    );
    const message = state.byId[chatId]?.messages.at(-1);
    expect(message?.role === "assistant" && message.parts).toEqual([
      {
        type: "tool",
        id: "toolu_hold001",
        name: "read",
        status: "running",
        startedAt: 2000,
        completedAt: null,
      },
      { type: "text", text: longText },
    ]);
    // Everything else comes from the snapshot.
    expect(message?.role === "assistant" && message.createdAt).toBe(snapshot.createdAt);
  });

  it("replaces the message when the snapshot's text is longer", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage("x".repeat(10))])),
    );
    const snapshot = assistantMessage("y".repeat(200));
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: snapshot }),
    );
    expect(state.byId[chatId]?.messages.at(-1)).toEqual(snapshot);
  });

  it("replaces the message when the snapshot's message is not streaming", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage(longText)])),
    );
    const snapshot = assistantMessage("whole", { state: "complete" });
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: snapshot }),
    );
    expect(state.byId[chatId]?.messages.at(-1)).toEqual(snapshot);
  });

  it("replaces the message when the snapshot's text disagrees with the page's", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage(longText)])),
    );
    const snapshot = assistantMessage("a different beginning");
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: snapshot }),
    );
    expect(state.byId[chatId]?.messages.at(-1)).toEqual(snapshot);
  });

  it("replaces the message when the snapshot's text equals the page's", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation([assistantMessage(longText)])),
    );
    const snapshot = assistantMessage(longText);
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: snapshot }),
    );
    expect(state.byId[chatId]?.messages.at(-1)).toEqual(snapshot);
  });
});
