// The sync trigger that follows a conversation read (fix 11): a read that
// reports the turn still running asks the backend for the stream's copy of
// what the events alone carried while this page held no record — once its
// event stream is connected, again after a request that fails, at most three
// attempts two seconds apart. The predicate, the request path, and the
// retry's decision are pure code beside the reducer's rules, so this test
// needs no DOM and no store.
import { describe, expect, it } from "vitest";
import {
  conversationSyncPath,
  readNeedsSync,
  syncRetryPauseMs,
} from "../../src/store/conversation-slice";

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

describe("the re-request after a lost copy", () => {
  it("a failed attempt is retried after two seconds", () => {
    expect(syncRetryPauseMs(1)).toBe(2000);
  });

  it("the second failure is retried after two seconds too", () => {
    expect(syncRetryPauseMs(2)).toBe(2000);
  });

  it("the third attempt is the last: no further retry", () => {
    expect(syncRetryPauseMs(3)).toBe(null);
    expect(syncRetryPauseMs(4)).toBe(null);
    expect(syncRetryPauseMs(50)).toBe(null);
  });
});
