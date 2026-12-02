// Tests for the mock OpenCode server. Every check goes through HTTP exactly
// like the real client contract (Basic auth, JSON, SSE), and every emitted
// message, form, and event is parsed with the schemas from
// backend/src/opencode/shapes.ts so the mock cannot drift from OpenCode 2.4.3.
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
  expect(asRecord(good.body)).toMatchObject({ version: "mock-2.4.3" });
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
  expect(asRecord(created.data)).toMatchObject({ sessionID: "ses_chat", version: "mock-2.4.3" });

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
  await api(mock, "POST", "/api/session/ses_q/prompt", { text: "second" });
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
