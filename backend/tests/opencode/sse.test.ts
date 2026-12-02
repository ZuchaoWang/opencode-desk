import { describe, expect, it } from "vitest";
import { parseSseStream } from "../../src/opencode/sse.js";

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const frames: Array<{ event: string; data: string; id: string | null }> = [];
  for await (const frame of parseSseStream(stream)) frames.push(frame);
  return frames;
}

describe("parseSseStream", () => {
  it("yields complete frames from a chunked CRLF stream with comments and multi-line data", async () => {
    const frames = await collect(
      streamOf([
        ": heartbe",
        'at\r\n\r\ndata: {"type":"server',
        '.connected"}\r\n\r\nid: 7\r\nevent: rename\r\ndata: l',
        "ine1\r\ndata: line2\r\n\r\n",
      ]),
    );
    expect(frames).toEqual([
      { event: "message", data: '{"type":"server.connected"}', id: null },
      { event: "rename", data: "line1\nline2", id: "7" },
    ]);
  });

  it("ignores retry fields and comment-only lines, and dispatches a final unterminated frame", async () => {
    const frames = await collect(
      streamOf(["retry: 3000\n", ": keepalive\n", "data: first\n\n", "data: last"]),
    );
    expect(frames).toEqual([
      { event: "message", data: "first", id: null },
      { event: "message", data: "last", id: null },
    ]);
  });

  it("yields nothing for a stream of only comments", async () => {
    const frames = await collect(streamOf([": heartbeat\n\n: heartbeat\n\n"]));
    expect(frames).toEqual([]);
  });
});
