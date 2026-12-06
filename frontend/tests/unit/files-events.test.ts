import type { ConversationSummary } from "@desk/contract";
import { describe, expect, it } from "vitest";
import { handleEvent } from "../../src/store/connection-slice";
import {
  conversationReducer,
  initialConversationState,
  loaded,
} from "../../src/store/conversation-slice";

const chatId = "ses_00000001";
const project = "Diabetes research";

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

describe("files.changed events", () => {
  it("counts the events per project", () => {
    let state = conversationReducer(
      initialConversationState,
      handleEvent({ type: "files.changed", project, path: null }),
    );
    state = conversationReducer(
      state,
      handleEvent({ type: "files.changed", project, path: "notes.md" }),
    );
    expect(state.filesVersions[project]).toBe(2);
    expect(state.filesVersions["other-project"]).toBeUndefined();
  });

  it("counts other projects separately", () => {
    let state = conversationReducer(
      initialConversationState,
      handleEvent({ type: "files.changed", project: "other", path: null }),
    );
    state = conversationReducer(state, handleEvent({ type: "files.changed", project, path: null }));
    expect(state.filesVersions.other).toBe(1);
    expect(state.filesVersions[project]).toBe(1);
  });
});

describe("turn ends", () => {
  it("counts a running to idle transition once", () => {
    let state = conversationReducer(
      initialConversationState,
      loaded({
        id: chatId,
        title: "A conversation",
        state: "running",
        outcome: null,
        startedAt: 1000,
        createdAt: 1000,
        updatedAt: 1000,
        messages: [],
        forms: [],
        subagents: [],
        pending: [],
      }),
    );
    state = conversationReducer(
      state,
      handleEvent({ type: "conversation.updated", conversation: summary({ state: "idle" }) }),
    );
    expect(state.turnEnds).toBe(1);
    // Repeated idle reminders are not new turn ends.
    state = conversationReducer(
      state,
      handleEvent({ type: "conversation.updated", conversation: summary({ state: "idle" }) }),
    );
    expect(state.turnEnds).toBe(1);
  });

  it("does not count an idle conversation seen for the first time on the stream", () => {
    const state = conversationReducer(
      initialConversationState,
      handleEvent({ type: "conversation.updated", conversation: summary({ state: "idle" }) }),
    );
    // The first summary of an unknown conversation is a snapshot catch-up, not
    // the end of a turn this browser watched.
    expect(state.turnEnds).toBe(0);
  });
});
