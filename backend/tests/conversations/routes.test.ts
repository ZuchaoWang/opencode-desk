// Integration tests for the conversation and project-detail routes. Every
// test runs against its own mock OpenCode server and its own app instance,
// so readiness state and the list cache never leak between tests. Responses
// are parsed with the contract schemas, the way the browser reads them.
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  conversationCreateResponseSchema,
  conversationSchema,
  conversationsResponseSchema,
  deskEventSchema,
  loginResponseSchema,
  projectResponseSchema,
  projectsResponseSchema,
  stopResponseSchema,
  type UserConfig,
} from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { type UserContext, userContext } from "../../src/common/config.js";
import {
  type ConversationService,
  createConversationService,
} from "../../src/conversations/service.js";
import { type MockOpenCode, type MockSession, startMockOpenCode } from "../../src/mock/index.js";
import { createProjectService } from "../../src/projects/service.js";

const passwordHash = await hashPassword("correct horse");

const openedHomes: string[] = [];
const openedMocks: MockOpenCode[] = [];
const openedApps: FastifyInstance[] = [];
const openedStreams: OpenedEventStream[] = [];

afterEach(async () => {
  for (const stream of openedStreams.splice(0)) await stream.close();
  for (const app of openedApps.splice(0)) await app.close();
  for (const mock of openedMocks.splice(0)) await mock.close();
  for (const home of openedHomes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

type Fixture = {
  mock: MockOpenCode;
  app: FastifyInstance;
  conversations: ConversationService;
  aliceToken: string;
  bobToken: string;
  aliceCtx: UserContext;
  bobCtx: UserContext;
};

async function setup(options: { ready?: boolean; cacheMs?: number } = {}): Promise<Fixture> {
  const mock = await startMockOpenCode();
  openedMocks.push(mock);
  if (options.ready === false) mock.control.setReady(false);
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-conversations-"));
  openedHomes.push(homeRoot);
  const users = [
    { username: "alice", id: "01", passwordHash, uid: 1001, gid: 2001, opencodeUrl: mock.url },
    { username: "bob", id: "02", passwordHash, uid: 1002, gid: 2002, opencodeUrl: mock.url },
  ];
  const config: AppConfig = appConfigSchema.parse({ homeRoot, users });
  const projects = createProjectService();
  const conversations = createConversationService({
    projects,
    passwords: { "01": mock.password, "02": mock.password },
    ...(options.cacheMs !== undefined ? { cacheMs: options.cacheMs } : {}),
  });
  const app = await buildApp({
    config,
    tokenSecret: randomSecret(),
    passwords: { "01": mock.password, "02": mock.password },
    conversations,
  });
  const aliceToken = await login(app, "alice");
  const bobToken = await login(app, "bob");
  const aliceCtx = userContext(config, requireUser(config, "01"));
  const bobCtx = userContext(config, requireUser(config, "02"));
  await projects.list(aliceCtx); // creates the permanent default project
  await projects.create(aliceCtx, "Lab");
  await projects.list(bobCtx);
  return { mock, app, conversations, aliceToken, bobToken, aliceCtx, bobCtx };
}

function requireUser(config: AppConfig, id: string): UserConfig {
  const user = config.users.find((candidate) => candidate.id === id);
  if (user === undefined) throw new Error(`missing user ${id}`);
  return user;
}

async function login(app: FastifyInstance, username: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password: "correct horse" },
  });
  expect(response.statusCode).toBe(200);
  return loginResponseSchema.parse(response.json()).token;
}

type InjectResult = ReturnType<FastifyInstance["inject"]>;

const get = (f: Fixture, token: string, url: string): InjectResult =>
  f.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });

const post = (f: Fixture, token: string, url: string, payload?: object): InjectResult =>
  f.app.inject({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload } : {}),
  });

async function eventually(check: () => Promise<void> | void, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

// A live `/api/events` subscription, held the way the page holds one. The
// response must stream, so the app under test has to be listening; inject()
// buffers a response until it ends.
type OpenedEventStream = {
  text: () => string;
  waitFor: (check: (text: string) => boolean, timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
};

async function openEvents(base: string, token: string): Promise<OpenedEventStream> {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: { authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  let text = "";
  const pump = (async () => {
    const body = response.body;
    if (body === null) return;
    const decoder = new TextDecoder();
    try {
      for await (const chunk of body) text += decoder.decode(chunk, { stream: true });
    } catch {
      // Aborted by this test, or the server ended the stream.
    }
  })();
  const stream: OpenedEventStream = {
    text: () => text,
    async waitFor(check, timeoutMs = 3000) {
      await eventually(() => expect(check(text)).toBe(true), timeoutMs);
    },
    async close() {
      controller.abort();
      await pump;
    },
  };
  openedStreams.push(stream);
  return stream;
}

// How many summary frames the stream has carried so far.
const summaryFrameCount = (text: string): number => text.split("conversation.updated").length - 1;

function mockSession(mock: MockOpenCode, id: string): MockSession {
  const session = mock.control.session(id);
  if (session === undefined) throw new Error(`mock session ${id} not found`);
  return session;
}

// The first readiness() call starts the background probe; waits for it to land.
async function awaitReady(f: Fixture, user: UserContext): Promise<void> {
  await eventually(() => expect(f.conversations.readiness(user)).toBe("ready"));
}

describe("conversation routes", () => {
  it("lists a project's conversations, excludes child sessions, and filters by q", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_alpha001", directory: dir, title: "Alpha run" });
    f.mock.control.seed({ id: "ses_beta0001", directory: dir, title: "Beta notes" });
    f.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "child",
      parentID: "ses_alpha001",
    });

    const list = await get(f, f.aliceToken, "/api/projects/Lab/conversations");
    expect(list).toMatchObject({ statusCode: 200 });
    const body = conversationsResponseSchema.parse(list.json());
    // Newest first; the child session is not a root conversation.
    expect(body.conversations.map((conversation) => conversation.id)).toEqual([
      "ses_beta0001",
      "ses_alpha001",
    ]);
    expect(body.conversations[0]).toMatchObject({
      title: "Beta notes",
      state: "idle",
      outcome: null,
    });

    const filtered = await get(f, f.aliceToken, "/api/projects/Lab/conversations?q=beta");
    expect(filtered).toMatchObject({ statusCode: 200 });
    expect(conversationsResponseSchema.parse(filtered.json()).conversations).toEqual([
      body.conversations[0],
    ]);
  });

  it("returns shaped messages, pending, forms, and subagents for a conversation", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_parent001", directory: dir, title: "Detail" });
    const session = mockSession(f.mock, "ses_parent001");
    session.addMessage({
      id: "msg_seed0001",
      type: "user",
      time: { created: 1_000 },
      text: "hello",
    });
    session.addMessage({
      id: "msg_seed0002",
      type: "assistant",
      time: { created: 1_100, completed: 1_200 },
      content: [{ type: "text", text: "Hi!" }],
      finish: "stop",
    });
    session.addMessage({
      id: "msg_seed0003",
      type: "idle",
      time: { created: 1_300 },
      outcome: "succeeded",
    });
    f.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "Research",
      parentID: "ses_parent001",
    });

    // Park a turn, then queue a second message behind it.
    f.mock.control.setBehavior("ses_parent001", () => new Promise(() => {}));
    await awaitReady(f, f.aliceCtx);
    expect(
      await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_parent001/messages", {
        text: "one",
        clientMessageId: "msg_first0001",
      }),
    ).toMatchObject({ statusCode: 202 });
    expect(
      await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_parent001/messages", {
        text: "two",
        clientMessageId: "msg_second01",
      }),
    ).toMatchObject({ statusCode: 202 });
    session.addForm({
      id: "frm_pending1",
      sessionID: "ses_parent001",
      title: "Pick",
      fields: [{ key: "mode", type: "string", title: "Mode" }],
    });

    const response = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_parent001");
    expect(response).toMatchObject({ statusCode: 200 });
    const body = conversationSchema.parse(response.json());
    expect(body.id).toBe("ses_parent001");
    expect(body.title).toBe("Detail");
    expect(body.state).toBe("running");
    expect(body.outcome).toBeNull();
    expect(typeof body.startedAt).toBe("number");
    expect(body.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "notice",
      "user",
      "assistant",
    ]);
    expect(body.messages.at(-1)).toMatchObject({ role: "assistant", state: "streaming" });
    expect(body.pending).toMatchObject([{ id: "msg_second01", text: "two" }]);
    expect(typeof body.pending[0]?.createdAt).toBe("number");
    expect(body.forms).toEqual([
      {
        id: "frm_pending1",
        title: "Pick",
        fields: [
          {
            key: "mode",
            type: "string",
            title: "Mode",
            description: null,
            required: false,
            options: null,
            placeholder: null,
            default: null,
            minimum: null,
            maximum: null,
          },
        ],
      },
    ]);
    expect(body.subagents).toHaveLength(1);
    expect(body.subagents[0]).toMatchObject({
      id: "ses_child001",
      title: "Research",
      state: "idle",
    });
  });

  it("answers 404 for a session in another user's project", async () => {
    const f = await setup();
    f.mock.control.seed({
      id: "ses_bobonly1",
      directory: f.bobCtx.projectDir("default"),
      title: "Bob private",
    });
    const detail = await get(f, f.aliceToken, "/api/projects/default/conversations/ses_bobonly1");
    expect(detail.statusCode).toBe(404);
    expect(detail.json()).toMatchObject({ error: "not_found" });
    const list = await get(f, f.aliceToken, "/api/projects/default/conversations");
    expect(conversationsResponseSchema.parse(list.json()).conversations).toEqual([]);
  });

  it("answers 404 for a session in the same user's other project and for unknown targets", async () => {
    const f = await setup();
    f.mock.control.seed({
      id: "ses_labels01",
      directory: f.aliceCtx.projectDir("Lab"),
      title: "Lab session",
    });
    const otherProject = await get(
      f,
      f.aliceToken,
      "/api/projects/default/conversations/ses_labels01",
    );
    expect(otherProject.statusCode).toBe(404);
    expect(otherProject.json()).toMatchObject({ error: "not_found" });
    const unknownProject = await get(
      f,
      f.aliceToken,
      "/api/projects/nope/conversations/ses_labels01",
    );
    expect(unknownProject.statusCode).toBe(404);
    expect(unknownProject.json()).toMatchObject({ error: "not_found" });
    const unknownChat = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_missing1");
    expect(unknownChat.statusCode).toBe(404);
    expect(unknownChat.json()).toMatchObject({ error: "not_found" });
  });

  it("refuses the first send with 503 opencode_not_ready while the server is starting", async () => {
    const f = await setup({ ready: false });
    const response = await post(f, f.aliceToken, "/api/projects/Lab/conversations", {
      text: "hello",
      clientSessionId: "ses_fresh001",
      clientMessageId: "msg_first0001",
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: "opencode_not_ready" });
    expect(f.mock.control.session("ses_fresh001")).toBeUndefined();
  });

  it("creates a conversation on send and lands the message; a repeat reuses both ids", async () => {
    const f = await setup();
    await awaitReady(f, f.aliceCtx);
    const first = await post(f, f.aliceToken, "/api/projects/Lab/conversations", {
      text: "Hello agent",
      clientSessionId: "ses_fresh001",
      clientMessageId: "msg_first0001",
    });
    expect(first).toMatchObject({ statusCode: 202 });
    expect(conversationCreateResponseSchema.parse(first.json())).toEqual({
      conversation: { id: "ses_fresh001" },
    });
    const session = mockSession(f.mock, "ses_fresh001");
    expect(session.directory).toBe(f.aliceCtx.projectDir("Lab"));
    await eventually(() =>
      expect(session.messages.some((m) => m.type === "user" && m.id === "msg_first0001")).toBe(
        true,
      ),
    );

    const repeat = await post(f, f.aliceToken, "/api/projects/Lab/conversations", {
      text: "Hello agent",
      clientSessionId: "ses_fresh001",
      clientMessageId: "msg_first0001",
    });
    expect(repeat).toMatchObject({ statusCode: 202 });
    expect(conversationCreateResponseSchema.parse(repeat.json())).toEqual({
      conversation: { id: "ses_fresh001" },
    });
    expect(
      session.messages.filter((m) => m.type === "user" && m.id === "msg_first0001"),
    ).toHaveLength(1);
  });

  it("maps a failed prompt to 502 uncertain", async () => {
    const f = await setup();
    await awaitReady(f, f.aliceCtx);
    f.mock.control.failNext({ method: "POST", pathPart: "/prompt" }, { status: 500 });
    const response = await post(f, f.aliceToken, "/api/projects/Lab/conversations", {
      text: "hello",
      clientSessionId: "ses_failc001",
      clientMessageId: "msg_failc001",
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: "uncertain",
      message: "OpenCode did not confirm the message",
    });
  });

  it("maps a dropped connection during session creation to 502 uncertain", async () => {
    const f = await setup();
    await awaitReady(f, f.aliceCtx);
    f.mock.control.failNext({ method: "POST", pathPart: "/api/session" }, { drop: true });
    const response = await post(f, f.aliceToken, "/api/projects/Lab/conversations", {
      text: "hello",
      clientSessionId: "ses_faild001",
      clientMessageId: "msg_faild001",
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: "uncertain",
      message: "OpenCode did not confirm the message",
    });
  });

  it("stops a running turn and reports false when nothing runs", async () => {
    const f = await setup();
    f.mock.control.seed({
      id: "ses_stopped1",
      directory: f.aliceCtx.projectDir("Lab"),
      title: "Stop",
    });
    const session = mockSession(f.mock, "ses_stopped1");
    f.mock.control.setBehavior("ses_stopped1", () => new Promise(() => {}));
    await awaitReady(f, f.aliceCtx);
    expect(
      await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_stopped1/messages", {
        text: "work",
        clientMessageId: "msg_stop0001",
      }),
    ).toMatchObject({ statusCode: 202 });
    await eventually(() => expect(session.run).not.toBeNull());

    const stop = await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_stopped1/stop");
    expect(stop).toMatchObject({ statusCode: 200 });
    expect(stopResponseSchema.parse(stop.json())).toEqual({
      interrupted: true,
    });
    await eventually(() =>
      expect(session.messages.at(-1)).toMatchObject({ type: "idle", outcome: "interrupted" }),
    );

    const idleStop = await post(
      f,
      f.aliceToken,
      "/api/projects/Lab/conversations/ses_stopped1/stop",
    );
    expect(idleStop).toMatchObject({ statusCode: 200 });
    expect(stopResponseSchema.parse(idleStop.json())).toEqual({
      interrupted: false,
    });
  });

  it("replies to a form with 204 and the mock form is gone afterwards", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_form0001", directory: dir, title: "Ask" });
    mockSession(f.mock, "ses_form0001").script([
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
    await awaitReady(f, f.aliceCtx);
    expect(
      await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_form0001/messages", {
        text: "ask",
        clientMessageId: "msg_form0001",
      }),
    ).toMatchObject({ statusCode: 202 });

    let formId = "";
    await eventually(async () => {
      const response = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_form0001");
      const body = conversationSchema.parse(response.json());
      expect(body.forms).toHaveLength(1);
      formId = body.forms[0]?.id ?? "";
    });
    expect(formId).not.toBe("");

    const reply = await post(
      f,
      f.aliceToken,
      `/api/projects/Lab/conversations/ses_form0001/forms/${formId}/reply`,
      { answer: { mode: "a" } },
    );
    expect(reply).toMatchObject({ statusCode: 204 });

    const after = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_form0001");
    expect(conversationSchema.parse(after.json()).forms).toEqual([]);
    await eventually(async () => {
      const response = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_form0001");
      const body = conversationSchema.parse(response.json());
      expect(body.messages.at(-1)).toMatchObject({ role: "notice", outcome: "succeeded" });
    });
  });

  it("turns a crashed turn into a desk notice with an incomplete reply", async () => {
    const f = await setup();
    f.mock.control.seed({
      id: "ses_crash001",
      directory: f.aliceCtx.projectDir("Lab"),
      title: "Crash",
    });
    const session = mockSession(f.mock, "ses_crash001");
    session.script([{ type: "wait", ms: 250 }]);
    await awaitReady(f, f.aliceCtx);
    expect(
      await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_crash001/messages", {
        text: "dies mid-turn",
        clientMessageId: "msg_crash001",
      }),
    ).toMatchObject({ statusCode: 202 });
    await eventually(() => expect(session.run).not.toBeNull());

    session.crash();
    const response = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_crash001");
    expect(response).toMatchObject({ statusCode: 200 });
    const body = conversationSchema.parse(response.json());
    expect(body.state).toBe("idle");
    expect(body.outcome).toBeNull();
    const notice = body.messages.at(-1);
    expect(notice).toMatchObject({
      role: "notice",
      outcome: "interrupted",
      error: null,
      source: "desk",
    });
    const assistant = [...body.messages].reverse().find((message) => message.role === "assistant");
    expect(assistant?.state).toBe("incomplete");
    expect(notice?.createdAt).toBe(assistant?.createdAt);
  });

  it("serves, messages, and stops a conversation discovered by its generated id", async () => {
    const f = await setup();
    // No id passed to the seed: the mock generates one, exactly like the
    // real server does. The route must round-trip that id verbatim.
    f.mock.control.seed({ directory: f.aliceCtx.projectDir("Lab"), title: "Generated" });
    const list = conversationsResponseSchema.parse(
      (await get(f, f.aliceToken, "/api/projects/Lab/conversations")).json(),
    );
    const chatId = list.conversations[0]?.id ?? "";
    expect(chatId).toMatch(/^ses_[A-Za-z0-9]{8,64}$/);

    const detail = await get(f, f.aliceToken, `/api/projects/Lab/conversations/${chatId}`);
    expect(detail.statusCode).toBe(200);
    expect(conversationSchema.parse(detail.json()).id).toBe(chatId);

    await awaitReady(f, f.aliceCtx);
    const sent = await post(f, f.aliceToken, `/api/projects/Lab/conversations/${chatId}/messages`, {
      text: "work",
      clientMessageId: "msg_first0001",
    });
    expect(sent.statusCode).toBe(202);
    const session = mockSession(f.mock, chatId);
    await eventually(() =>
      expect(session.messages.some((m) => m.type === "user" && m.id === "msg_first0001")).toBe(
        true,
      ),
    );

    // The default scripted turn finishes on its own; stop answers 200
    // whether the turn still runs or has already ended.
    await eventually(() => expect(session.run).toBeNull());
    const stop = await post(f, f.aliceToken, `/api/projects/Lab/conversations/${chatId}/stop`);
    expect(stop.statusCode).toBe(200);
    stopResponseSchema.parse(stop.json());
  });

  it("refuses a child session on every chat route but keeps it in the parent's subagents", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_root0001", directory: dir, title: "Root" });
    f.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "child",
      parentID: "ses_root0001",
    });

    const list = conversationsResponseSchema.parse(
      (await get(f, f.aliceToken, "/api/projects/Lab/conversations")).json(),
    );
    expect(list.conversations.map((conversation) => conversation.id)).toEqual(["ses_root0001"]);

    const detail = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_child001");
    expect(detail.statusCode).toBe(404);
    expect(detail.json()).toMatchObject({ error: "not_found" });

    await awaitReady(f, f.aliceCtx);
    const send = await post(
      f,
      f.aliceToken,
      "/api/projects/Lab/conversations/ses_child001/messages",
      {
        text: "x",
        clientMessageId: "msg_child001",
      },
    );
    expect(send.statusCode).toBe(404);
    expect(send.json()).toMatchObject({ error: "not_found" });

    const stop = await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_child001/stop");
    expect(stop.statusCode).toBe(404);
    expect(stop.json()).toMatchObject({ error: "not_found" });

    const reply = await post(
      f,
      f.aliceToken,
      "/api/projects/Lab/conversations/ses_child001/forms/frm_child1/reply",
      { answer: {} },
    );
    expect(reply.statusCode).toBe(404);
    expect(reply.json()).toMatchObject({ error: "not_found" });

    const parent = conversationSchema.parse(
      (await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_root0001")).json(),
    );
    expect(parent.subagents.map((subagent) => subagent.id)).toEqual(["ses_child001"]);
  });

  // The finding this round answers: a list read during a turn fills the
  // backend's cache entry with `running`, and without a drop at the turn's
  // end the entry outlives the turn and the next read serves it. The cache
  // seam is set to 30 seconds so the entry is certain to outlive the test's
  // waits: only a drop, never expiry, can make the last read fresh.
  it("the list reads idle after a turn's end even though it was read during the turn", async () => {
    const f = await setup({ cacheMs: 30_000 });
    await f.app.listen({ port: 0, host: "127.0.0.1" });
    openedApps.push(f.app);
    const address = f.app.server.address() as AddressInfo;
    const stream = await openEvents(`http://127.0.0.1:${address.port}`, f.aliceToken);
    await awaitReady(f, f.aliceCtx);

    const first = await post(f, f.aliceToken, "/api/projects/Lab/conversations", {
      text: "Start the log",
      clientSessionId: "ses_cachelist1",
      clientMessageId: "msg_cachelist1",
    });
    expect(first).toMatchObject({ statusCode: 202 });
    const chatId = conversationCreateResponseSchema.parse(first.json()).conversation.id;
    await eventually(async () => {
      const conversation = await get(f, f.aliceToken, `/api/projects/Lab/conversations/${chatId}`);
      expect(conversationSchema.parse(conversation.json()).state).toBe("idle");
    });

    // A second turn long enough to be read during.
    mockSession(f.mock, chatId).script([
      { type: "tool", name: "read", durationMs: 1_500 },
      { type: "text", text: "Second turn done." },
    ]);
    const second = await post(
      f,
      f.aliceToken,
      `/api/projects/Lab/conversations/${chatId}/messages`,
      { text: "Run the second pass", clientMessageId: "msg_cachelist2" },
    );
    expect(second).toMatchObject({ statusCode: 202 });

    // The read during the turn fills the cache entry with `running`.
    await eventually(async () => {
      const list = await get(f, f.aliceToken, "/api/projects/Lab/conversations");
      const summaries = conversationsResponseSchema.parse(list.json());
      expect(summaries.conversations.find((c) => c.id === chatId)?.state).toBe("running");
    });
    const framesDuringTurn = summaryFrameCount(stream.text());

    // The turn ends, and the stream carries the end to the page as it always
    // does; the drop must have landed before that frame.
    await eventually(async () => {
      const conversation = await get(f, f.aliceToken, `/api/projects/Lab/conversations/${chatId}`);
      expect(conversationSchema.parse(conversation.json()).state).toBe("idle");
    });
    await stream.waitFor((text) => summaryFrameCount(text) > framesDuringTurn, 5000);

    // The read at the turn's end: young enough (30 s) to be served from the
    // entry the during-turn read filled, unless the hub dropped it.
    const list = await get(f, f.aliceToken, "/api/projects/Lab/conversations");
    const summaries = conversationsResponseSchema.parse(list.json());
    expect(summaries.conversations.find((c) => c.id === chatId)?.state).toBe("idle");
  });
});

describe("project routes with conversations", () => {
  it("fills conversation counts and the project detail's conversation list", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_alpha001", directory: dir, title: "Alpha run" });
    f.mock.control.seed({ id: "ses_beta0001", directory: dir, title: "Beta notes" });
    f.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "child",
      parentID: "ses_alpha001",
    });

    const list = projectsResponseSchema.parse((await get(f, f.aliceToken, "/api/projects")).json());
    expect(list.projects.find((project) => project.id === "Lab")?.conversationCount).toBe(2);
    expect(list.projects.find((project) => project.id === "default")?.conversationCount).toBe(0);

    const detail = projectResponseSchema.parse(
      (await get(f, f.aliceToken, "/api/projects/Lab")).json(),
    );
    expect(detail.project).toMatchObject({ id: "Lab", name: "Lab", conversationCount: 2 });
    expect(detail.conversations.map((conversation) => conversation.id)).toEqual([
      "ses_beta0001",
      "ses_alpha001",
    ]);

    const unknown = await get(f, f.aliceToken, "/api/projects/nope");
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ error: "not_found" });

    const bobList = projectsResponseSchema.parse(
      (await get(f, f.bobToken, "/api/projects")).json(),
    );
    expect(bobList.projects.map((project) => project.id)).toEqual(["default"]);
  });
});

describe("archived conversations", () => {
  it("excludes them from project counts, lists, and search while a direct link answers", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_actv0001", directory: dir, title: "Active run" });
    f.mock.control.seed({ id: "ses_actb0001", directory: dir, title: "Active notes" });
    f.mock.control.seed({ id: "ses_arco0001", directory: dir, title: "Archived notes" });
    f.mock.control.archiveSession("ses_arco0001");

    const projects = projectsResponseSchema.parse(
      (await get(f, f.aliceToken, "/api/projects")).json(),
    );
    expect(projects.projects.find((project) => project.id === "Lab")?.conversationCount).toBe(2);

    const detail = projectResponseSchema.parse(
      (await get(f, f.aliceToken, "/api/projects/Lab")).json(),
    );
    expect(detail.project).toMatchObject({ id: "Lab", conversationCount: 2 });
    expect(detail.conversations.map((conversation) => conversation.id)).toEqual([
      "ses_actb0001",
      "ses_actv0001",
    ]);

    const list = conversationsResponseSchema.parse(
      (await get(f, f.aliceToken, "/api/projects/Lab/conversations")).json(),
    );
    expect(list.conversations.map((conversation) => conversation.id)).toEqual([
      "ses_actb0001",
      "ses_actv0001",
    ]);
    const search = conversationsResponseSchema.parse(
      (await get(f, f.aliceToken, "/api/projects/Lab/conversations?q=notes")).json(),
    );
    expect(search.conversations.map((conversation) => conversation.id)).toEqual(["ses_actb0001"]);

    const direct = await get(f, f.aliceToken, "/api/projects/Lab/conversations/ses_arco0001");
    expect(direct).toMatchObject({ statusCode: 200 });
    expect(conversationSchema.parse(direct.json())).toMatchObject({
      id: "ses_arco0001",
      title: "Archived notes",
    });
  });

  it("refreshes a cached list on session.archived and session.unarchived before the event", async () => {
    const f = await setup({ cacheMs: 30_000 });
    await f.app.listen({ port: 0, host: "127.0.0.1" });
    openedApps.push(f.app);
    const address = f.app.server.address() as AddressInfo;
    const stream = await openEvents(`http://127.0.0.1:${address.port}`, f.aliceToken);
    await awaitReady(f, f.aliceCtx);
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_keep0001", directory: dir, title: "Keep" });
    f.mock.control.seed({ id: "ses_mark0001", directory: dir, title: "To archive" });

    const listedIds = async (): Promise<string[]> =>
      conversationsResponseSchema
        .parse((await get(f, f.aliceToken, "/api/projects/Lab/conversations")).json())
        .conversations.map((conversation) => conversation.id);
    expect(await listedIds()).toEqual(["ses_mark0001", "ses_keep0001"]);

    f.mock.control.archiveSession("ses_mark0001");
    await stream.waitFor((text) => text.includes('"type":"conversations.changed"'), 5000);
    expect(stream.text()).toContain('"project":"Lab"');
    // The 30-second cache entry was dropped before the frame landed.
    expect(await listedIds()).toEqual(["ses_keep0001"]);

    f.mock.control.unarchiveSession("ses_mark0001");
    await stream.waitFor(
      (text) => text.split('"type":"conversations.changed"').length - 1 >= 2,
      5000,
    );
    expect(await listedIds()).toEqual(["ses_mark0001", "ses_keep0001"]);
  });
});

describe("the conversation sync route", () => {
  // The data frames one stream has carried, parsed loosely for counting and
  // strictly (contract schemas) for the payloads the test asserts on.
  const dataFrames = (text: string): Record<string, unknown>[] =>
    text
      .split("\n\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
  const messageCount = (text: string): number =>
    dataFrames(text).filter((frame) => frame.type === "message.updated").length;

  it("answers 401 without a token", async () => {
    const f = await setup();
    const response = await f.app.inject({
      method: "POST",
      url: "/api/projects/Lab/conversations/ses_sync0001/sync",
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
  });

  it("answers the read's own 404 for a child session, another project, another user's conversation, and an unknown id", async () => {
    const f = await setup();
    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_sync0001", directory: dir, title: "Sync" });
    f.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "child",
      parentID: "ses_sync0001",
    });
    f.mock.control.seed({
      id: "ses_bobsync1",
      directory: f.bobCtx.projectDir("default"),
      title: "Bob private",
    });

    for (const url of [
      "/api/projects/Lab/conversations/ses_child001/sync",
      "/api/projects/default/conversations/ses_sync0001/sync",
      "/api/projects/default/conversations/ses_bobsync1/sync",
      "/api/projects/Lab/conversations/ses_missing1/sync",
    ]) {
      const response = await post(f, f.aliceToken, url);
      expect(response.statusCode, url).toBe(404);
      expect(response.json()).toMatchObject({ error: "not_found" });
    }
  });

  it("answers 204 and the hub sends the copy in band, once, for the right user and conversation", async () => {
    const f = await setup();
    await f.app.listen({ port: 0, host: "127.0.0.1" });
    const address = f.app.server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    const alice = await openEvents(base, f.aliceToken);
    const bob = await openEvents(base, f.bobToken);

    const dir = f.aliceCtx.projectDir("Lab");
    f.mock.control.seed({ id: "ses_sync0001", directory: dir, title: "Sync" });
    const reply = "The streamed reply words.";
    mockSession(f.mock, "ses_sync0001").script([
      { type: "text", text: reply, chunkSize: 3, delayMs: 80 },
      // A quiet step after the part: the sync lands while no other event is
      // in flight, so the copy's frames are exactly the four below.
      { type: "wait", ms: 2_000 },
      { type: "tool", name: "read", durationMs: 2_500 },
    ]);
    await awaitReady(f, f.aliceCtx);
    expect(
      await post(f, f.aliceToken, "/api/projects/Lab/conversations/ses_sync0001/messages", {
        text: "go",
        clientMessageId: "msg_sync0001",
      }),
    ).toMatchObject({ statusCode: 202 });

    // The part streams whole, so the copy's entry text is exact. Wait for the
    // part's end snapshot — the assistant frame whose text is the whole reply
    // — so the mark below sits behind every event the turn had queued.
    const wholeReplyArrived = (text: string): boolean =>
      dataFrames(text).some((frame) => {
        if (frame.type !== "message.updated") return false;
        const message = frame.message as
          | { role?: string; parts?: { type: string; text: string }[] }
          | undefined;
        return (
          message?.role === "assistant" &&
          message.parts?.[0]?.type === "text" &&
          message.parts[0]?.text === reply
        );
      });
    await alice.waitFor(wholeReplyArrived, 8000);
    const before = alice.text();
    const messageFrames = messageCount(before);

    const response = await post(
      f,
      f.aliceToken,
      "/api/projects/Lab/conversations/ses_sync0001/sync",
    );
    expect(response.statusCode).toBe(204);

    // The copy lands in band: the last user message, the last assistant
    // message, then the forms, the subagents and the pending messages —
    // exactly once, and nothing else.
    const beforeFrames = dataFrames(before).length;
    await alice.waitFor(
      (text) =>
        dataFrames(text)
          .slice(beforeFrames)
          .some((frame) => frame.type === "pending.updated"),
      5000,
    );
    const added = dataFrames(alice.text()).slice(beforeFrames);
    expect(added.map((frame) => frame.type)).toEqual([
      "message.updated",
      "message.updated",
      "forms.updated",
      "subagents.updated",
      "pending.updated",
    ]);
    expect(messageCount(alice.text())).toBe(messageFrames + 2);
    for (const frame of added) {
      expect(() => deskEventSchema.parse(frame)).not.toThrow();
    }
    const [user, assistant, forms, subagents, pending] = added as [
      { conversationId: string; message: { role: string } },
      {
        conversationId: string;
        message: { role: string; parts: { type: string; text: string }[] };
      },
      { conversationId: string; forms: unknown[] },
      { conversationId: string; subagents: unknown[] },
      { conversationId: string; pending: unknown[] },
    ];
    expect(user.conversationId).toBe("ses_sync0001");
    expect(user.message.role).toBe("user");
    expect(assistant.conversationId).toBe("ses_sync0001");
    expect(assistant.message.role).toBe("assistant");
    expect(assistant.message.parts[0]).toEqual({ type: "text", text: reply });
    expect(forms.forms).toEqual([]);
    expect(subagents.subagents).toEqual([]);
    expect(pending.pending).toEqual([]);

    // The other user's stream carries nothing about the conversation.
    expect(JSON.stringify(dataFrames(bob.text()))).not.toContain("ses_sync0001");
    await alice.close();
    await bob.close();
  });
});
