// The sync trigger that follows a conversation read (fix 11): a read that
// reports the turn still running asks the backend, once, for the stream's copy
// of what the events alone carried while this page held no record. The
// predicate and the request path are pure code beside the reducer's rules, so
// this test needs no DOM and no store.
import { describe, expect, it } from "vitest";
import { conversationSyncPath, readNeedsSync } from "../../src/store/conversation-slice";

describe("the sync request after a conversation read", () => {
  it("a read whose state is running asks for the copy; an idle answer does not", () => {
    expect(readNeedsSync({ state: "running" })).toBe(true);
    expect(readNeedsSync({ state: "idle" })).toBe(false);
  });

  it("the request names the conversation's sync route, ids encoded", () => {
    expect(conversationSyncPath("Diabetes research", "ses_abcd0001")).toBe(
      "projects/Diabetes%20research/conversations/ses_abcd0001/sync",
    );
    expect(conversationSyncPath("default", "ses_x1y2z3w4")).toBe(
      "projects/default/conversations/ses_x1y2z3w4/sync",
    );
  });
});
