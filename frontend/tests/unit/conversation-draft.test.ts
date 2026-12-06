import { configureStore } from "@reduxjs/toolkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deskApi } from "../../src/api/deskApi";
import { signOut } from "../../src/store/auth-slice";
import {
  conversationReducer,
  draftChanged,
  draftKey,
  draftSent,
  initialConversationState,
  loaded,
} from "../../src/store/conversation-slice";
import { sessionExpired } from "../../src/store/session";

const chatKey = draftKey("Diabetes research", "ses_00000001");
const newChatKey = draftKey("Diabetes research", null);

function withDraft(key: string, text: string): ReturnType<typeof conversationReducer> {
  return conversationReducer(initialConversationState, draftChanged({ key, text }));
}

describe("draftKey", () => {
  it("keys a conversation draft by the chat id", () => {
    expect(draftKey("Diabetes research", "ses_00000001")).toBe("chat:ses_00000001");
  });

  it("keys a New chat draft by the project id", () => {
    expect(draftKey("Diabetes research", null)).toBe("new-chat:Diabetes research");
  });

  it("keeps the two kinds apart even when the strings coincide", () => {
    // A project named like a conversation must not share a draft with it.
    expect(draftKey("ses_00000001", null)).not.toEqual(draftKey("ses_00000001", "ses_00000001"));
  });
});

describe("draft reducers", () => {
  it("stores a draft and returns it", () => {
    const state = withDraft(chatKey, "An unsent note");
    expect(state.drafts[chatKey]).toBe("An unsent note");
  });

  it("keeps the drafts of a conversation and of a New chat page apart", () => {
    let state = withDraft(chatKey, "The conversation draft");
    state = conversationReducer(
      state,
      draftChanged({ key: newChatKey, text: "The New chat draft" }),
    );
    expect(state.drafts[chatKey]).toBe("The conversation draft");
    expect(state.drafts[newChatKey]).toBe("The New chat draft");
  });

  it("replaces a draft when the text changes", () => {
    let state = withDraft(chatKey, "First version");
    state = conversationReducer(state, draftChanged({ key: chatKey, text: "Second version" }));
    expect(state.drafts[chatKey]).toBe("Second version");
  });

  it("clears a draft on the text that was sent", () => {
    const state = withDraft(chatKey, "The sent text");
    const next = conversationReducer(state, draftSent({ key: chatKey, sent: "The sent text" }));
    expect(next.drafts[chatKey]).toBeUndefined();
  });

  it("leaves the draft when the sent text differs", () => {
    // The user typed while the send was on its way; the draft grew.
    const state = withDraft(chatKey, "The sent text plus what was typed since");
    const next = conversationReducer(state, draftSent({ key: chatKey, sent: "The sent text" }));
    expect(next.drafts[chatKey]).toBe("The sent text plus what was typed since");
  });

  it("leaves other pages' drafts untouched by a send", () => {
    let state = withDraft(chatKey, "The conversation draft");
    state = conversationReducer(state, draftChanged({ key: newChatKey, text: "The other draft" }));
    state = conversationReducer(state, draftSent({ key: chatKey, sent: "The conversation draft" }));
    expect(state.drafts[chatKey]).toBeUndefined();
    expect(state.drafts[newChatKey]).toBe("The other draft");
  });
});

describe("draft lifecycle with the session", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeStore() {
    return configureStore({
      reducer: {
        conversation: conversationReducer,
        [deskApi.reducerPath]: deskApi.reducer,
      },
    });
  }

  it("clears every draft when the session expires", () => {
    const store = makeStore();
    store.dispatch(draftChanged({ key: chatKey, text: "One" }));
    store.dispatch(draftChanged({ key: newChatKey, text: "Two" }));
    store.dispatch(sessionExpired());
    expect(store.getState().conversation.drafts).toEqual({});
  });

  it("clears every draft when the user signs out", async () => {
    // The sign-out thunk touches the stored token and the API cache.
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
      clear: () => storage.clear(),
    } as Storage);
    const store = makeStore();
    store.dispatch(draftChanged({ key: chatKey, text: "Left behind" }));
    await store.dispatch(signOut());
    expect(store.getState().conversation.drafts).toEqual({});
  });

  it("starts with no drafts", () => {
    expect(initialConversationState.drafts).toEqual({});
  });

  it("keeps a draft out of the conversation record", () => {
    // A draft is not a message: loading a snapshot must not swallow it.
    const state = withDraft(chatKey, "Still unsent");
    const next = conversationReducer(
      state,
      loaded({
        id: "ses_00000001",
        title: "A conversation",
        state: "idle",
        outcome: null,
        startedAt: 2000,
        createdAt: 1000,
        updatedAt: 2000,
        messages: [],
        forms: [],
        subagents: [],
        pending: [],
      }),
    );
    expect(next.drafts[chatKey]).toBe("Still unsent");
    expect(next.byId.ses_00000001?.messages).toEqual([]);
  });
});
