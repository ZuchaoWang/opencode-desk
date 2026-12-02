import { describe, expect, it } from "vitest";
import {
  createSseParser,
  nextReconnectDelay,
  readEventStream,
  type SseEvent,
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
