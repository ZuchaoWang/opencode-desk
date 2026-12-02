import { describe, expect, it } from "vitest";
import {
  createIdleWatch,
  createSseParser,
  nextReconnectDelay,
  readEventStream,
  type SseEvent,
  STREAM_STALL_MS,
} from "../../src/utils/sse";

function parseAll(chunks: readonly string[]): SseEvent[] {
  const parser = createSseParser();
  const events: SseEvent[] = [];
  for (const chunk of chunks) events.push(...parser.push(chunk));
  events.push(...parser.end());
  return events;
}

function encodedStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("SSE parser", () => {
  it("parses a complete frame", () => {
    expect(parseAll(['data: {"type":"connected"}\n\n'])).toEqual([
      { event: "message", data: '{"type":"connected"}' },
    ]);
  });

  it("keeps a frame split across chunks", () => {
    expect(parseAll(['data: {"type":"conver', 'sation.updated"}\n', "\n"])).toEqual([
      { event: "message", data: '{"type":"conversation.updated"}' },
    ]);
  });

  it("holds back a bare carriage return until the line ends", () => {
    const parser = createSseParser();
    expect(parser.push("data: one\r")).toEqual([]);
    expect(parser.push("\n\r")).toEqual([]);
    expect(parser.push("\n")).toEqual([{ event: "message", data: "one" }]);
  });

  it("ignores comment and heartbeat lines", () => {
    expect(parseAll([": heartbeat\n\n", ": another\n"])).toEqual([]);
  });

  it("accepts CRLF line endings", () => {
    expect(parseAll(["data: one\r\n\r\ndata: two\r\n\r\n"])).toEqual([
      { event: "message", data: "one" },
      { event: "message", data: "two" },
    ]);
  });

  it("returns several frames from one chunk", () => {
    expect(parseAll(["data: a\n\ndata: b\n\ndata: c\n\n"])).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "b" },
      { event: "message", data: "c" },
    ]);
  });

  it("joins multi-line data with a newline and keeps the event name", () => {
    expect(parseAll(["event: conversation\ndata: one\ndata: two\n\n"])).toEqual([
      { event: "conversation", data: "one\ntwo" },
    ]);
  });

  it("ignores id and retry fields", () => {
    expect(parseAll(["id: 42\nretry: 5000\ndata: x\n\n"])).toEqual([
      { event: "message", data: "x" },
    ]);
  });

  it("does not dispatch a frame without data", () => {
    expect(parseAll(["event: ping\n\n"])).toEqual([]);
  });

  it("treats an empty event field as message", () => {
    expect(parseAll(["event:\ndata: x\n\n"])).toEqual([{ event: "message", data: "x" }]);
  });

  it("flushes a pending frame at the end of the stream", () => {
    expect(parseAll(["data: last\n"])).toEqual([{ event: "message", data: "last" }]);
  });

  it("reads a byte stream into events", async () => {
    const events: SseEvent[] = [];
    const response = new Response(
      encodedStream([": heartbeat\n\n", 'data: {"a":', "1}\n\ndata: two\n\n"]),
    );
    for await (const event of readEventStream(response)) events.push(event);
    expect(events).toEqual([
      { event: "message", data: '{"a":1}' },
      { event: "message", data: "two" },
    ]);
  });

  it("stops reading when the response has no body", async () => {
    const events: SseEvent[] = [];
    for await (const event of readEventStream(new Response(null, { status: 204 }))) {
      events.push(event);
    }
    expect(events).toEqual([]);
  });
});

describe("reconnect backoff", () => {
  it("doubles from one second and caps at thirty", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(nextReconnectDelay)).toEqual([
      1000, 2000, 4000, 8000, 16_000, 30_000, 30_000,
    ]);
  });
});

describe("stalled stream guard", () => {
  it("calls a quiet stream stalled at 75 seconds and a heartbeating one live", () => {
    const quiet = createIdleWatch(1_000);
    expect(quiet.stalled(1_000 + STREAM_STALL_MS - 1)).toBe(false);
    expect(quiet.stalled(1_000 + STREAM_STALL_MS)).toBe(true);

    // A heartbeat every 25 seconds keeps pushing the deadline back.
    const beating = createIdleWatch(0);
    for (const beat of [25_000, 50_000, 75_000, 100_000]) {
      beating.note(beat);
      expect(beating.stalled(beat + 24_999)).toBe(false);
    }
    expect(beating.stalled(100_000 + STREAM_STALL_MS)).toBe(true);
  });

  it("reports heartbeat comments as activity even though they yield no frame", async () => {
    let activity = 0;
    const events: SseEvent[] = [];
    const response = new Response(encodedStream([": heartbeat\n\n", ": heartbeat\n\n"]));
    for await (const event of readEventStream(response, () => {
      activity += 1;
    })) {
      events.push(event);
    }
    expect(events).toEqual([]);
    expect(activity).toBe(2);
  });
});
