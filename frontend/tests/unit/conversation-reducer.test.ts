import type { Conversation, ConversationSummary, DeskMessage, FormField } from "@desk/contract";
import { describe, expect, it } from "vitest";
import { handleEvent } from "../../src/store/connection-slice";
import {
  conversationDeleted,
  conversationReducer,
  conversationUpdated,
  formsUpdated,
  initialConversationState,
  isListChange,
  isTurnEnd,
  loaded,
  messageUpdated,
  opened,
  pendingUpdated,
  reset,
  subagentsUpdated,
  textDelta,
} from "../../src/store/conversation-slice";
import { sessionExpired } from "../../src/store/session";

const chatId = "ses_00000001";
const assistantId = "msg_00000002";

function userMessage(id: string, text: string): DeskMessage {
  return { id, role: "user", text, createdAt: 1000 };
}

function assistantMessage(text: string): DeskMessage {
  return {
    id: assistantId,
    role: "assistant",
    createdAt: 2000,
    parts: [{ type: "text", text }],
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
    messages: [userMessage("msg_00000001", "Hello"), assistantMessage("Hi")],
    forms: [],
    subagents: [],
    pending: [],
    ...overrides,
  };
}

function summary(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: chatId,
    title: "A conversation",
    state: "running",
    outcome: null,
    updatedAt: 2000,
    ...overrides,
  };
}

function withConversation(): ReturnType<typeof conversationReducer> {
  return conversationReducer(initialConversationState, loaded(conversation()));
}

// The same record, idle: no piece hold sits on it, so the delta mechanics are
// on show without the running answer's hold in the way.
function withIdleConversation(): ReturnType<typeof conversationReducer> {
  return conversationReducer(
    initialConversationState,
    loaded(conversation({ state: "idle", startedAt: null })),
  );
}

function assistantParts(state: ReturnType<typeof conversationReducer>) {
  const message = state.byId[chatId]?.messages[1];
  if (message === undefined || message.role !== "assistant") {
    throw new Error("expected the second message to be the assistant reply");
  }
  return message.parts;
}

const field: FormField = {
  key: "topic",
  type: "string",
  title: "Topic",
  description: null,
  required: true,
  options: null,
  placeholder: null,
  default: null,
  minimum: null,
  maximum: null,
};

describe("conversation reducer", () => {
  it("loads a conversation and seeds its summary from the snapshot", () => {
    const state = withConversation();
    expect(state.byId[chatId]?.title).toBe("A conversation");
    expect(state.summaries[chatId]).toMatchObject({ id: chatId, state: "running" });
  });

  it("tracks which conversation is open", () => {
    const state = conversationReducer(withConversation(), opened(chatId));
    expect(state.openId).toBe(chatId);
    expect(conversationReducer(state, opened(null)).openId).toBeNull();
  });

  it("shows a pending message and removes it when the delivered message arrives", () => {
    let state = withIdleConversation();
    state = conversationReducer(
      state,
      pendingUpdated({
        conversationId: chatId,
        pending: [{ id: "msg_00000005", text: "While you work", createdAt: 2500 }],
      }),
    );
    expect(state.byId[chatId]?.pending).toEqual([
      { id: "msg_00000005", text: "While you work", createdAt: 2500 },
    ]);

    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: userMessage("msg_00000005", "While you work"),
      }),
    );
    expect(state.byId[chatId]?.pending).toEqual([]);
    expect(
      state.byId[chatId]?.messages.filter((message) => message.id === "msg_00000005"),
    ).toHaveLength(1);
  });

  it("does not list a pending message whose delivered message already arrived", () => {
    const delivered = userMessage("msg_00000005", "While you work");
    let state = conversationReducer(
      initialConversationState,
      loaded(conversation({ messages: [delivered] })),
    );
    state = conversationReducer(
      state,
      pendingUpdated({
        conversationId: chatId,
        pending: [{ id: "msg_00000005", text: "While you work", createdAt: 2500 }],
      }),
    );
    expect(state.byId[chatId]?.pending).toEqual([]);

    state = conversationReducer(
      state,
      loaded(
        conversation({
          messages: [delivered],
          pending: [{ id: "msg_00000005", text: "While you work", createdAt: 2500 }],
        }),
      ),
    );
    expect(state.byId[chatId]?.pending).toEqual([]);
  });

  it("applies a live pending update", () => {
    const state = conversationReducer(
      withIdleConversation(),
      handleEvent({
        type: "pending.updated",
        conversationId: chatId,
        pending: [{ id: "msg_00000006", text: "Next step", createdAt: 2600 }],
      }),
    );
    expect(state.byId[chatId]?.pending).toMatchObject([{ id: "msg_00000006", text: "Next step" }]);
  });

  it("keeps pending messages out when a loaded answer repeats a delivered one", () => {
    const state = conversationReducer(
      initialConversationState,
      loaded(
        conversation({
          messages: [userMessage("msg_00000005", "Already here")],
          pending: [
            { id: "msg_00000005", text: "Already here", createdAt: 2500 },
            { id: "msg_00000006", text: "Still waiting", createdAt: 2600 },
          ],
        }),
      ),
    );
    expect(state.byId[chatId]?.pending).toEqual([
      { id: "msg_00000006", text: "Still waiting", createdAt: 2600 },
    ]);
  });

  it("creates the streaming assistant message on the first text delta", () => {
    const state = conversationReducer(
      withIdleConversation(),
      textDelta({ conversationId: chatId, messageId: "msg_00000009", delta: "Hel" }),
    );
    const created = state.byId[chatId]?.messages.at(-1);
    expect(created).toMatchObject({
      id: "msg_00000009",
      role: "assistant",
      state: "streaming",
      parts: [{ type: "text", text: "Hel" }],
    });
  });

  it("appends deltas to the last text part", () => {
    let state = withIdleConversation();
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " there" }),
    );
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: "!" }),
    );
    expect(assistantParts(state)).toEqual([{ type: "text", text: "Hi there!" }]);
  });

  it("starts a new text part when a delta follows a tool part", () => {
    const withTool = conversation({
      messages: [
        userMessage("msg_00000001", "Hello"),
        {
          id: assistantId,
          role: "assistant",
          createdAt: 2000,
          parts: [
            { type: "text", text: "Let me check." },
            {
              type: "tool",
              id: "tool-1",
              name: "Read file",
              status: "running",
              startedAt: 2100,
              completedAt: null,
            },
          ],
          state: "streaming",
          error: null,
        },
      ],
      state: "idle",
      startedAt: null,
    });
    let state = conversationReducer(initialConversationState, loaded(withTool));
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: "Done." }),
    );
    expect(assistantParts(state)).toEqual([
      { type: "text", text: "Let me check." },
      {
        type: "tool",
        id: "tool-1",
        name: "Read file",
        status: "running",
        startedAt: 2100,
        completedAt: null,
      },
      { type: "text", text: "Done." },
    ]);
  });

  it("ignores a delta for an unknown conversation", () => {
    const loadedState = withConversation();
    const state = conversationReducer(
      loadedState,
      textDelta({ conversationId: "ses_00000099", messageId: "msg_00000009", delta: "x" }),
    );
    expect(state).toEqual(loadedState);
  });

  it("replaces a message by id and lets the snapshot win over accumulated deltas", () => {
    let state = withConversation();
    // A snapshot ends the piece hold, so the delta below really accumulates.
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: assistantMessage("Hi") }),
    );
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " there" }),
    );
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage("Hi there, complete."),
      }),
    );
    expect(state.byId[chatId]?.messages).toHaveLength(2);
    expect(state.byId[chatId]?.messages[1]).toMatchObject({
      parts: [{ type: "text", text: "Hi there, complete." }],
    });
  });

  it("appends a message that the snapshot does not hold yet", () => {
    const state = conversationReducer(
      withConversation(),
      messageUpdated({
        conversationId: chatId,
        message: userMessage("msg_00000010", "Queued"),
      }),
    );
    expect(state.byId[chatId]?.messages.at(-1)?.id).toBe("msg_00000010");
  });

  it("updates forms and subagents", () => {
    let state = conversationReducer(
      withConversation(),
      formsUpdated({
        conversationId: chatId,
        forms: [{ id: "form-1", title: "Ask", fields: [field] }],
      }),
    );
    state = conversationReducer(
      state,
      subagentsUpdated({
        conversationId: chatId,
        subagents: [
          {
            id: "ses_00000003",
            title: "Background review",
            state: "running",
            createdAt: 1000,
            endedAt: null,
          },
        ],
      }),
    );
    expect(state.byId[chatId]?.forms).toHaveLength(1);
    expect(state.byId[chatId]?.subagents[0]?.title).toBe("Background review");
  });

  it("updates the summary and the open snapshot on conversation.updated", () => {
    const state = conversationReducer(
      withConversation(),
      conversationUpdated(
        summary({ title: "Renamed", state: "idle", outcome: "succeeded", updatedAt: 5000 }),
      ),
    );
    expect(state.summaries[chatId]).toMatchObject({
      title: "Renamed",
      state: "idle",
      outcome: "succeeded",
    });
    expect(state.byId[chatId]).toMatchObject({
      title: "Renamed",
      state: "idle",
      outcome: "succeeded",
    });
    expect(state.byId[chatId]?.messages).toHaveLength(2);
  });

  it("removes a deleted conversation and leaves the open id empty", () => {
    let state = conversationReducer(withConversation(), opened(chatId));
    state = conversationReducer(state, conversationDeleted(chatId));
    expect(state.byId[chatId]).toBeUndefined();
    expect(state.summaries[chatId]).toBeUndefined();
    expect(state.openId).toBeNull();
  });

  it("resets every conversation", () => {
    const state = conversationReducer(withConversation(), reset());
    expect(state).toEqual(initialConversationState);
  });

  it("clears conversation content when the session ends", () => {
    let state = conversationReducer(withConversation(), opened(chatId));
    state = conversationReducer(state, sessionExpired());
    expect(state).toEqual(initialConversationState);
  });

  it("applies desk events through the shared handle action", () => {
    const state = conversationReducer(
      withIdleConversation(),
      handleEvent({
        type: "text.delta",
        conversationId: chatId,
        messageId: assistantId,
        delta: " from the stream",
      }),
    );
    expect(assistantParts(state)).toEqual([{ type: "text", text: "Hi from the stream" }]);
  });
});

describe("loaded and a reply the stream is writing", () => {
  const begunId = "msg_00000003";

  it("keeps the page's text when it is longer and begins with the answer's", () => {
    let state = withConversation();
    // A snapshot ends the piece hold, and the page's text grows past the
    // answer's.
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: assistantMessage("Hi") }),
    );
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " there" }),
    );
    state = conversationReducer(state, loaded(conversation()));
    expect(assistantParts(state)).toEqual([{ type: "text", text: "Hi there" }]);
  });

  it("uses the answer's text when the answer is ahead of the page", () => {
    let state = withConversation();
    state = conversationReducer(
      state,
      loaded(
        conversation({
          messages: [
            userMessage("msg_00000001", "Hello"),
            assistantMessage("Hi there, and more that the page has not seen"),
          ],
        }),
      ),
    );
    expect(assistantParts(state)).toEqual([
      { type: "text", text: "Hi there, and more that the page has not seen" },
    ]);
  });

  it("uses the answer's message as it is when it is no longer streaming", () => {
    let state = withConversation();
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " there" }),
    );
    state = conversationReducer(
      state,
      loaded(
        conversation({
          messages: [
            userMessage("msg_00000001", "Hello"),
            {
              id: assistantId,
              role: "assistant",
              createdAt: 2000,
              parts: [{ type: "text", text: "Hi there, done." }],
              state: "complete",
              error: null,
            },
          ],
        }),
      ),
    );
    expect(state.byId[chatId]?.messages[1]).toMatchObject({
      state: "complete",
      parts: [{ type: "text", text: "Hi there, done." }],
    });
  });

  it("uses the answer's text when the page's text is not its continuation", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(
        conversation({
          messages: [
            userMessage("msg_00000001", "Hello"),
            assistantMessage("A text that went another way"),
          ],
        }),
      ),
    );
    // A snapshot ends the piece hold, and the delta takes the page's text
    // away from the answer's.
    state = conversationReducer(
      state,
      messageUpdated({
        conversationId: chatId,
        message: assistantMessage("A text that went another way"),
      }),
    );
    state = conversationReducer(
      state,
      textDelta({
        conversationId: chatId,
        messageId: assistantId,
        delta: " away from the answer",
      }),
    );
    state = conversationReducer(state, loaded(conversation()));
    expect(assistantParts(state)).toEqual([{ type: "text", text: "Hi" }]);
  });

  it("keeps a reply the stream began after the answer was read while the answer runs, and drops it when the answer is idle", () => {
    let state = withConversation();
    // A snapshot ends the piece hold, so the newer reply's first piece lands.
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: assistantMessage("Hi") }),
    );
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: begunId, delta: "A newer reply" }),
    );
    const running = conversationReducer(state, loaded(conversation()));
    expect(running.byId[chatId]?.messages.map((message) => message.id)).toEqual([
      "msg_00000001",
      assistantId,
      begunId,
    ]);
    expect(running.byId[chatId]?.messages.at(-1)).toMatchObject({
      id: begunId,
      state: "streaming",
      parts: [{ type: "text", text: "A newer reply" }],
    });
    const idle = conversationReducer(
      state,
      loaded(conversation({ state: "idle", startedAt: null })),
    );
    expect(idle.byId[chatId]?.messages.map((message) => message.id)).toEqual([
      "msg_00000001",
      assistantId,
    ]);
  });

  it("takes the title, the state, the forms and the other messages from the answer while the text is kept", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded(
        conversation({
          title: "The held title",
          messages: [userMessage("msg_00000001", "The held question"), assistantMessage("Hi")],
        }),
      ),
    );
    state = conversationReducer(
      state,
      messageUpdated({ conversationId: chatId, message: assistantMessage("Hi") }),
    );
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " there" }),
    );
    state = conversationReducer(
      state,
      loaded(
        conversation({
          title: "The answer's title",
          outcome: "succeeded",
          messages: [userMessage("msg_00000001", "The answer's question"), assistantMessage("Hi")],
        }),
      ),
    );
    expect(state.byId[chatId]).toMatchObject({
      title: "The answer's title",
      state: "running",
      outcome: "succeeded",
    });
    expect(state.byId[chatId]?.messages[0]).toMatchObject({ text: "The answer's question" });
    expect(state.summaries[chatId]).toMatchObject({
      title: "The answer's title",
      state: "running",
    });
    expect(assistantParts(state)).toEqual([{ type: "text", text: "Hi there" }]);
  });

  it("uses the answer's message when either record ends in a tool part", () => {
    const toolPart = {
      type: "tool",
      id: "tool-9",
      name: "Read file",
      status: "running",
      startedAt: 2100,
      completedAt: null,
    } as const;

    // The answer's streaming reply ends in its tool row; the page has moved
    // past it, and the answer's message is used as it is.
    const endsInTool = conversation({
      messages: [
        userMessage("msg_00000001", "Hello"),
        {
          id: assistantId,
          role: "assistant",
          createdAt: 2000,
          parts: [{ type: "text", text: "Hi" }, toolPart],
          state: "streaming",
          error: null,
        },
      ],
    });
    let state = conversationReducer(initialConversationState, loaded(endsInTool));
    state = conversationReducer(
      state,
      textDelta({ conversationId: chatId, messageId: assistantId, delta: " written after" }),
    );
    state = conversationReducer(state, loaded(endsInTool));
    expect(assistantParts(state)).toEqual([{ type: "text", text: "Hi" }, toolPart]);

    // The page's copy ends in its tool row; the answer's message is used as
    // it is here too.
    const pageEndsInTool = conversation({
      messages: [
        userMessage("msg_00000001", "Hello"),
        {
          id: assistantId,
          role: "assistant",
          createdAt: 2000,
          parts: [{ type: "text", text: "Hi and words the answer lacks" }, toolPart],
          state: "streaming",
          error: null,
        },
      ],
    });
    state = conversationReducer(initialConversationState, loaded(pageEndsInTool));
    state = conversationReducer(state, loaded(conversation()));
    expect(assistantParts(state)).toEqual([{ type: "text", text: "Hi" }]);
  });
});

describe("isTurnEnd", () => {
  it("treats a transition from running to idle as the end of a turn", () => {
    expect(isTurnEnd(summary({ state: "running" }), summary({ state: "idle" }))).toBe(true);
  });

  it("treats the first summary of a conversation as the end when it is idle", () => {
    expect(isTurnEnd(undefined, summary({ state: "idle" }))).toBe(true);
  });

  it("ignores idle reminders and running updates", () => {
    expect(isTurnEnd(summary({ state: "idle" }), summary({ state: "idle" }))).toBe(false);
    expect(isTurnEnd(summary({ state: "running" }), summary({ state: "running" }))).toBe(false);
  });
});

describe("isListChange", () => {
  it("counts a summary the lists have not seen, running or idle", () => {
    expect(isListChange(undefined, summary({ state: "idle" }))).toBe(true);
    expect(isListChange(undefined, summary({ state: "running" }))).toBe(true);
  });

  it("counts a state move in either direction", () => {
    expect(isListChange(summary({ state: "idle" }), summary({ state: "running" }))).toBe(true);
    expect(isListChange(summary({ state: "running" }), summary({ state: "idle" }))).toBe(true);
  });

  it("counts a title change with the state unchanged", () => {
    expect(isListChange(summary({ title: "Old name" }), summary({ title: "New name" }))).toBe(true);
  });

  it("ignores an unchanged summary", () => {
    const current = summary({});
    expect(isListChange(current, { ...current })).toBe(false);
  });
});
