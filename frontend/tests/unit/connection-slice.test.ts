import { describe, expect, it } from "vitest";
import {
  connectionReducer,
  decodeDeskEvent,
  handleEvent,
  initialConnectionState,
  streamStateChanged,
} from "../../src/store/connection-slice";

describe("desk event decoding", () => {
  it("accepts a contract-shaped event", () => {
    expect(decodeDeskEvent('{"type":"opencode.status","state":"ready"}')).toEqual({
      ok: true,
      event: { type: "opencode.status", state: "ready" },
    });
  });

  it("rejects a payload that is not JSON", () => {
    expect(decodeDeskEvent("not json")).toEqual({ ok: false, reason: "invalid JSON" });
  });

  it("rejects an unknown event type", () => {
    expect(decodeDeskEvent('{"type":"turn.ended"}')).toEqual({
      ok: false,
      reason: "invalid event",
    });
  });

  it("rejects a known event type with a broken field", () => {
    expect(
      decodeDeskEvent('{"type":"text.delta","conversationId":"ses_00000001","delta":"x"}'),
    ).toEqual({ ok: false, reason: "invalid event" });
  });
});

describe("connection reducer", () => {
  it("starts disconnected until the OpenCode server reports in", () => {
    expect(initialConnectionState).toEqual({ state: "disconnected", opencode: "starting" });
  });

  it("tracks the browser stream state", () => {
    expect(connectionReducer(initialConnectionState, streamStateChanged("connected")).state).toBe(
      "connected",
    );
  });

  it("takes the OpenCode state from status events", () => {
    const state = connectionReducer(
      initialConnectionState,
      handleEvent({ type: "opencode.status", state: "unavailable" }),
    );
    expect(state.opencode).toBe("unavailable");
  });

  it("ignores conversation events", () => {
    const state = connectionReducer(
      connectionReducer(initialConnectionState, streamStateChanged("connected")),
      handleEvent({
        type: "text.delta",
        conversationId: "ses_00000001",
        messageId: "msg_00000002",
        delta: "x",
      }),
    );
    expect(state).toEqual({ state: "connected", opencode: "starting" });
  });
});
