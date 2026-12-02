// Parses an SSE byte stream into frames, per the server-sent events processing
// model: fields until a blank line dispatch an event, comments (`: ...`) are
// ignored, multi-line `data:` joins with "\n", and `retry:` is ignored.
// Handles LF, CRLF, and CR line endings across chunk boundaries.
export interface SseFrame {
  event: string;
  data: string;
  id: string | null;
}

export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "message";
  let data: string[] = [];
  let id: string | null = null;

  const dispatch = (): SseFrame | null => {
    if (data.length === 0) {
      event = "message";
      return null;
    }
    const frame: SseFrame = { event, data: data.join("\n"), id };
    event = "message";
    data = [];
    return frame;
  };

  const processLine = (rawLine: string): SseFrame | null => {
    if (rawLine === "") return dispatch();
    if (rawLine.startsWith(":")) return null;
    const colon = rawLine.indexOf(":");
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    let value = colon === -1 ? "" : rawLine.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (field) {
      case "data":
        data.push(value);
        return null;
      case "event":
        event = value;
        return null;
      case "id":
        id = value === "" ? null : value;
        return null;
      default:
        // `retry` and unknown fields are ignored.
        return null;
    }
  };

  const processCompleteLines = (text: string): SseFrame[] => {
    const frames: SseFrame[] = [];
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    // A trailing newline is a line terminator, not an extra blank line.
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    for (const line of lines) {
      const frame = processLine(line);
      if (frame) frames.push(frame);
    }
    return frames;
  };

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    // Only process up to the last newline: a trailing CR may still be followed
    // by LF in the next chunk.
    const lastNewline = buffer.lastIndexOf("\n");
    if (lastNewline === -1) continue;
    const complete = buffer.slice(0, lastNewline + 1);
    buffer = buffer.slice(lastNewline + 1);
    for (const frame of processCompleteLines(complete)) yield frame;
  }
  buffer += decoder.decode();
  // The end of the stream terminates the final line; dispatch a pending frame.
  if (buffer !== "") {
    for (const frame of processCompleteLines(buffer)) yield frame;
  }
  const pending = dispatch();
  if (pending) yield pending;
}
