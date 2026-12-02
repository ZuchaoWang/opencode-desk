// A small server-sent events reader. `EventSource` cannot send the bearer
// header, so the stream is read from a `fetch` response here.
//
// The parser follows the events stream processing model where it matters to
// the Desk stream: fields end at LF, CR, or CRLF (including across chunk
// boundaries), a blank line dispatches the frame, comments are ignored,
// multi-line data joins with a newline, and `id`/`retry`/unknown fields are
// ignored.

export interface SseEvent {
  // The event name; "message" when the frame carried no `event:` field.
  event: string;
  data: string;
}

// 1 s, 2 s, 4 s, … capped at 30 s. `attempt` counts failed connections since
// the last stable one.
export function nextReconnectDelay(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt));
}

// The server writes a heartbeat comment every 25 seconds. Three missed
// heartbeats mean the connection is dead even though TCP has not said so.
export const STREAM_STALL_MS = 75_000;
// The guard checks once a second, so the abort lands within a second of the
// deadline instead of waiting for the next heartbeat that never comes.
export const STALL_CHECK_MS = 1_000;

export interface IdleWatch {
  // Records traffic of any kind; a heartbeat comment counts.
  note(now: number): void;
  // Whether the stream has been quiet long enough to be considered dead.
  stalled(now: number): boolean;
}

export function createIdleWatch(start: number, timeoutMs = STREAM_STALL_MS): IdleWatch {
  let lastActivity = start;
  return {
    note(now) {
      lastActivity = now;
    },
    stalled(now) {
      return now - lastActivity >= timeoutMs;
    },
  };
}

export interface SseParser {
  push(chunk: string): SseEvent[];
  end(): SseEvent[];
}

export function createSseParser(): SseParser {
  let buffer = "";
  let event = "message";
  let data: string[] = [];

  const dispatch = (): SseEvent[] => {
    if (data.length === 0) {
      event = "message";
      return [];
    }
    const frame = { event, data: data.join("\n") };
    event = "message";
    data = [];
    return [frame];
  };

  const processLine = (line: string): SseEvent[] => {
    if (line === "") return dispatch();
    if (line.startsWith(":")) return [];
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") {
      data.push(value);
    } else if (field === "event") {
      // The specification: an empty `event:` names the event "message".
      event = value === "" ? "message" : value;
    }
    // `id`, `retry`, and unknown fields are ignored.
    return [];
  };

  const push = (chunk: string): SseEvent[] => {
    buffer += chunk;
    const frames: SseEvent[] = [];
    let start = 0;
    for (let index = 0; index < buffer.length; index += 1) {
      const character = buffer.charAt(index);
      if (character !== "\n" && character !== "\r") continue;
      // A trailing CR may be the first half of a CRLF in the next chunk.
      if (character === "\r" && index === buffer.length - 1) break;
      const end = character === "\r" && buffer.charAt(index + 1) === "\n" ? index + 1 : index;
      frames.push(...processLine(buffer.slice(start, index)));
      start = end + 1;
      if (end !== index) index = end;
    }
    buffer = buffer.slice(start);
    return frames;
  };

  const end = (): SseEvent[] => {
    // The end of the stream terminates the last line and dispatches any frame
    // still waiting for its blank line.
    const frames: SseEvent[] = [];
    if (buffer !== "") {
      const line = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
      frames.push(...processLine(line));
      buffer = "";
    }
    frames.push(...dispatch());
    return frames;
  };

  return { push, end };
}

// Reads an open stream to its end. The caller owns the fetch request, its
// bearer header, and the abort signal. `onActivity` fires on every chunk that
// arrives, comment lines included, which a frame generator alone cannot report.
export async function* readEventStream(
  response: Response,
  onActivity?: () => void,
): AsyncGenerator<SseEvent> {
  if (response.body === null) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      onActivity?.();
      for (const event of parser.push(decoder.decode(value, { stream: true }))) yield event;
    }
    for (const event of parser.push(decoder.decode())) yield event;
    for (const event of parser.end()) yield event;
  } finally {
    reader.releaseLock();
  }
}
