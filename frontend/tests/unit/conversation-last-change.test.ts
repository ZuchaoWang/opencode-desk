import type { Conversation, DeskMessage, MessagePart } from "@desk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  conversationDeleted,
  conversationReducer,
  initialConversationState,
  loaded,
  messageUpdated,
  reset,
  textDelta,
} from "../../src/store/conversation-slice";

const chatId = "ses_00000001";
const userId = "msg_00000001";
const assistantId = "msg_00000002";

function userMessage(id: string, text: string): DeskMessage {
  return { id, role: "user", text, createdAt: 1000 };
}

function assistantMessage(parts: MessagePart[]): DeskMessage {
  return {
    id: assistantId,
    role: "assistant",
    createdAt: 2000,
    parts,
    state: "streaming",
    error: null,
  };
}

function conversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: chatId,
    title: "A conversation",
    state: "running",
    outcome: null,
    startedAt: 2000,
    createdAt: 1000,
    updatedAt: 2000,
    messages: [userMessage(userId, "Hello")],
    forms: [],
    subagents: [],
    pending: [],
    ...overrides,
  };
}

describe("the time of a conversation's last change", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is the time of the read when the answer dates no change", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const withText = conversation({
      messages: [userMessage(userId, "Hello"), assistantMessage([{ type: "text", text: "Hi" }])],
    });
    const state = conversationReducer(initialConversationState, loaded(withText));
    expect(state.lastChangeAt[chatId]).toBe(10_000);
  });

  it("comes from the answer when the answer dates the last change", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const state = conversationReducer(
      initialConversationState,
      loaded(
        conversation({
          messages: [
            userMessage(userId, "Hello"),
            assistantMessage([
              {
                type: "tool",
                id: "call_1",
                name: "read",
                status: "completed",
                startedAt: 3_000,
                completedAt: 4_000,
              },
            ]),
          ],
        }),
      ),
    );
    expect(state.lastChangeAt[chatId]).toBe(4_000);
  });

  it("moves with each message snapshot the page applies", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    let state = conversationReducer(initialConversationState, loaded(conversation()));
    vi.setSystemTime(11_000);
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage([{ type: "text", text: "Hi" }]),
      }),
    );
    expect(state.lastChangeAt[chatId]).toBe(11_000);
  });

  it("is the end of the tool call a snapshot brings, not the time the snapshot arrived", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    let state = conversationReducer(initialConversationState, loaded(conversation()));
    vi.setSystemTime(15_000);
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage([
          {
            type: "tool",
            id: "call_1",
            name: "read",
            status: "completed",
            startedAt: 11_000,
            completedAt: 12_000,
          },
        ]),
      }),
    );
    expect(state.lastChangeAt[chatId]).toBe(12_000);
    expect(state.byId[chatId]?.updatedAt).toBe(12_000);
  });

  it("stays where the read put it when the stream's copy repeats what the read brought", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const tool = {
      type: "tool",
      id: "call_1",
      name: "read",
      status: "completed",
      startedAt: 8_000,
      completedAt: 9_000,
    } as const;
    let state = conversationReducer(
      initialConversationState,
      loaded(
        conversation({
          updatedAt: 9_000,
          messages: [userMessage(userId, "Hello"), assistantMessage([tool])],
        }),
      ),
    );
    expect(state.lastChangeAt[chatId]).toBe(9_000);

    // The copy the page asks for after a read that found the turn running: a
    // fresh read of the last user message, then of the last assistant message.
    vi.setSystemTime(10_500);
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: userMessage(userId, "Hello") }),
    );
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: assistantMessage([tool]) }),
    );
    expect(state.lastChangeAt[chatId]).toBe(9_000);
    expect(state.byId[chatId]?.updatedAt).toBe(9_000);
  });

  it("follows the step the copy ends with when the stream is ahead of storage", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    let state = conversationReducer(
      initialConversationState,
      loaded(
        conversation({
          messages: [
            userMessage(userId, "Hello"),
            assistantMessage([
              {
                type: "tool",
                id: "call_1",
                name: "read",
                status: "running",
                startedAt: 8_000,
                completedAt: null,
              },
            ]),
          ],
        }),
      ),
    );
    vi.setSystemTime(10_500);
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage([
          {
            type: "tool",
            id: "call_1",
            name: "read",
            status: "completed",
            startedAt: 8_000,
            completedAt: 9_500,
          },
        ]),
      }),
    );
    expect(state.lastChangeAt[chatId]).toBe(9_500);
  });

  it("is now when the step's own time lies ahead of the browser's clock", () => {
    vi.useFakeTimers();
    // The server's clock is ahead of the browser's.
    vi.setSystemTime(10_000);
    let state = conversationReducer(initialConversationState, loaded(conversation()));
    vi.setSystemTime(10_500);
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage([
          {
            type: "tool",
            id: "call_1",
            name: "read",
            status: "completed",
            startedAt: 10_300,
            completedAt: 11_000,
          },
        ]),
      }),
    );
    expect(state.lastChangeAt[chatId]).toBe(10_500);
  });

  it("moves with each text piece the page applies and not with one it drops", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const idle = conversation({ state: "idle", outcome: null, startedAt: null });
    let state = conversationReducer(initialConversationState, loaded(idle));
    vi.setSystemTime(11_000);
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage([{ type: "text", text: "Hi" }]),
      }),
    );
    vi.setSystemTime(12_000);
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " there" }),
    );
    expect(state.lastChangeAt[chatId]).toBe(12_000);

    // A piece for a message that is not an assistant's is dropped.
    vi.setSystemTime(13_000);
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: userId, delta: "x" }),
    );
    expect(state.lastChangeAt[chatId]).toBe(12_000);

    // A piece under the hold is dropped. The hold begins when a page with no
    // text of its own reads a running answer whose streaming part is stored.
    vi.setSystemTime(14_000);
    state = conversationReducer(
      initialConversationState,
      loaded(
        conversation({
          messages: [
            userMessage(userId, "Hello"),
            assistantMessage([{ type: "text", text: "Hi" }]),
          ],
        }),
      ),
    );
    expect(state.holdsPieces[chatId]).toBe(14_000);
    vi.setSystemTime(15_000);
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " again" }),
    );
    expect(state.lastChangeAt[chatId]).toBe(14_000);
  });

  it("moves the record's last activity with each applied change", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    let state = conversationReducer(initialConversationState, loaded(conversation()));
    expect(state.byId[chatId]?.updatedAt).toBe(2000);
    vi.setSystemTime(11_000);
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage([{ type: "text", text: "Hi" }]),
      }),
    );
    expect(state.byId[chatId]?.updatedAt).toBe(11_000);
    vi.setSystemTime(12_000);
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " there" }),
    );
    expect(state.byId[chatId]?.updatedAt).toBe(12_000);
  });

  it("never moves the record's last activity backwards", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    // The server's clock is ahead of the browser's.
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation({ updatedAt: 20_000 })),
    );
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage([{ type: "text", text: "Hi" }]),
      }),
    );
    expect(state.byId[chatId]?.updatedAt).toBe(20_000);
  });

  it("is forgotten with the conversation and by a reset", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    let state = conversationReducer(initialConversationState, loaded(conversation()));
    expect(state.lastChangeAt[chatId]).toBeDefined();
    state = conversationReducer(state, conversationDeleted(chatId));
    expect(state.lastChangeAt[chatId]).toBeUndefined();
    state = conversationReducer(state, loaded(conversation()));
    state = conversationReducer(state, reset());
    expect(state.lastChangeAt).toEqual({});
  });
});
