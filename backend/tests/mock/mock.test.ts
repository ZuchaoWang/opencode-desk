// Tests for the mock OpenCode server. Every check goes through HTTP exactly
// like the real client contract (Basic auth, JSON, SSE), and every emitted
// message, form, and event is parsed with the schemas from
// backend/src/opencode/shapes.ts so the mock cannot drift from the pinned release.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MESSAGE_ID, SESSION_ID } from "@desk/contract";
import { afterEach, expect, test } from "vitest";
import {
  ASK_QUESTION,
  defaultScript,
  FAILED_TURN,
  type MockOpenCode,
  SIMPLE_REPLY,
  SUBAGENT_RUN,
  startMockOpenCode,
  TOOL_THEN_REPLY,
} from "../../src/mock/index.js";
import {
  inboxUserSchema,
  type NativeEvent,
  nativeEventSchema,
  nativeFormSchema,
  nativeMessageSchema,
  sessionInfoSchema,
} from "../../src/opencode/shapes.js";

// --- helpers -----------------------------------------------------------------

const openedMocks: MockOpenCode[] = [];

async function start(options: Parameters<typeof startMockOpenCode>[0] = {}): Promise<MockOpenCode> {
  const mock = await startMockOpenCode(options);
  openedMocks.push(mock);
  return mock;
}

afterEach(async () => {
  const mocks = openedMocks.splice(0);
  for (const mock of mocks) await mock.close();
});

function authHeader(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
}

type ApiResponse = { status: number; body: unknown };

async function api(
  mock: MockOpenCode,
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResponse> {
  const res = await fetch(`${mock.url}${path}`, {
    method,
    headers: {
      authorization: authHeader(mock.password),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text.length === 0 ? undefined : JSON.parse(text) };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  return value as unknown[];
}

async function controlCall(mock: MockOpenCode, method: string, args: unknown): Promise<unknown> {
  const res = await fetch(`${mock.url}/__control/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args ?? {}),
  });
  expect(res.status, `control ${method}`).toBe(200);
  return asRecord(await res.json()).result;
}

function controlSession(mock: MockOpenCode, id: string) {
  const session = mock.control.session(id);
  if (session === undefined) throw new Error(`mock session ${id} not found`);
  return session;
}

async function eventually(check: () => Promise<void> | void, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

// A minimal SSE client matching the real client contract: collect `data:`
// frames (each parsed with nativeEventSchema) and heartbeat comments.
class EventStream {
  readonly frames: NativeEvent[] = [];
  readonly comments: string[] = [];
  private readonly controller = new AbortController();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private buffer = "";
  private pending: {
    match: (event: NativeEvent) => boolean;
    resolve: (event: NativeEvent) => void;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  private pump: Promise<void> = Promise.resolve();

  static async open(mock: MockOpenCode, types?: string[]): Promise<EventStream> {
    const stream = new EventStream();
    const query =
      types === undefined || types.length === 0
        ? ""
        : `?${types.map((type) => `types=${encodeURIComponent(type)}`).join("&")}`;
    const res = await fetch(`${mock.url}/api/event${query}`, {
      headers: { authorization: authHeader(mock.password) },
      signal: stream.controller.signal,
    });
    if (res.status !== 200 || res.body === null)
      throw new Error(`event stream failed with status ${res.status}`);
    stream.reader = res.body.getReader();
    stream.pump = stream.readLoop();
    stream.pump.catch(() => {});
    await stream.waitFor("server.connected");
    return stream;
  }

  private async readLoop(): Promise<void> {
    const decoder = new TextDecoder();
    for (;;) {
      const reader = this.reader;
      if (reader === null) return;
      const { done, value } = await reader.read();
      if (done) return;
      this.buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const boundary = this.buffer.indexOf("\n\n");
        if (boundary < 0) break;
        const frame = this.buffer.slice(0, boundary);
        this.buffer = this.buffer.slice(boundary + 2);
        this.handleFrame(frame);
      }
    }
  }

  private handleFrame(frame: string): void {
    for (const line of frame.split("\n")) {
      if (line.startsWith(":")) {
        this.comments.push(line.slice(1).trim());
      } else if (line.startsWith("data: ")) {
        const event = nativeEventSchema.parse(JSON.parse(line.slice("data: ".length)));
        this.frames.push(event);
        this.notify(event);
      }
    }
  }

  async waitFor(
    type: string,
    predicate?: (event: NativeEvent) => boolean,
    timeoutMs = 3000,
  ): Promise<NativeEvent> {
    const match = (event: NativeEvent): boolean =>
      event.type === type && (predicate === undefined || predicate(event) === true);
    const existing = this.frames.find(match);
    if (existing !== undefined) return existing;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `timed out waiting for ${type}; saw ${this.frames.map((f) => f.type).join(", ")}`,
          ),
        );
      }, timeoutMs);
      this.pending.push({ match, resolve, timer });
    });
  }

  private notify(event: NativeEvent): void {
    this.pending = this.pending.filter((entry) => {
      if (!entry.match(event)) return true;
      clearTimeout(entry.timer);
      entry.resolve(event);
      return false;
    });
  }

  async close(): Promise<void> {
    this.controller.abort();
    try {
      await this.pump;
    } catch {
      // aborted on purpose
    }
  }
}

// Exact payload shapes for every event type the mock can emit, taken from
// docs/implementation/opencode-2.6.7.openapi.json (data.required and the
// Event.*.data property lists). snapshot on step.started and content on
// tool.failed are optional in the recorded schema but the mock always
// emits them, so they are part of the expected set.
const EVENT_SHAPES: Record<string, { data: string[]; durable: boolean; location: boolean }> = {
  "server.connected": { data: ["stream"], durable: false, location: false },
  "session.created": {
    data: ["location", "projectID", "sessionID", "slug", "version"],
    durable: true,
    location: true,
  },
  "session.renamed": { data: ["sessionID", "title"], durable: true, location: true },
  "session.deleted": { data: ["sessionID"], durable: true, location: true },
  "session.archived": { data: ["sessionID"], durable: true, location: true },
  "session.unarchived": { data: ["sessionID"], durable: true, location: true },
  "session.execution.started": { data: ["sessionID"], durable: true, location: true },
  "session.execution.succeeded": { data: ["sessionID"], durable: true, location: true },
  "session.execution.failed": { data: ["error", "sessionID"], durable: true, location: true },
  "session.execution.interrupted": { data: ["reason", "sessionID"], durable: true, location: true },
  "session.idle": { data: ["sessionID"], durable: false, location: true },
  "session.inbox.enqueued": {
    data: ["inboxID", "item", "sessionID"],
    durable: true,
    location: true,
  },
  "session.inbox.delivered": { data: ["inboxID", "sessionID"], durable: true, location: true },
  "session.step.started": {
    data: ["agent", "assistantMessageID", "model", "sessionID", "snapshot", "started"],
    durable: true,
    location: true,
  },
  "session.step.ended": {
    data: ["assistantMessageID", "cost", "finish", "sessionID", "tokens"],
    durable: true,
    location: true,
  },
  "session.text.started": {
    data: ["assistantMessageID", "ordinal", "sessionID"],
    durable: true,
    location: true,
  },
  "session.text.delta": {
    data: ["assistantMessageID", "delta", "ordinal", "sessionID"],
    durable: false,
    location: true,
  },
  "session.text.ended": {
    data: ["assistantMessageID", "ordinal", "sessionID", "text"],
    durable: true,
    location: true,
  },
  // `native` is optional in the recorded schema of reasoning.started and
  // reasoning.ended. The mock has no provider record to carry, so it emits
  // the required keys only.
  "session.reasoning.started": {
    data: ["assistantMessageID", "ordinal", "sessionID"],
    durable: true,
    location: true,
  },
  "session.reasoning.delta": {
    data: ["assistantMessageID", "delta", "ordinal", "sessionID"],
    durable: false,
    location: true,
  },
  "session.reasoning.ended": {
    data: ["assistantMessageID", "ordinal", "sessionID", "text"],
    durable: true,
    location: true,
  },
  "session.tool.called": {
    data: ["assistantMessageID", "executed", "id", "input", "sessionID"],
    durable: true,
    location: true,
  },
  "session.tool.success": {
    data: ["assistantMessageID", "content", "executed", "id", "sessionID"],
    durable: true,
    location: true,
  },
  "session.tool.failed": {
    data: ["assistantMessageID", "content", "error", "executed", "id", "sessionID"],
    durable: true,
    location: true,
  },
  "form.created": { data: ["form"], durable: false, location: true },
  "form.replied": { data: ["answer", "id", "sessionID"], durable: false, location: true },
  "form.cancelled": { data: ["id", "sessionID"], durable: false, location: true },
  "filesystem.changed": { data: ["event", "file"], durable: false, location: true },
};

function sortedKeys(value: unknown): string[] {
  return Object.keys(asRecord(value)).sort();
}

// Asserts every captured frame against the recorded shapes: envelope keys,
// exact data key set, durable presence/absence with the recorded version (1,
// or 2 for tool results and session deletion), and the session directory
// location.
const DURABLE_VERSION_2: ReadonlySet<string> = new Set([
  "session.tool.success",
  "session.tool.failed",
  "session.deleted",
]);

function checkFrames(frames: NativeEvent[]): void {
  const seen = new Map<string, NativeEvent>();
  for (const frame of frames) {
    if (seen.has(frame.type)) continue;
    seen.set(frame.type, frame);
  }
  for (const [type, frame] of seen) {
    const shape = EVENT_SHAPES[type];
    expect(shape, `no recorded shape for emitted event ${type}`).toBeDefined();
    if (shape === undefined) continue;
    expect(sortedKeys(frame.data), `data keys of ${type}`).toEqual([...shape.data].sort());
    if (shape.location) {
      expect(typeof asRecord(frame.location).directory, `location of ${type}`).toBe("string");
    } else {
      expect(frame.location, `${type} must not carry a location`).toBeUndefined();
    }
    if (frame.type === "server.connected") {
      expect(frame.created, `server.connected carries no created timestamp`).toBeUndefined();
    } else {
      expect(typeof frame.created, `created on ${type}`).toBe("number");
    }
    if (shape.durable) {
      expect(sortedKeys(frame.durable), `durable keys of ${type}`).toEqual([
        "aggregateID",
        "seq",
        "version",
      ]);
      const durable = asRecord(frame.durable);
      expect(durable.version, `durable.version of ${type}`).toBe(
        DURABLE_VERSION_2.has(type) ? 2 : 1,
      );
      expect(typeof durable.seq, `durable.seq of ${type}`).toBe("number");
      const sessionID = asRecord(frame.data).sessionID;
      if (typeof sessionID === "string")
        expect(durable.aggregateID, `durable aggregate of ${type}`).toBe(sessionID);
    } else {
      expect(frame.durable, `${type} must not carry durable`).toBeUndefined();
    }
  }
  const enqueued = seen.get("session.inbox.enqueued");
  if (enqueued !== undefined) {
    // Session.Inbox.Item is exactly { type, payload, delivery }.
    const item = asRecord(asRecord(enqueued.data).item);
    expect(sortedKeys(item)).toEqual(["delivery", "payload", "type"]);
    expect(item.delivery === "steer" || item.delivery === "queue").toBe(true);
  }
}

// --- tests ---------------------------------------------------------------------

test("rejects requests without valid Basic auth and serves /api/info", async () => {
  const mock = await start();
  const noAuth = await fetch(`${mock.url}/api/info`);
  expect(noAuth.status).toBe(401);
  expect(asRecord(await noAuth.json())).toMatchObject({ _tag: "UnauthorizedError" });
  const wrongAuth = await fetch(`${mock.url}/api/info`, {
    headers: { authorization: authHeader("wrong") },
  });
  expect(wrongAuth.status).toBe(401);
  const good = await api(mock, "GET", "/api/info");
  expect(good.status).toBe(200);
  expect(asRecord(good.body)).toMatchObject({ version: "mock-2.6.7" });
});

test("model catalog honors the ready flag and the models option", async () => {
  const mock = await start();
  expect(defaultScript()).toEqual(SIMPLE_REPLY);
  expect(mock.control.modelCount()).toBe(3);
  let page = asRecord((await api(mock, "GET", "/api/model")).body);
  expect(asArray(page.data)).toHaveLength(3);
  expect(asArray(page.data)[0]).toMatchObject({ id: "mock/model-0", providerID: "mock" });
  mock.control.setReady(false);
  page = asRecord((await api(mock, "GET", "/api/model")).body);
  expect(asArray(page.data)).toHaveLength(0);
  expect(await controlCall(mock, "modelCount", {})).toBe(0);
  expect(await controlCall(mock, "setReady", { ready: true })).toBeNull();
  page = asRecord((await api(mock, "GET", "/api/model")).body);
  expect(asArray(page.data)).toHaveLength(3);
  const small = await start({ models: 1 });
  expect(asArray(asRecord((await api(small, "GET", "/api/model")).body).data)).toHaveLength(1);
});

test("creates sessions idempotently, validates ids, and resolves locations", async () => {
  const mock = await start();
  const dir = "/tmp/opencode-mock/alpha";
  const created = await api(mock, "POST", "/api/session", {
    id: "ses_fixed",
    location: { directory: dir },
  });
  expect(created.status).toBe(200);
  const info = sessionInfoSchema.parse(asRecord(created.body).data);
  expect(info.id).toBe("ses_fixed");
  const again = await api(mock, "POST", "/api/session", {
    id: "ses_fixed",
    location: { directory: dir },
  });
  expect(asRecord(again.body).data).toEqual(info);
  const bad = await api(mock, "POST", "/api/session", { id: "nope", location: { directory: dir } });
  expect(bad.status).toBe(400);
  expect(asRecord(bad.body)).toMatchObject({ _tag: "InvalidRequestError" });
  const child = await api(mock, "POST", "/api/session", {
    location: { directory: dir },
    parentID: "ses_fixed",
  });
  expect(asRecord(asRecord(child.body).data).parentID).toBe("ses_fixed");
  const roots = await api(
    mock,
    "GET",
    `/api/session?directory=${encodeURIComponent(dir)}&parentID=null`,
  );
  expect(asArray(asRecord(roots.body).data).map((s) => asRecord(s).id)).toEqual(["ses_fixed"]);
  const children = await api(mock, "GET", "/api/session?parentID=ses_fixed");
  expect(asArray(asRecord(children.body).data)).toHaveLength(1);
  const oldestFirst = asArray(
    asRecord(
      (await api(mock, "GET", `/api/session?directory=${encodeURIComponent(dir)}&order=asc`)).body,
    ).data,
  );
  expect(oldestFirst.map((s) => asRecord(s).id)).toEqual([
    "ses_fixed",
    asRecord(oldestFirst[1]).id,
  ]);
  const limited = asArray(
    asRecord(
      (await api(mock, "GET", `/api/session?directory=${encodeURIComponent(dir)}&limit=1`)).body,
    ).data,
  );
  expect(limited).toHaveLength(1);
  const missing = await api(mock, "GET", "/api/session/ses_absent");
  expect(missing.status).toBe(404);
  expect(asRecord(missing.body)).toMatchObject({ _tag: "SessionNotFoundError" });
  const unknownLocation = await api(
    mock,
    "GET",
    `/api/location?location[directory]=${encodeURIComponent("/nowhere")}`,
  );
  expect(unknownLocation.status).toBe(404);
  expect(asRecord(unknownLocation.body)).toMatchObject({ _tag: "LocationNotFoundError" });
  const known = await api(
    mock,
    "GET",
    `/api/location?location[directory]=${encodeURIComponent(dir)}`,
  );
  expect(known.status).toBe(200);
  const project = asRecord(asRecord(known.body).project);
  expect(project.directory).toBe(dir);
  expect(typeof project.id).toBe("string");
});

test("SIMPLE_REPLY streams deltas into the transcript and ends with a succeeded idle record", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_chat",
    location: { directory: "/tmp/opencode-mock/chat" },
  });
  // The event frame arrives on its own socket, one loop turn after the
  // POST response; wait for it, then assert it was emitted exactly once.
  const created = await events.waitFor("session.created");
  await eventually(() =>
    expect(events.frames.filter((e) => e.type === "session.created")).toHaveLength(1),
  );
  expect(created.location).toEqual({ directory: "/tmp/opencode-mock/chat" });
  expect(asRecord(created.data)).toMatchObject({ sessionID: "ses_chat", version: "mock-2.6.7" });

  controlSession(mock, "ses_chat").script(SIMPLE_REPLY);
  const prompt = await api(mock, "POST", "/api/session/ses_chat/prompt", {
    text: "hello",
    delivery: "steer",
  });
  expect(prompt.status).toBe(200);
  const item = inboxUserSchema.parse(asRecord(prompt.body).data);
  expect(item.payload.text).toBe("hello");
  await events.waitFor("session.idle");

  const page = await api(mock, "GET", "/api/session/ses_chat/message?order=asc");
  const messages = asArray(asRecord(page.body).data);
  expect(messages).toHaveLength(3);
  expect(messages[0]).toMatchObject({ type: "user", text: "hello", id: item.id });
  const assistant = asRecord(messages[1]);
  expect(assistant.type).toBe("assistant");
  expect(assistant.finish).toBe("stop");
  expect(typeof asRecord(assistant.time).completed).toBe("number");
  const content = asArray(assistant.content);
  expect(content.map((part) => asRecord(part).text).join("")).toBe(
    "Mock reply from the scripted turn.",
  );
  expect(messages[2]).toMatchObject({ type: "idle", outcome: "succeeded" });
  for (const message of messages) nativeMessageSchema.parse(message);
  for (const frame of events.frames) nativeEventSchema.parse(frame);

  const deltas = events.frames.filter(
    (e) => e.type === "session.text.delta" && asRecord(e.data).assistantMessageID === assistant.id,
  );
  expect(deltas.length).toBeGreaterThan(0);
  expect(deltas.map((e) => asRecord(e.data).delta).join("")).toBe(
    "Mock reply from the scripted turn.",
  );

  const newestFirst = await api(mock, "GET", "/api/session/ses_chat/message");
  expect(asArray(asRecord(newestFirst.body).data)[0]).toMatchObject({ type: "idle" });
  checkFrames(events.frames);
  await events.close();
});

test("a reasoning step streams reasoning events and stores the part with its times", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_reason",
    location: { directory: "/tmp/opencode-mock/reason" },
  });
  controlSession(mock, "ses_reason").script([
    { type: "reasoning", text: "Weigh the options.", chunkSize: 6, delayMs: 5 },
    { type: "text", text: "Done." },
  ]);
  await api(mock, "POST", "/api/session/ses_reason/prompt", { text: "think", delivery: "steer" });
  await events.waitFor("session.idle", (e) => asRecord(e.data).sessionID === "ses_reason");

  const page = await api(mock, "GET", "/api/session/ses_reason/message?order=asc");
  const stored = asArray(asRecord(page.body).data)
    .map(asRecord)
    .find((message) => message.type === "assistant");
  nativeMessageSchema.parse(stored);
  const content = asArray(stored?.content).map(asRecord);
  expect(content.map((part) => part.type)).toEqual(["reasoning", "text"]);
  const part = asRecord(content[0]);
  expect(part.text).toBe("Weigh the options.");
  const time = asRecord(part.time);
  expect(typeof time.created).toBe("number");
  expect(typeof time.completed).toBe("number");
  expect(time.completed as number).toBeGreaterThanOrEqual(time.created as number);

  const own = (type: string): NativeEvent[] =>
    events.frames.filter(
      (e) => e.type === type && asRecord(e.data).assistantMessageID === stored?.id,
    );
  expect(own("session.reasoning.started")).toHaveLength(1);
  expect(own("session.reasoning.ended")).toHaveLength(1);
  expect(
    own("session.reasoning.delta")
      .map((e) => asRecord(e.data).delta)
      .join(""),
  ).toBe("Weigh the options.");
  const ordinals = new Set(
    ["session.reasoning.started", "session.reasoning.delta", "session.reasoning.ended"].flatMap(
      (type) => own(type).map((e) => asRecord(e.data).ordinal),
    ),
  );
  expect([...ordinals]).toEqual([0]);
  checkFrames(events.frames);
  await events.close();
});

test("serves one stored message by id and rejects an unknown message id", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_one_msg",
    location: { directory: "/tmp/opencode-mock/one-message" },
  });
  controlSession(mock, "ses_one_msg").script(SIMPLE_REPLY);
  await api(mock, "POST", "/api/session/ses_one_msg/prompt", { text: "hello" });
  await events.waitFor("session.idle");

  const page = await api(mock, "GET", "/api/session/ses_one_msg/message?order=asc");
  const user = asRecord(asArray(asRecord(page.body).data)[0]);
  const one = await api(mock, "GET", `/api/session/ses_one_msg/message/${String(user.id)}`);
  expect(one.status).toBe(200);
  const message = nativeMessageSchema.parse(asRecord(one.body).data);
  expect(message.id).toBe(user.id);
  expect(message.type).toBe("user");

  const missing = await api(mock, "GET", "/api/session/ses_one_msg/message/msg_doesnotexist");
  expect(missing.status).toBe(404);
  expect(asRecord(missing.body)._tag).toBe("MessageNotFoundError");
  await events.close();
});

test("queues prompts during a turn and delivers them in order afterwards", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_q",
    location: { directory: "/tmp/opencode-mock/queue" },
  });
  controlSession(mock, "ses_q").script([{ type: "wait", ms: 120 }]);
  await api(mock, "POST", "/api/session/ses_q/prompt", { text: "first" });
  await api(mock, "POST", "/api/session/ses_q/prompt", { text: "second", delivery: "queue" });
  const inboxDuring = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_q/inbox")).body).data,
  );
  expect(inboxDuring).toHaveLength(1);
  expect(asRecord(inboxDuring[0]).payload).toMatchObject({ text: "second" });
  const activeDuring = asRecord(
    asRecord((await api(mock, "GET", "/api/session/active")).body).data,
  );
  expect(Object.keys(activeDuring)).toEqual(["ses_q"]);
  await eventually(async () => {
    const page = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_q/message?order=asc")).body).data,
    );
    expect(page.filter((m) => asRecord(m).type === "idle")).toHaveLength(2);
  });
  const inboxAfter = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_q/inbox")).body).data,
  );
  expect(inboxAfter).toHaveLength(0);
  const messages = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_q/message?order=asc")).body).data,
  );
  expect(messages.filter((m) => asRecord(m).type === "user").map((m) => asRecord(m).text)).toEqual([
    "first",
    "second",
  ]);
  const activeAfter = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
  expect(activeAfter).toEqual({});
});

test("repeated prompt ids return the original item and conflict across sessions", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_a",
    location: { directory: "/tmp/opencode-mock/a" },
  });
  await api(mock, "POST", "/api/session", {
    id: "ses_b",
    location: { directory: "/tmp/opencode-mock/b" },
  });
  const first = await api(mock, "POST", "/api/session/ses_a/prompt", {
    id: "msg_dup",
    text: "once",
  });
  const repeat = await api(mock, "POST", "/api/session/ses_a/prompt", {
    id: "msg_dup",
    text: "once",
  });
  expect(asRecord(repeat.body).data).toEqual(asRecord(first.body).data);
  const clash = await api(mock, "POST", "/api/session/ses_b/prompt", {
    id: "msg_dup",
    text: "clash",
  });
  expect(clash.status).toBe(409);
  expect(asRecord(clash.body)).toMatchObject({ _tag: "ConflictError" });
  const badId = await api(mock, "POST", "/api/session/ses_a/prompt", { id: "not-msg", text: "x" });
  expect(badId.status).toBe(400);
});

test("interrupt stops the turn, records interrupted, and keeps queued items", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_i",
    location: { directory: "/tmp/opencode-mock/interrupt" },
  });
  controlSession(mock, "ses_i").script([
    { type: "wait", ms: 250 },
    { type: "text", text: "never" },
  ]);
  await api(mock, "POST", "/api/session/ses_i/prompt", { text: "one" });
  await api(mock, "POST", "/api/session/ses_i/prompt", { text: "two" });
  const stop = await api(mock, "POST", "/api/session/ses_i/interrupt");
  expect(stop.body).toEqual({ interrupted: true });
  const messages = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_i/message?order=asc")).body).data,
  );
  const last = messages.at(-1);
  expect(last).toMatchObject({ type: "idle", outcome: "interrupted" });
  const assistant = messages.at(-2);
  expect(asRecord(assistant).type).toBe("assistant");
  expect(typeof asRecord(asRecord(assistant).time).completed).toBe("number");
  const inbox = asArray(asRecord((await api(mock, "GET", "/api/session/ses_i/inbox")).body).data);
  expect(inbox).toHaveLength(1);
  const active = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
  expect(active).toEqual({});
  const idleStop = await api(mock, "POST", "/api/session/ses_i/interrupt");
  expect(idleStop.body).toEqual({ interrupted: false });
});

test("a form step pauses the turn and a reply resumes it", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_f",
    location: { directory: "/tmp/opencode-mock/form" },
  });
  controlSession(mock, "ses_f").script([
    {
      type: "form",
      title: "Pick one",
      fields: [
        {
          key: "mode",
          type: "string",
          title: "Mode",
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
        },
      ],
    },
    { type: "text", text: "after reply" },
  ]);
  await api(mock, "POST", "/api/session/ses_f/prompt", { text: "ask" });
  let pending: unknown[] = [];
  await eventually(async () => {
    pending = asArray(asRecord((await api(mock, "GET", "/api/session/ses_f/form")).body).data);
    expect(pending).toHaveLength(1);
  });
  const form = nativeFormSchema.parse(pending[0]);
  const activeDuring = asRecord(
    asRecord((await api(mock, "GET", "/api/session/active")).body).data,
  );
  expect(Object.keys(activeDuring)).toEqual(["ses_f"]);
  const wrongForm = await api(mock, "POST", "/api/session/ses_f/form/frm_absent/reply", {
    answer: { mode: "a" },
  });
  expect(wrongForm.status).toBe(404);
  const reply = await api(mock, "POST", `/api/session/ses_f/form/${form.id}/reply`, {
    answer: { mode: "a" },
  });
  expect(reply.status).toBe(204);
  const settled = asArray(asRecord((await api(mock, "GET", "/api/session/ses_f/form")).body).data);
  expect(settled).toHaveLength(0);
  const again = await api(mock, "POST", `/api/session/ses_f/form/${form.id}/reply`, {
    answer: { mode: "b" },
  });
  expect(again.status).toBe(409);
  expect(asRecord(again.body)).toMatchObject({ _tag: "FormAlreadySettledError" });
  await eventually(async () => {
    const page = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_f/message?order=asc")).body).data,
    );
    const texts = page
      .filter((m) => asRecord(m).type === "assistant")
      .flatMap((m) => asArray(asRecord(m).content).map((p) => asRecord(p).text));
    expect(texts.join("")).toContain("after reply");
  });
});

test("ASK_QUESTION emits form.created and form.replied with schema-valid payloads", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_ask",
    location: { directory: "/tmp/opencode-mock/ask" },
  });
  controlSession(mock, "ses_ask").script(ASK_QUESTION);
  await api(mock, "POST", "/api/session/ses_ask/prompt", { text: "question" });
  const created = await events.waitFor("form.created");
  const form = nativeFormSchema.parse(asRecord(created.data).form);
  expect(form.title).toBe("Pick one");
  expect(form.fields.map((field) => field.key)).toEqual(["mode", "count", "confirm", "tags"]);
  const answer = { mode: "a", count: 2, confirm: true, tags: ["x"] };
  const reply = await api(mock, "POST", `/api/session/ses_ask/form/${form.id}/reply`, { answer });
  expect(reply.status).toBe(204);
  const replied = await events.waitFor("form.replied");
  expect(replied.location).toEqual({ directory: "/tmp/opencode-mock/ask" });
  expect(asRecord(replied.data)).toEqual({ id: form.id, sessionID: "ses_ask", answer });
  await events.waitFor("session.idle");
  for (const frame of events.frames) nativeEventSchema.parse(frame);
  checkFrames(events.frames);
  await events.close();
});

test("every emitted event type matches the recorded payload shape", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  const dir = "/tmp/opencode-mock/shapes";
  // session.created
  await api(mock, "POST", "/api/session", { id: "ses_ok", location: { directory: dir } });
  // session.renamed, filesystem.changed
  mock.control.renameSession("ses_ok", "Shape probe");
  mock.control.touchFile(dir, "notes.txt", "add");
  // execution.started, step.started/ended, text.*, tool.called/success/failed,
  // inbox.enqueued/delivered, idle, execution.succeeded
  controlSession(mock, "ses_ok").script(TOOL_THEN_REPLY);
  await api(mock, "POST", "/api/session/ses_ok/prompt", { text: "tools" });
  await events.waitFor("session.idle", (e) => asRecord(e.data).sessionID === "ses_ok");
  // session.execution.failed
  controlSession(mock, "ses_ok").script(FAILED_TURN);
  await api(mock, "POST", "/api/session/ses_ok/prompt", { text: "fail" });
  await eventually(() =>
    expect(
      events.frames.filter(
        (e) => e.type === "session.idle" && asRecord(e.data).sessionID === "ses_ok",
      ),
    ).toHaveLength(2),
  );
  // form.created, form.replied
  await api(mock, "POST", "/api/session", { id: "ses_ask", location: { directory: dir } });
  controlSession(mock, "ses_ask").script(ASK_QUESTION);
  await api(mock, "POST", "/api/session/ses_ask/prompt", { text: "ask" });
  const created = await events.waitFor("form.created");
  const formId = asRecord(asRecord(created.data).form).id;
  const reply = await api(mock, "POST", `/api/session/ses_ask/form/${String(formId)}/reply`, {
    answer: { mode: "a", count: 2, confirm: true, tags: ["x"] },
  });
  expect(reply.status).toBe(204);
  await events.waitFor("form.replied");
  // form.cancelled, session.execution.interrupted
  await api(mock, "POST", "/api/session", { id: "ses_stop", location: { directory: dir } });
  controlSession(mock, "ses_stop").script([
    {
      type: "form",
      title: "Interrupt me",
      fields: [{ key: "a", type: "string", title: "A" }],
    },
    { type: "text", text: "never" },
  ]);
  await api(mock, "POST", "/api/session/ses_stop/prompt", { text: "go" });
  const stopForm = await events.waitFor(
    "form.created",
    (e) => asRecord(e.data).form.sessionID === "ses_stop",
  );
  const cancelled = await api(
    mock,
    "DELETE",
    `/api/session/ses_stop/form/${String(asRecord(stopForm.data).form.id)}`,
  );
  expect(cancelled.status).toBe(204);
  const stopped = await api(mock, "POST", "/api/session/ses_stop/interrupt");
  expect(stopped.body).toEqual({ interrupted: true });
  await events.waitFor("session.execution.interrupted");
  // session.reasoning.started/delta/ended
  await api(mock, "POST", "/api/session", { id: "ses_think", location: { directory: dir } });
  controlSession(mock, "ses_think").script([
    { type: "reasoning", text: "Weigh the options.", chunkSize: 6, delayMs: 5 },
    { type: "text", text: "Done." },
  ]);
  await api(mock, "POST", "/api/session/ses_think/prompt", { text: "think" });
  await events.waitFor("session.idle", (e) => asRecord(e.data).sessionID === "ses_think");
  // session.archived, session.unarchived
  mock.control.archiveSession("ses_think");
  await events.waitFor("session.archived");
  mock.control.unarchiveSession("ses_think");
  await events.waitFor("session.unarchived");
  // session.deleted
  mock.control.deleteSession("ses_ok");
  await events.waitFor("session.deleted");
  // The capture must cover every event type the mock emits.
  expect([...new Set(events.frames.map((f) => f.type))].sort()).toEqual(
    Object.keys(EVENT_SHAPES).sort(),
  );
  checkFrames(events.frames);
  await events.close();
});

test("TOOL_THEN_REPLY reports tool success and failure in events and the transcript", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_tool",
    location: { directory: "/tmp/opencode-mock/tools" },
  });
  controlSession(mock, "ses_tool").script(TOOL_THEN_REPLY);
  await api(mock, "POST", "/api/session/ses_tool/prompt", { text: "run tools" });
  await events.waitFor("session.tool.success");
  await events.waitFor("session.tool.failed");
  await events.waitFor("session.idle");
  const messages = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_tool/message?order=asc")).body).data,
  );
  const assistant = asRecord(messages.find((m) => asRecord(m).type === "assistant"));
  const tools = asArray(assistant.content).filter((part) => asRecord(part).type === "tool");
  expect(tools).toHaveLength(2);
  expect(tools.map((part) => asRecord(asRecord(part).state).status).sort()).toEqual([
    "completed",
    "error",
  ]);
  for (const message of messages) nativeMessageSchema.parse(message);
  checkFrames(events.frames);
  await events.close();
});

test("FAILED_TURN ends with a failed idle record carrying the error", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_fail",
    location: { directory: "/tmp/opencode-mock/fail" },
  });
  controlSession(mock, "ses_fail").script(FAILED_TURN);
  await api(mock, "POST", "/api/session/ses_fail/prompt", { text: "go" });
  await eventually(async () => {
    const messages = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_fail/message?order=asc")).body).data,
    );
    expect(messages.at(-1)).toMatchObject({
      type: "idle",
      outcome: "failed",
      error: { type: "mock_error", message: "provider free limit reached" },
    });
  });
  expect(controlSession(mock, "ses_fail").outcome).toBe("failed");
});

test("SUBAGENT_RUN creates a child session with parentID excluded from root listings", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  const dir = "/tmp/opencode-mock/subagent";
  await api(mock, "POST", "/api/session", { id: "ses_parent", location: { directory: dir } });
  controlSession(mock, "ses_parent").script(SUBAGENT_RUN);
  await api(mock, "POST", "/api/session/ses_parent/prompt", { text: "delegate" });
  const childCreated = await events.waitFor(
    "session.created",
    (e) => asRecord(e.data).parentID === "ses_parent",
  );
  const childId = asRecord(childCreated.data).sessionID;
  expect(typeof childId).toBe("string");
  await events.waitFor("session.idle", (e) => asRecord(e.data).sessionID === "ses_parent");
  const roots = asArray(
    asRecord(
      (await api(mock, "GET", `/api/session?directory=${encodeURIComponent(dir)}&parentID=null`))
        .body,
    ).data,
  );
  expect(roots.map((s) => asRecord(s).id)).toEqual(["ses_parent"]);
  const children = asArray(
    asRecord((await api(mock, "GET", "/api/session?parentID=ses_parent")).body).data,
  );
  expect(children.map((s) => asRecord(s).id)).toEqual([childId]);
  expect(controlSession(mock, "ses_parent").children).toEqual([childId]);
  const childPage = asArray(
    asRecord((await api(mock, "GET", `/api/session/${String(childId)}/message?order=asc`)).body)
      .data,
  );
  expect(childPage.at(-1)).toMatchObject({ type: "idle", outcome: "succeeded" });
  expect(controlSession(mock, String(childId)).outcome).toBe("succeeded");
  await events.close();
});

test("crash() leaves the assistant message unfinished with no idle record", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_c",
    location: { directory: "/tmp/opencode-mock/crash" },
  });
  controlSession(mock, "ses_c").script([{ type: "wait", ms: 200 }]);
  await api(mock, "POST", "/api/session/ses_c/prompt", { text: "dies mid-turn" });
  controlSession(mock, "ses_c").crash();
  const messages = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_c/message?order=asc")).body).data,
  );
  expect(messages.some((m) => asRecord(m).type === "idle")).toBe(false);
  const assistant = asRecord(messages.find((m) => asRecord(m).type === "assistant"));
  expect(asRecord(assistant.time).completed).toBeUndefined();
  const active = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
  expect(active).toEqual({});
  expect(controlSession(mock, "ses_c").outcome).toBeNull();
});

test("failNext fails the next matching request or drops the connection", async () => {
  const mock = await start();
  mock.control.failNext({ method: "GET", pathPart: "/api/session" }, { status: 409 });
  const failed = await api(mock, "GET", "/api/session");
  expect(failed.status).toBe(409);
  expect(asRecord(failed.body)).toMatchObject({ _tag: "InjectedError" });
  const after = await api(mock, "GET", "/api/session");
  expect(after.status).toBe(200);
  mock.control.failNext({ method: "GET", pathPart: "/api/model" }, { drop: true });
  await expect(api(mock, "GET", "/api/model")).rejects.toThrow();
});

test("renameSession emits session.renamed and search matches titles", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_r",
    location: { directory: "/tmp/opencode-mock/rename" },
  });
  mock.control.renameSession("ses_r", "Renamed probe");
  const renamed = await events.waitFor("session.renamed");
  expect(asRecord(renamed.data)).toEqual({ sessionID: "ses_r", title: "Renamed probe" });
  await eventually(async () => {
    const hit = asArray(
      asRecord((await api(mock, "GET", "/api/session?search=renamed")).body).data,
    );
    expect(hit.map((s) => asRecord(s).id)).toContain("ses_r");
  });
  const miss = asArray(asRecord((await api(mock, "GET", "/api/session?search=alpha")).body).data);
  expect(miss.map((s) => asRecord(s).id)).not.toContain("ses_r");
  await events.close();
});

test("openStreams counts event subscribers", async () => {
  const mock = await start();
  expect(mock.control.openStreams()).toBe(0);
  const first = await EventStream.open(mock);
  const second = await EventStream.open(mock);
  expect(mock.control.openStreams()).toBe(2);
  await first.close();
  await eventually(() => expect(mock.control.openStreams()).toBe(1));
  await second.close();
  await eventually(() => expect(mock.control.openStreams()).toBe(0));
});

test("the types filter selects which events are delivered", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_t",
    location: { directory: "/tmp/opencode-mock/filter" },
  });
  const events = await EventStream.open(mock, ["session.renamed"]);
  mock.control.renameSession("ses_t", "First");
  mock.control.renameSession("ses_t", "Second");
  mock.control.touchFile("/tmp/opencode-mock/filter", "notes.txt", "add");
  await eventually(() =>
    expect(events.frames.filter((e) => e.type === "session.renamed")).toHaveLength(2),
  );
  expect(
    events.frames.every((e) => e.type === "server.connected" || e.type === "session.renamed"),
  ).toBe(true);
  await events.close();
});

test("heartbeat comments arrive on the configured interval", async () => {
  const mock = await start({ heartbeatMs: 40 });
  const events = await EventStream.open(mock);
  await eventually(() => expect(events.comments.length).toBeGreaterThan(0));
  expect(events.comments.every((comment) => comment === "heartbeat")).toBe(true);
  await events.close();
});

test("touchFile emits filesystem.changed with the directory location", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  mock.control.touchFile("/tmp/opencode-mock/files", "docs/report.md", "change");
  const event = await events.waitFor("filesystem.changed");
  expect(event.location).toEqual({ directory: "/tmp/opencode-mock/files" });
  expect(asRecord(event.data)).toEqual({ file: "docs/report.md", event: "change" });
  await events.close();
});

test("deleteSession removes the session and emits session.deleted", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_d",
    location: { directory: "/tmp/opencode-mock/delete" },
  });
  mock.control.deleteSession("ses_d");
  const deleted = await events.waitFor("session.deleted");
  expect(asRecord(deleted.data)).toEqual({ sessionID: "ses_d" });
  const gone = await api(mock, "GET", "/api/session/ses_d");
  expect(gone.status).toBe(404);
  const list = asArray(asRecord((await api(mock, "GET", "/api/session")).body).data);
  expect(list.map((s) => asRecord(s).id)).not.toContain("ses_d");
  await events.close();
});

test("archive state filters session lists and emits session.archived/unarchived", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  const dir = "/tmp/opencode-mock/archive";
  await api(mock, "POST", "/api/session", {
    id: "ses_actv0001",
    location: { directory: dir },
  });
  await api(mock, "POST", "/api/session", {
    id: "ses_arco0001",
    location: { directory: dir },
  });
  mock.control.renameSession("ses_actv0001", "Active note");
  mock.control.renameSession("ses_arco0001", "Archived note");

  mock.control.archiveSession("ses_arco0001");
  const archivedEvent = await events.waitFor("session.archived");
  expect(asRecord(archivedEvent.data)).toEqual({ sessionID: "ses_arco0001" });
  const archivedInfo = sessionInfoSchema.parse(
    asRecord((await api(mock, "GET", "/api/session/ses_arco0001")).body).data,
  );
  expect(typeof archivedInfo.time.archived).toBe("number");

  const listed = async (query: string): Promise<string[]> =>
    asArray(
      asRecord(
        (await api(mock, "GET", `/api/session?directory=${encodeURIComponent(dir)}${query}`)).body,
      ).data,
    ).map((session) => String(asRecord(session).id));
  expect(await listed("")).toEqual(["ses_arco0001", "ses_actv0001"]);
  expect(await listed("&archived=false")).toEqual(["ses_actv0001"]);
  expect(await listed("&archived=true")).toEqual(["ses_arco0001"]);
  expect(await listed("&archived=false&search=Archived")).toEqual([]);
  const invalid = await api(mock, "GET", "/api/session?archived=maybe");
  expect(invalid.status).toBe(400);
  expect(asRecord(invalid.body)).toMatchObject({ _tag: "InvalidRequestError" });

  mock.control.unarchiveSession("ses_arco0001");
  const unarchivedEvent = await events.waitFor("session.unarchived");
  expect(asRecord(unarchivedEvent.data)).toEqual({ sessionID: "ses_arco0001" });
  const unarchivedInfo = sessionInfoSchema.parse(
    asRecord((await api(mock, "GET", "/api/session/ses_arco0001")).body).data,
  );
  expect(unarchivedInfo.time.archived).toBeUndefined();
  expect(await listed("&archived=false")).toEqual(["ses_arco0001", "ses_actv0001"]);

  // The same transitions are available over the control surface.
  expect(await controlCall(mock, "archiveSession", { id: "ses_actv0001" })).toBeNull();
  await events.waitFor(
    "session.archived",
    (event) => asRecord(event.data).sessionID === "ses_actv0001",
  );
  expect(await listed("&archived=false")).toEqual(["ses_arco0001"]);
  expect(await controlCall(mock, "unarchiveSession", { id: "ses_actv0001" })).toBeNull();
  await events.waitFor(
    "session.unarchived",
    (event) => asRecord(event.data).sessionID === "ses_actv0001",
  );
  expect(await listed("&archived=false")).toEqual(["ses_arco0001", "ses_actv0001"]);

  checkFrames(events.frames);
  await events.close();
});

test("setBehavior replaces scripted execution until the behavior resolves", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_b",
    location: { directory: "/tmp/opencode-mock/behavior" },
  });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  mock.control.setBehavior("ses_b", async (sessionId) => {
    expect(sessionId).toBe("ses_b");
    await gate;
  });
  await api(mock, "POST", "/api/session/ses_b/prompt", { text: "hang" });
  await eventually(async () => {
    const active = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
    expect(Object.keys(active)).toEqual(["ses_b"]);
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const stillActive = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
  expect(Object.keys(stillActive)).toEqual(["ses_b"]);
  release();
  await eventually(async () => {
    const messages = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_b/message?order=asc")).body).data,
    );
    expect(messages.at(-1)).toMatchObject({ type: "idle", outcome: "succeeded" });
  });
});

test("addMessage and addForm seed state that is visible and answerable over HTTP", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_seed",
    location: { directory: "/tmp/opencode-mock/seed" },
  });
  const session = controlSession(mock, "ses_seed");
  session.addMessage({
    id: "msg_manual",
    type: "user",
    time: { created: Date.now() },
    text: "seeded",
  });
  session.addForm({
    id: "frm_manual",
    sessionID: "ses_seed",
    title: "Seeded question",
    fields: [{ key: "answer", type: "string", title: "Answer" }],
  });
  const messages = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_seed/message?order=asc")).body).data,
  );
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ id: "msg_manual", text: "seeded" });
  nativeMessageSchema.parse(messages[0]);
  const forms = asArray(asRecord((await api(mock, "GET", "/api/session/ses_seed/form")).body).data);
  expect(forms).toHaveLength(1);
  expect(nativeFormSchema.parse(forms[0]).id).toBe("frm_manual");
  const reply = await api(mock, "POST", "/api/session/ses_seed/form/frm_manual/reply", {
    answer: { answer: "x" },
  });
  expect(reply.status).toBe(204);
});

test("finish() ends a running turn with the given outcome", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_fin",
    location: { directory: "/tmp/opencode-mock/finish" },
  });
  controlSession(mock, "ses_fin").script([{ type: "wait", ms: 200 }]);
  await api(mock, "POST", "/api/session/ses_fin/prompt", { text: "go" });
  controlSession(mock, "ses_fin").finish("failed", "cut short");
  const messages = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_fin/message?order=asc")).body).data,
  );
  expect(messages.at(-1)).toMatchObject({
    type: "idle",
    outcome: "failed",
    error: { type: "mock_error", message: "cut short" },
  });
  const active = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
  expect(active).toEqual({});
});

test("control methods work over HTTP without auth", async () => {
  const mock = await start();
  const seeded = asRecord(
    await controlCall(mock, "seed", {
      id: "ses_http",
      directory: "/tmp/opencode-mock/http",
      title: "HTTP seed",
    }),
  );
  expect(seeded.id).toBe("ses_http");
  expect(await controlCall(mock, "session", { id: "ses_absent" })).toBeNull();
  expect(
    await controlCall(mock, "script", { sessionId: "ses_http", scenario: "SIMPLE_REPLY" }),
  ).toBeNull();
  const prompt = await api(mock, "POST", "/api/session/ses_http/prompt", { text: "go" });
  expect(prompt.status).toBe(200);
  await eventually(async () => {
    const page = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_http/message")).body).data,
    );
    expect(page.some((m) => asRecord(m).type === "idle")).toBe(true);
  });
  const snapshot = asRecord(await controlCall(mock, "session", { id: "ses_http" }));
  expect(snapshot.id).toBe("ses_http");
  expect(asArray(snapshot.messages)).toHaveLength(3);
  const requests = asArray(await controlCall(mock, "requests", {}));
  expect(
    requests.some(
      (r) =>
        asRecord(r).method === "POST" &&
        String(asRecord(r).path).includes("/api/session/ses_http/prompt"),
    ),
  ).toBe(true);
  await controlCall(mock, "renameSession", { id: "ses_http", title: "Renamed over HTTP" });
  const hit = asArray(
    asRecord(
      (await api(mock, "GET", `/api/session?search=${encodeURIComponent("renamed over")}`)).body,
    ).data,
  );
  expect(hit.map((s) => asRecord(s).id)).toContain("ses_http");
  await controlCall(mock, "touchFile", {
    directory: "/tmp/opencode-mock/http",
    file: "a.txt",
    event: "add",
  });
  await controlCall(mock, "failNext", {
    match: { method: "GET", pathPart: "/api/info" },
    failure: { status: 500 },
  });
  const failed = await api(mock, "GET", "/api/info");
  expect(failed.status).toBe(500);
  await controlCall(mock, "seed", { id: "ses_steps", directory: "/tmp/opencode-mock/steps" });
  await controlCall(mock, "script", {
    sessionId: "ses_steps",
    steps: [{ type: "text", text: "steps over http" }],
  });
  await api(mock, "POST", "/api/session/ses_steps/prompt", { text: "go" });
  await eventually(async () => {
    const page = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_steps/message?order=asc")).body).data,
    );
    const texts = page
      .filter((m) => asRecord(m).type === "assistant")
      .flatMap((m) => asArray(asRecord(m).content).map((p) => asRecord(p).text));
    expect(texts.join("")).toBe("steps over http");
  });
  await controlCall(mock, "deleteSession", { id: "ses_steps" });
  expect((await api(mock, "GET", "/api/session/ses_steps")).status).toBe(404);
  const unknown = await fetch(`${mock.url}/__control/nope`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(unknown.status).toBe(404);
  const errorCall = await fetch(`${mock.url}/__control/deleteSession`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "ses_absent" }),
  });
  expect(errorCall.status).toBe(500);
});

test("steer delivery lands at the next step boundary inside the same turn", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_steer",
    location: { directory: "/tmp/opencode-mock/steer" },
  });
  controlSession(mock, "ses_steer").script([
    { type: "text", text: "before" },
    { type: "wait", ms: 150 },
    { type: "text", text: "after" },
  ]);
  await api(mock, "POST", "/api/session/ses_steer/prompt", { text: "first" });
  await new Promise((resolve) => setTimeout(resolve, 40)); // park inside the wait step
  const second = await api(mock, "POST", "/api/session/ses_steer/prompt", { text: "second" });
  expect(second.status).toBe(200);
  // steer is the default delivery when the prompt omits it
  expect(asRecord(asRecord(second.body).data).delivery).toBe("steer");
  await events.waitFor("session.idle");
  const messages = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_steer/message?order=asc")).body).data,
  );
  // the whole turn produces exactly one idle record
  expect(messages.filter((m) => asRecord(m).type === "idle")).toHaveLength(1);
  // the steered user message sits between the two assistant messages
  expect(messages.map((m) => asRecord(m).type)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "idle",
  ]);
  const firstAssistant = asRecord(messages[1]);
  expect(firstAssistant.finish).toBe("tool-calls");
  expect(typeof asRecord(firstAssistant.time).completed).toBe("number");
  expect(messages[2]).toMatchObject({ type: "user", text: "second" });
  const secondAssistant = asRecord(messages[3]);
  expect(
    asArray(secondAssistant.content)
      .map((part) => asRecord(part).text)
      .join(""),
  ).toBe("after");
  // inbox.delivered for the steered item is emitted before session.idle
  const steeredId = asRecord(asRecord(second.body).data).id;
  const deliveredIndex = events.frames.findIndex(
    (e) => e.type === "session.inbox.delivered" && asRecord(e.data).inboxID === steeredId,
  );
  const idleIndex = events.frames.findIndex((e) => e.type === "session.idle");
  expect(deliveredIndex).toBeGreaterThan(-1);
  expect(deliveredIndex).toBeLessThan(idleIndex);
  checkFrames(events.frames);
  await events.close();
});

test("queue delivery waits for the idle record and starts a second turn", async () => {
  const mock = await start();
  const events = await EventStream.open(mock);
  await api(mock, "POST", "/api/session", {
    id: "ses_q2",
    location: { directory: "/tmp/opencode-mock/queue2" },
  });
  controlSession(mock, "ses_q2").script([
    { type: "text", text: "before" },
    { type: "wait", ms: 150 },
    { type: "text", text: "after" },
  ]);
  await api(mock, "POST", "/api/session/ses_q2/prompt", { text: "first" });
  await new Promise((resolve) => setTimeout(resolve, 40)); // park inside the wait step
  const second = await api(mock, "POST", "/api/session/ses_q2/prompt", {
    text: "second",
    delivery: "queue",
  });
  expect(asRecord(asRecord(second.body).data).delivery).toBe("queue");
  const queuedId = asRecord(asRecord(second.body).data).id;
  // the queued item is still in the inbox while the turn is running
  const inboxDuring = asArray(
    asRecord((await api(mock, "GET", "/api/session/ses_q2/inbox")).body).data,
  );
  expect(inboxDuring).toHaveLength(1);
  await events.waitFor("session.idle");
  // the queued item is delivered only after the first idle record
  const firstIdleIndex = events.frames.findIndex((e) => e.type === "session.idle");
  const deliveredIndex = events.frames.findIndex(
    (e) => e.type === "session.inbox.delivered" && asRecord(e.data).inboxID === queuedId,
  );
  expect(deliveredIndex).toBeGreaterThan(firstIdleIndex);
  await eventually(async () => {
    const messages = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_q2/message?order=asc")).body).data,
    );
    expect(messages.filter((m) => asRecord(m).type === "idle")).toHaveLength(2);
    expect(messages.map((m) => asRecord(m).type)).toEqual([
      "user",
      "assistant",
      "idle",
      "user",
      "assistant",
      "idle",
    ]);
  });
  checkFrames(events.frames);
  await events.close();
});

test("finish() lets the next queued turn run to completion", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_fin2",
    location: { directory: "/tmp/opencode-mock/fin2" },
  });
  controlSession(mock, "ses_fin2").script([{ type: "wait", ms: 400 }]);
  await api(mock, "POST", "/api/session/ses_fin2/prompt", { text: "first" });
  await api(mock, "POST", "/api/session/ses_fin2/prompt", { text: "second", delivery: "queue" });
  controlSession(mock, "ses_fin2").finish("succeeded");
  await eventually(async () => {
    const messages = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_fin2/message?order=asc")).body).data,
    );
    const idles = messages.filter((m) => asRecord(m).type === "idle");
    expect(idles).toHaveLength(2);
    for (const idle of idles) expect(asRecord(idle).outcome).toBe("succeeded");
    const assistants = messages.filter((m) => asRecord(m).type === "assistant");
    expect(assistants).toHaveLength(2);
    for (const assistant of assistants) {
      expect(typeof asRecord(asRecord(assistant).time).completed).toBe("number");
    }
  });
  const active = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
  expect(active).toEqual({});
});

test("setBehavior works over HTTP with the durationMs form", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_hang",
    location: { directory: "/tmp/opencode-mock/hang" },
  });
  expect(
    await controlCall(mock, "setBehavior", { sessionId: "ses_hang", durationMs: 120 }),
  ).toBeNull();
  await api(mock, "POST", "/api/session/ses_hang/prompt", { text: "delayed" });
  // the turn is running during the behavior window
  await eventually(async () => {
    const active = asRecord(asRecord((await api(mock, "GET", "/api/session/active")).body).data);
    expect(Object.keys(active)).toEqual(["ses_hang"]);
  });
  // and resolves to a succeeded turn afterwards
  await eventually(async () => {
    const messages = asArray(
      asRecord((await api(mock, "GET", "/api/session/ses_hang/message?order=asc")).body).data,
    );
    expect(messages.at(-1)).toMatchObject({ type: "idle", outcome: "succeeded" });
  });
});

test("generated session and message ids satisfy the contract patterns", async () => {
  const mock = await start();
  // No id passed: the mock generates one, exactly like the real server, and
  // it must parse with the contract's pattern so the backend can pass ids
  // through verbatim.
  const seeded = mock.control.seed({ directory: "/tmp/opencode-mock/gen" });
  expect(SESSION_ID.parse(seeded.id)).toBe(seeded.id);
  const posted = await api(mock, "POST", `/api/session/${seeded.id}/prompt`, { text: "hello" });
  expect(posted.status).toBe(200);
  const inbox = inboxUserSchema.parse(asRecord(posted.body).data);
  expect(MESSAGE_ID.parse(inbox.id)).toBe(inbox.id);
});

// --- message paging, as the pinned 2.6.7 server answers it ---------------------

/** Seeds one session with `count` user messages whose times ascend with n. */
function seedOrderedMessages(
  session: ReturnType<typeof controlSession>,
  count: number,
  prefix: string,
): void {
  // Insert out of time order: the route must order by `time.created`, not by
  // the order the messages arrived in.
  const times = Array.from({ length: count }, (_, index) => 5_000 + index);
  for (const created of [...times].reverse()) {
    const n = created - 5_000 + 1;
    session.addMessage({
      id: `msg_${prefix}${String(n).padStart(4, "0")}`,
      type: "user",
      time: { created },
      text: `stored message ${n}`,
    });
  }
}

test("a message list comes in pages of 50 by default and 200 at most", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_page0001",
    location: { directory: "/tmp/opencode-mock/pages" },
  });
  seedOrderedMessages(controlSession(mock, "ses_page0001"), 230, "page");
  const route = "/api/session/ses_page0001/message";

  const first = await api(mock, "GET", `${route}?order=asc`);
  expect(first.status).toBe(200);
  const data = asArray(asRecord(first.body).data);
  expect(data).toHaveLength(50);
  expect(data[0]).toMatchObject({ id: "msg_page0001", text: "stored message 1" });
  expect(data[49]).toMatchObject({ id: "msg_page0050" });
  const cursor = asRecord(asRecord(first.body).cursor);
  expect(typeof cursor.previous).toBe("string");
  expect(typeof cursor.next).toBe("string");
  expect(cursor.next as string).not.toBe("");

  const full = await api(mock, "GET", `${route}?order=asc&limit=200`);
  expect(full.status).toBe(200);
  expect(asArray(asRecord(full.body).data)).toHaveLength(200);

  const over = await api(mock, "GET", `${route}?order=asc&limit=201`);
  expect(over.status).toBe(400);
  expect(asRecord(over.body)).toMatchObject({ _tag: "InvalidRequestError" });
  for (const message of data) nativeMessageSchema.parse(message);
});

test("the cursor continues a page in its direction and cannot be combined with order", async () => {
  const mock = await start();
  await api(mock, "POST", "/api/session", {
    id: "ses_cursor01",
    location: { directory: "/tmp/opencode-mock/cursor" },
  });
  seedOrderedMessages(controlSession(mock, "ses_cursor01"), 230, "cursor");
  const route = "/api/session/ses_cursor01/message";

  const first = asRecord((await api(mock, "GET", `${route}?order=asc&limit=100`)).body);
  const firstIds = asArray(first.data).map((m) => asRecord(m).id);
  expect(firstIds[0]).toBe("msg_cursor0001");
  expect(firstIds).toHaveLength(100);
  // The next cursor travels through the query exactly as it was given, the
  // way a client sends it: percent-encoded through URLSearchParams.
  const nextCursor = asRecord(first.cursor).next as string;
  const second = await api(
    mock,
    "GET",
    `${route}?cursor=${encodeURIComponent(nextCursor)}&limit=100`,
  );
  expect(second.status).toBe(200);
  const secondIds = asArray(asRecord(second.body).data).map((m) => asRecord(m).id);
  expect(secondIds[0]).toBe("msg_cursor0101");
  expect(secondIds).toHaveLength(100);

  const thirdCursor = asRecord(asRecord(second.body).cursor).next as string;
  const third = await api(
    mock,
    "GET",
    `${route}?cursor=${encodeURIComponent(thirdCursor)}&limit=100`,
  );
  const thirdIds = asArray(asRecord(third.body).data).map((m) => asRecord(m).id);
  expect(thirdIds).toHaveLength(30);
  expect(thirdIds[0]).toBe("msg_cursor0201");

  // Past the last message the page is empty and the cursors stay strings.
  const endCursor = asRecord(asRecord(third.body).cursor).next as string;
  const end = await api(mock, "GET", `${route}?cursor=${encodeURIComponent(endCursor)}&limit=100`);
  expect(end.status).toBe(200);
  expect(asArray(asRecord(end.body).data)).toHaveLength(0);
  const endCursors = asRecord(asRecord(end.body).cursor);
  expect(typeof endCursors.next).toBe("string");
  expect(endCursors.next as string).not.toBe("");

  // A cursor cannot be combined with order.
  const combined = await api(
    mock,
    "GET",
    `${route}?cursor=${encodeURIComponent(nextCursor)}&order=asc`,
  );
  expect(combined.status).toBe(400);
  expect(asRecord(combined.body)).toMatchObject({ _tag: "InvalidCursorError" });

  // Newest first is the native default: on a one-page history the answer is
  // the whole list reversed.
  const desc = await api(mock, "GET", `${route}`);
  const descIds = asArray(asRecord(desc.body).data).map((m) => asRecord(m).id);
  expect(descIds[0]).toBe("msg_cursor0230");
});

test("serves the experimental automation list per directory and honours its switches", async () => {
  const mock = await start();
  const directory = "/tmp/opencode-mock/automations";
  const records = [
    {
      id: "aut_mock0001",
      name: "Nightly summary",
      projectID: "prj_ignored",
      directory,
      trigger: { type: "cron", cron: "0 3 * * *" },
      tz: "UTC",
      action: { type: "prompt", prompt: "summarise", to: { session: "ses_00000001" } },
      status: "active",
      runCount: 1,
      time: { created: 1_000, updated: 2_000 },
    },
  ];
  await controlCall(mock, "setAutomations", { directory, automations: records });

  const listed = await api(
    mock,
    "GET",
    `/api/experimental/automation?directory=${encodeURIComponent(directory)}`,
  );
  expect(listed.status).toBe(200);
  expect(listed.body).toEqual({ data: records });

  const other = await api(
    mock,
    "GET",
    `/api/experimental/automation?directory=${encodeURIComponent("/tmp/opencode-mock/other")}`,
  );
  expect(other.status).toBe(200);
  expect(other.body).toEqual({ data: [] });

  const missingDirectory = await api(mock, "GET", "/api/experimental/automation");
  expect(missingDirectory.status).toBe(400);
  expect(asRecord(missingDirectory.body)).toMatchObject({ _tag: "InvalidRequestError" });

  const wrongMethod = await api(mock, "POST", "/api/experimental/automation");
  expect(wrongMethod.status).toBe(404);

  await controlCall(mock, "setAutomationsSupported", { supported: false });
  const off = await api(
    mock,
    "GET",
    `/api/experimental/automation?directory=${encodeURIComponent(directory)}`,
  );
  expect(off.status).toBe(404);
  expect(asRecord(off.body)).toMatchObject({ _tag: "NotFoundError" });

  // The in-process control surface exposes the same two methods.
  mock.control.setAutomationsSupported(true);
  mock.control.setAutomations(directory, []);
  const cleared = await api(
    mock,
    "GET",
    `/api/experimental/automation?directory=${encodeURIComponent(directory)}`,
  );
  expect(cleared.status).toBe(200);
  expect(cleared.body).toEqual({ data: [] });
});

test("fs/read serves one file inside the requested location and refuses escape", async () => {
  const mock = await start();
  const directory = await mkdtemp(join(tmpdir(), "mock-fs-read-"));
  try {
    await writeFile(join(directory, "note.txt"), "hello from the project");
    const url = `${mock.url}/api/fs/read/note.txt?location%5Bdirectory%5D=${encodeURIComponent(directory)}`;
    const response = await fetch(url, { headers: { authorization: authHeader(mock.password) } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(String("hello from the project".length));
    expect(response.headers.get("last-modified")).not.toBeNull();
    expect(await response.text()).toBe("hello from the project");

    const escaped = await fetch(
      `${mock.url}/api/fs/read/..%2F..%2Fetc%2Fpasswd?location%5Bdirectory%5D=${encodeURIComponent(directory)}`,
      { headers: { authorization: authHeader(mock.password) } },
    );
    expect(escaped.status).toBe(404);

    const missing = await fetch(
      `${mock.url}/api/fs/read/missing.txt?location%5Bdirectory%5D=${encodeURIComponent(directory)}`,
      { headers: { authorization: authHeader(mock.password) } },
    );
    expect(missing.status).toBe(404);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
