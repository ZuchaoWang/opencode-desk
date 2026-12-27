// Tests for ConversationService and ReadinessTracker against the mock
// OpenCode server (plus one hand-written stub server for a failure the mock
// cannot express: a native LocationNotFoundError on session creation).
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  conversationSchema,
  type OpencodeState,
  type UserConfig,
} from "@desk/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../../src/auth/passwords.js";
import { type UserContext, userContext } from "../../src/common/config.js";
import { ReadinessTracker } from "../../src/conversations/readiness.js";
import {
  type ConversationService,
  createConversationService,
} from "../../src/conversations/service.js";
import { type MockOpenCode, type MockSession, startMockOpenCode } from "../../src/mock/index.js";
import type { OpenCodeClient } from "../../src/opencode/client.js";
import { OpenCodeError } from "../../src/opencode/errors.js";
import { createProjectService } from "../../src/projects/service.js";

const passwordHash = await hashPassword("correct horse");

const openedHomes: string[] = [];
const openedMocks: MockOpenCode[] = [];
const openedServers: Server[] = [];

afterEach(async () => {
  for (const mock of openedMocks.splice(0)) await mock.close();
  for (const server of openedServers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const home of openedHomes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

type Fixture = {
  mock: MockOpenCode;
  conversations: ConversationService;
  aliceCtx: UserContext;
  bobCtx: UserContext;
};

async function setup(
  options: { ready?: boolean; cacheMs?: number; bobWithoutPassword?: boolean } = {},
): Promise<Fixture> {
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
    passwords: {
      "01": mock.password,
      ...(options.bobWithoutPassword ? {} : { "02": mock.password }),
    },
    ...(options.cacheMs !== undefined ? { cacheMs: options.cacheMs } : {}),
  });
  const aliceCtx = userContext(config, requireUser(config, "01"));
  const bobCtx = userContext(config, requireUser(config, "02"));
  await projects.list(aliceCtx); // creates the permanent default project
  await projects.create(aliceCtx, "Lab");
  await projects.list(bobCtx); // creates bob's default project
  return { mock, conversations, aliceCtx, bobCtx };
}

function requireUser(config: AppConfig, id: string): UserConfig {
  const user = config.users.find((candidate) => candidate.id === id);
  if (user === undefined) throw new Error(`missing user ${id}`);
  return user;
}

function mockSession(mock: MockOpenCode, id: string): MockSession {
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
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The first readiness() call starts the background probe; waits for it to land.
async function awaitReady(conversations: ConversationService, user: UserContext): Promise<void> {
  await eventually(() => expect(conversations.readiness(user)).toBe("ready"));
}

describe("ConversationService", () => {
  it("lists sessions per project, filters by search, and caches for the TTL", async () => {
    const s = await setup({ cacheMs: 25 });
    const dir = s.aliceCtx.projectDir("Lab");
    s.mock.control.seed({ id: "ses_alpha001", directory: dir, title: "Alpha" });
    s.mock.control.seed({ id: "ses_beta0001", directory: dir, title: "Beta" });
    s.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "child",
      parentID: "ses_alpha001",
    });
    s.mock.control.seed({
      id: "ses_bobonly1",
      directory: s.bobCtx.projectDir("default"),
      title: "Bob",
    });

    const list = await s.conversations.list(s.aliceCtx, "Lab");
    expect(list.map((summary) => summary.id)).toEqual(["ses_beta0001", "ses_alpha001"]);
    expect(list[0]).toMatchObject({ title: "Beta", state: "idle", outcome: null });
    expect(typeof list[0]?.updatedAt).toBe("number");

    const hits = await s.conversations.list(s.aliceCtx, "Lab", "beta");
    expect(hits.map((summary) => summary.id)).toEqual(["ses_beta0001"]);

    // An unfiltered repeat inside the TTL is served from the cache. The clock
    // is faked so a loaded host cannot stretch real time past the 25 ms TTL
    // between the cache fill and the repeat.
    const realNow = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(realNow);
    try {
      const listingRequests = (): number =>
        s.mock.control
          .requests()
          .filter((r) => r.method === "GET" && r.path.includes("/api/session?")).length;
      const before = listingRequests();
      expect(await s.conversations.list(s.aliceCtx, "Lab")).toEqual(list);
      expect(listingRequests()).toBe(before);
      vi.setSystemTime(realNow + 30); // past the 25 ms TTL the list is fetched again
      await s.conversations.list(s.aliceCtx, "Lab");
      expect(listingRequests()).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }

    // Projects and sessions of another user are never served.
    expect((await s.conversations.list(s.bobCtx, "default")).map((summary) => summary.id)).toEqual([
      "ses_bobonly1",
    ]);
    await expect(s.conversations.list(s.aliceCtx, "nope")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("excludes archived sessions from lists and search while direct reads still answer", async () => {
    const s = await setup({ cacheMs: 0 });
    const dir = s.aliceCtx.projectDir("Lab");
    s.mock.control.seed({ id: "ses_actv0001", directory: dir, title: "Live run" });
    s.mock.control.seed({ id: "ses_arco0001", directory: dir, title: "Archived run" });
    s.mock.control.archiveSession("ses_arco0001");

    expect((await s.conversations.list(s.aliceCtx, "Lab")).map((summary) => summary.id)).toEqual([
      "ses_actv0001",
    ]);
    expect(
      (await s.conversations.list(s.aliceCtx, "Lab", "run")).map((summary) => summary.id),
    ).toEqual(["ses_actv0001"]);
    expect(await s.conversations.list(s.aliceCtx, "Lab", "archived")).toEqual([]);

    // Every list read queried native OpenCode with archived=false.
    const listRequests = s.mock.control
      .requests()
      .filter(
        (request) =>
          request.method === "GET" &&
          request.path.includes("/api/session?") &&
          request.path.includes("directory="),
      );
    expect(listRequests.length).toBeGreaterThanOrEqual(3);
    for (const request of listRequests) expect(request.path).toContain("archived=false");

    // A root direct link still reads the archived conversation, and the sync
    // ownership check accepts it too.
    const direct = await s.conversations.get(s.aliceCtx, "Lab", "ses_arco0001");
    expect(direct).toMatchObject({ id: "ses_arco0001", title: "Archived run" });
    await expect(
      s.conversations.ensureConversation(s.aliceCtx, "Lab", "ses_arco0001"),
    ).resolves.toBeUndefined();

    // Unarchiving brings it back into the list.
    s.mock.control.unarchiveSession("ses_arco0001");
    expect(
      (await s.conversations.list(s.aliceCtx, "Lab")).map((summary) => summary.id).sort(),
    ).toEqual(["ses_actv0001", "ses_arco0001"]);
  });

  it("get assembles the conversation and appends the desk notice after a crash", async () => {
    const s = await setup();
    const dir = s.aliceCtx.projectDir("Lab");
    s.mock.control.seed({ id: "ses_detail001", directory: dir, title: "Detail" });
    const session = mockSession(s.mock, "ses_detail001");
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
    s.mock.control.seed({
      id: "ses_child001",
      directory: dir,
      title: "Research",
      parentID: "ses_detail001",
    });

    const idle = await s.conversations.get(s.aliceCtx, "Lab", "ses_detail001");
    expect(idle.state).toBe("idle");
    expect(idle.startedAt).toBeNull();
    expect(idle.messages.map((message) => message.role)).toEqual(["user", "assistant", "notice"]);
    conversationSchema.parse(idle);
    // The record names when the conversation was created and last updated.
    expect(idle.createdAt).toBe(session.time.created);
    expect(idle.updatedAt).toBe(session.time.updated);

    // A running turn with a queued second message and a pending form.
    s.mock.control.setBehavior("ses_detail001", () => new Promise(() => {}));
    await awaitReady(s.conversations, s.aliceCtx);
    await s.conversations.send(s.aliceCtx, "Lab", "ses_detail001", {
      text: "one",
      clientMessageId: "msg_first0001",
    });
    await s.conversations.send(s.aliceCtx, "Lab", "ses_detail001", {
      text: "two",
      clientMessageId: "msg_second01",
    });
    session.addForm({
      id: "frm_pending1",
      sessionID: "ses_detail001",
      title: "Pick",
      fields: [{ key: "mode", type: "string", title: "Mode" }],
    });
    const running = await s.conversations.get(s.aliceCtx, "Lab", "ses_detail001");
    expect(running.state).toBe("running");
    expect(running.pending).toMatchObject([{ id: "msg_second01", text: "two" }]);
    expect(typeof running.startedAt).toBe("number");
    const lastMessage = running.messages.at(-1);
    expect(lastMessage).toMatchObject({ role: "assistant", state: "streaming" });
    expect(running.forms).toHaveLength(1);
    expect(running.subagents).toHaveLength(1);
    expect(running.subagents[0]).toMatchObject({
      id: "ses_child001",
      title: "Research",
      state: "idle",
    });

    // crash(): the server was cut off mid-turn; no outcome was recorded.
    session.crash();
    const crashed = await s.conversations.get(s.aliceCtx, "Lab", "ses_detail001");
    expect(crashed.state).toBe("idle");
    expect(crashed.outcome).toBeNull();
    const notice = crashed.messages.at(-1);
    expect(notice).toMatchObject({
      role: "notice",
      outcome: "interrupted",
      error: null,
      source: "desk",
    });
    const assistant = [...crashed.messages]
      .reverse()
      .find((message) => message.role === "assistant");
    expect(assistant?.state).toBe("incomplete");
    expect(notice?.createdAt).toBe(assistant?.createdAt);

    // Refusals: unknown chat, other user's chat, other project's chat.
    await expect(s.conversations.get(s.aliceCtx, "Lab", "ses_missing1")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
    s.mock.control.seed({
      id: "ses_bobonly1",
      directory: s.bobCtx.projectDir("default"),
      title: "Bob",
    });
    await expect(s.conversations.get(s.aliceCtx, "Lab", "ses_bobonly1")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
    await expect(s.conversations.get(s.bobCtx, "default", "ses_detail001")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("a conversation longer than one page returns every message", async () => {
    const s = await setup();
    const dir = s.aliceCtx.projectDir("Lab");
    s.mock.control.seed({ id: "ses_long0001", directory: dir, title: "Long" });
    const session = mockSession(s.mock, "ses_long0001");
    // 120 stored messages, alternating user and assistant, all older than
    // the turn below: one page of the pinned server holds 50.
    for (let n = 1; n <= 120; n += 1) {
      const id = `msg_long${String(n).padStart(4, "0")}`;
      if (n % 2 === 1) {
        session.addMessage({
          id,
          type: "user",
          time: { created: 1_000 + n },
          text: `question ${n}`,
        });
      } else {
        session.addMessage({
          id,
          type: "assistant",
          time: { created: 1_000 + n, completed: 1_100 + n },
          content: [{ type: "text", text: `answer ${n}` }],
          finish: "stop",
        });
      }
    }
    // A hanging turn makes the conversation run on top of the long history.
    s.mock.control.setBehavior("ses_long0001", () => new Promise(() => {}));
    await awaitReady(s.conversations, s.aliceCtx);
    await s.conversations.send(s.aliceCtx, "Lab", "ses_long0001", {
      text: "the newest question",
      clientMessageId: "msg_latenew1",
    });

    const conversation = await s.conversations.get(s.aliceCtx, "Lab", "ses_long0001");
    // The whole stored history plus the live user message and the running reply.
    expect(conversation.messages).toHaveLength(122);
    expect(conversation.messages[0]).toMatchObject({ role: "user", text: "question 1" });
    expect(conversation.messages[119]).toMatchObject({ role: "assistant", id: "msg_long0120" });
    const lastUser = conversation.messages.findLast((message) => message.role === "user");
    expect(lastUser).toMatchObject({ id: "msg_latenew1" });
    const live = session.messages.find((message) => message.id === "msg_latenew1");
    // startedAt names the newest user message while the turn runs.
    expect(live?.type).toBe("user");
    expect(conversation.startedAt).toBe(live?.type === "user" ? live.time.created : undefined);
    conversationSchema.parse(conversation);
  });

  it("sendFirst creates the session in the project, is idempotent, and invalidates the list cache", async () => {
    const s = await setup();
    await awaitReady(s.conversations, s.aliceCtx);
    expect(await s.conversations.list(s.aliceCtx, "Lab")).toEqual([]);

    const first = await s.conversations.sendFirst(s.aliceCtx, "Lab", {
      text: "Hello agent",
      clientSessionId: "ses_fresh001",
      clientMessageId: "msg_first0001",
    });
    expect(first).toEqual({ id: "ses_fresh001" });
    const session = mockSession(s.mock, "ses_fresh001");
    expect(session.directory).toBe(s.aliceCtx.projectDir("Lab"));
    await eventually(() =>
      expect(session.messages.some((m) => m.type === "user" && m.id === "msg_first0001")).toBe(
        true,
      ),
    );

    const repeat = await s.conversations.sendFirst(s.aliceCtx, "Lab", {
      text: "Hello agent",
      clientSessionId: "ses_fresh001",
      clientMessageId: "msg_first0001",
    });
    expect(repeat).toEqual({ id: "ses_fresh001" });
    expect(
      session.messages.filter((m) => m.type === "user" && m.id === "msg_first0001"),
    ).toHaveLength(1);

    // The cached list is gone: the new conversation shows up on the next list.
    const after = await s.conversations.list(s.aliceCtx, "Lab");
    expect(after.map((summary) => summary.id)).toEqual(["ses_fresh001"]);

    // A client id that already belongs to another directory is refused before prompting.
    s.mock.control.seed({
      id: "ses_other001",
      directory: s.bobCtx.projectDir("default"),
      title: "Other",
    });
    await expect(
      s.conversations.sendFirst(s.aliceCtx, "Lab", {
        text: "hijack",
        clientSessionId: "ses_other001",
        clientMessageId: "msg_hijack01",
      }),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(mockSession(s.mock, "ses_other001").messages).toHaveLength(0);
  });

  it("refuses sends while OpenCode is not ready and when the password is missing", async () => {
    const s = await setup({ ready: false, bobWithoutPassword: true });
    expect(s.conversations.readiness(s.aliceCtx)).toBe("starting");
    await expect(
      s.conversations.sendFirst(s.aliceCtx, "Lab", {
        text: "x",
        clientSessionId: "ses_gate0001",
        clientMessageId: "msg_gate0001",
      }),
    ).rejects.toMatchObject({ status: 503, code: "opencode_not_ready" });
    s.mock.control.seed({
      id: "ses_gated001",
      directory: s.aliceCtx.projectDir("Lab"),
      title: "Gated",
    });
    await expect(
      s.conversations.send(s.aliceCtx, "Lab", "ses_gated001", {
        text: "x",
        clientMessageId: "msg_gate0002",
      }),
    ).rejects.toMatchObject({ status: 503, code: "opencode_not_ready" });
    // The readiness gate answered before any native session call.
    expect(s.mock.control.requests().filter((r) => r.method === "POST")).toHaveLength(0);

    // A user without a control password is permanently unavailable.
    expect(s.conversations.readiness(s.bobCtx)).toBe("unavailable");
    await expect(
      s.conversations.sendFirst(s.bobCtx, "default", {
        text: "x",
        clientSessionId: "ses_gate0002",
        clientMessageId: "msg_gate0003",
      }),
    ).rejects.toMatchObject({ status: 503, code: "opencode_not_ready" });
  });

  it("maps send failures to uncertain for lost and unanswered calls and to internal on a 409", async () => {
    const s = await setup();
    await awaitReady(s.conversations, s.aliceCtx);

    s.mock.control.failNext({ method: "POST", pathPart: "/prompt" }, { status: 500 });
    await expect(
      s.conversations.sendFirst(s.aliceCtx, "Lab", {
        text: "x",
        clientSessionId: "ses_faila001",
        clientMessageId: "msg_faila001",
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: "uncertain",
      message: "OpenCode did not confirm the message",
    });

    s.mock.control.failNext({ method: "POST", pathPart: "/api/session" }, { drop: true });
    await expect(
      s.conversations.sendFirst(s.aliceCtx, "Lab", {
        text: "x",
        clientSessionId: "ses_failb001",
        clientMessageId: "msg_failb001",
      }),
    ).rejects.toMatchObject({ status: 502, code: "uncertain" });

    // The same prompt id in a second session is a native conflict: a Desk fault.
    await s.conversations.sendFirst(s.aliceCtx, "Lab", {
      text: "a",
      clientSessionId: "ses_confA001",
      clientMessageId: "msg_shared01",
    });
    await expect(
      s.conversations.sendFirst(s.aliceCtx, "Lab", {
        text: "b",
        clientSessionId: "ses_confB001",
        clientMessageId: "msg_shared01",
      }),
    ).rejects.toMatchObject({ status: 500, code: "internal" });
  });

  it("answers 503 opencode_unavailable when the ownership read before a send fails", async () => {
    const s = await setup();
    await awaitReady(s.conversations, s.aliceCtx);
    s.mock.control.seed({
      id: "ses_ownrd01",
      directory: s.aliceCtx.projectDir("Lab"),
      title: "Owned",
    });

    // The read that checks the session's ownership fails; the answer is the
    // read failure table's 503, not the send table's uncertain and not a 500.
    s.mock.control.failNext(
      { method: "GET", pathPart: "/api/session/ses_ownrd01" },
      { status: 500 },
    );
    await expect(
      s.conversations.send(s.aliceCtx, "Lab", "ses_ownrd01", {
        text: "x",
        clientMessageId: "msg_ownrd01",
      }),
    ).rejects.toMatchObject({ status: 503, code: "opencode_unavailable" });
    // The send gate refused before any prompt left Desk.
    expect(
      s.mock.control.requests().filter((r) => r.method === "POST" && r.path.includes("/prompt")),
    ).toHaveLength(0);
  });

  it("answers 503 opencode_unavailable on reads when the server refuses or breaks", async () => {
    const s = await setup();
    const dir = s.aliceCtx.projectDir("Lab");
    s.mock.control.seed({ id: "ses_reader02", directory: dir, title: "Read" });

    for (const status of [401, 500]) {
      // A wrong or missing control password answers 401; any 5xx is a
      // broken server. Reads must say the server cannot be used.
      s.mock.control.failNext({ method: "GET", pathPart: "/api/session?" }, { status });
      await expect(s.conversations.list(s.aliceCtx, "Lab")).rejects.toMatchObject({
        status: 503,
        code: "opencode_unavailable",
      });

      s.mock.control.failNext({ method: "GET", pathPart: "/api/session/ses_reader02" }, { status });
      await expect(s.conversations.get(s.aliceCtx, "Lab", "ses_reader02")).rejects.toMatchObject({
        status: 503,
        code: "opencode_unavailable",
      });

      s.mock.control.failNext({ method: "GET", pathPart: "/api/session/ses_reader02" }, { status });
      await expect(s.conversations.stop(s.aliceCtx, "Lab", "ses_reader02")).rejects.toMatchObject({
        status: 503,
        code: "opencode_unavailable",
      });
    }

    // A plain 404 on get stays a missing conversation.
    await expect(s.conversations.get(s.aliceCtx, "Lab", "ses_missing1")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("answers 503 opencode_unavailable on reads when the server does not answer", async () => {
    // A server that accepts connections and never answers: the client's
    // timeout decides. The service's timeoutMs is the test seam; production
    // waits 30 seconds.
    const hanging = createServer((_req, _res) => {});
    hanging.on("connection", (socket) => {
      socket.on("error", () => {});
    });
    openedServers.push(hanging);
    await new Promise<void>((resolve) => hanging.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(hanging.address() as AddressInfo).port}`;

    const homeRoot = await mkdtemp(join(tmpdir(), "desk-conversations-"));
    openedHomes.push(homeRoot);
    const config: AppConfig = appConfigSchema.parse({
      homeRoot,
      users: [
        { username: "alice", id: "01", passwordHash, uid: 1001, gid: 2001, opencodeUrl: baseUrl },
      ],
    });
    const projects = createProjectService();
    const conversations = createConversationService({
      projects,
      passwords: { "01": "stub-pw" },
      timeoutMs: 40,
    });
    const aliceCtx = userContext(config, requireUser(config, "01"));
    await projects.create(aliceCtx, "Lab");

    await expect(conversations.list(aliceCtx, "Lab")).rejects.toMatchObject({
      status: 503,
      code: "opencode_unavailable",
    });
    await expect(conversations.get(aliceCtx, "Lab", "ses_reader03")).rejects.toMatchObject({
      status: 503,
      code: "opencode_unavailable",
    });
    await expect(conversations.stop(aliceCtx, "Lab", "ses_reader03")).rejects.toMatchObject({
      status: 503,
      code: "opencode_unavailable",
    });
  });

  it("answers 503 opencode_unavailable on reads without a control password and makes no request", async () => {
    const s = await setup({ bobWithoutPassword: true });
    const before = s.mock.control.requests().length;
    await expect(s.conversations.list(s.bobCtx, "default")).rejects.toMatchObject({
      status: 503,
      code: "opencode_unavailable",
    });
    await expect(s.conversations.get(s.bobCtx, "default", "ses_anything")).rejects.toMatchObject({
      status: 503,
      code: "opencode_unavailable",
    });
    await expect(s.conversations.stop(s.bobCtx, "default", "ses_anything")).rejects.toMatchObject({
      status: 503,
      code: "opencode_unavailable",
    });
    expect(s.mock.control.requests().length).toBe(before);
  });

  it("refuses a client session id that names a child session", async () => {
    const s = await setup();
    await awaitReady(s.conversations, s.aliceCtx);
    const dir = s.aliceCtx.projectDir("Lab");
    s.mock.control.seed({
      id: "ses_childid1",
      directory: dir,
      title: "Subagent run",
      parentID: "ses_parent01",
    });

    await expect(
      s.conversations.sendFirst(s.aliceCtx, "Lab", {
        text: "hijack",
        clientSessionId: "ses_childid1",
        clientMessageId: "msg_childid1",
      }),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    // The refusal happens before any prompt: the child session stays empty.
    expect(mockSession(s.mock, "ses_childid1").messages).toHaveLength(0);
  });

  it("maps a native LocationNotFoundError to 503 opencode_unavailable", async () => {
    // The mock server always accepts a session creation, so the documented
    // 404 LocationNotFoundError needs a small stub at the HTTP boundary.
    const requests: { method: string; path: string }[] = [];
    const stub = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        requests.push({ method: req.method ?? "", path: req.url ?? "" });
        if ((req.url ?? "").startsWith("/api/model")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "m" }] }));
          return;
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ _tag: "LocationNotFoundError", message: "unknown location" }));
      });
    });
    openedServers.push(stub);
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

    const homeRoot = await mkdtemp(join(tmpdir(), "desk-conversations-"));
    openedHomes.push(homeRoot);
    const config: AppConfig = appConfigSchema.parse({
      homeRoot,
      users: [
        { username: "alice", id: "01", passwordHash, uid: 1001, gid: 2001, opencodeUrl: baseUrl },
      ],
    });
    const projects = createProjectService();
    const conversations = createConversationService({ projects, passwords: { "01": "stub-pw" } });
    const aliceCtx = userContext(config, requireUser(config, "01"));
    await projects.create(aliceCtx, "Lab");
    await awaitReady(conversations, aliceCtx);

    await expect(
      conversations.sendFirst(aliceCtx, "Lab", {
        text: "x",
        clientSessionId: "ses_stub0001",
        clientMessageId: "msg_stub0001",
      }),
    ).rejects.toMatchObject({ status: 503, code: "opencode_unavailable" });
    expect(requests.some((r) => r.method === "POST" && r.path.startsWith("/api/session"))).toBe(
      true,
    );
  });
});

describe("ReadinessTracker", () => {
  function stubClient(listModels: () => Promise<number>): OpenCodeClient {
    return { listModels } as unknown as OpenCodeClient;
  }

  it("maps catalog answers to ready/starting and failures to the right state", async () => {
    const ready = new ReadinessTracker(
      stubClient(async () => 2),
      { pollMs: 5 },
    );
    expect(ready.state()).toBe("starting"); // initial state before the first probe lands
    expect(await ready.refresh()).toBe("ready");
    ready.dispose();

    const empty = new ReadinessTracker(
      stubClient(async () => 0),
      { pollMs: 5 },
    );
    expect(await empty.refresh()).toBe("starting");
    empty.dispose();

    const http503 = new ReadinessTracker(
      stubClient(async () => {
        throw new OpenCodeError("http", { status: 503 });
      }),
      { pollMs: 5 },
    );
    expect(await http503.refresh()).toBe("starting");
    http503.dispose();

    for (const failure of [
      new OpenCodeError("network", {}),
      new OpenCodeError("timeout", {}),
      new OpenCodeError("http", { status: 401 }),
    ]) {
      const tracker = new ReadinessTracker(
        stubClient(async () => {
          throw failure;
        }),
        { pollMs: 5 },
      );
      expect(await tracker.refresh()).toBe("unavailable");
      tracker.dispose();
    }
  });

  it("fires onChange only on changes", async () => {
    const seen: OpencodeState[] = [];
    let count = 0;
    const tracker = new ReadinessTracker(
      stubClient(async () => count),
      {
        pollMs: 5,
        onChange: (state) => seen.push(state),
      },
    );
    await tracker.refresh(); // 0 models: still starting, no change
    count = 2;
    await tracker.refresh();
    count = 0;
    await tracker.refresh();
    await tracker.refresh(); // no change twice in a row
    expect(seen).toEqual(["ready", "starting"]);
    tracker.dispose();
  });

  it("polls in the background until ready and then stops", async () => {
    let count = 0;
    let calls = 0;
    const tracker = new ReadinessTracker(
      stubClient(async () => {
        calls += 1;
        return count;
      }),
      { pollMs: 5 },
    );
    count = 2;
    await eventually(() => expect(tracker.state()).toBe("ready"));
    const settled = calls;
    await sleep(30);
    expect(calls).toBe(settled);
    tracker.dispose();
  });

  it("dispose stops the poll and freezes the state", async () => {
    let calls = 0;
    const tracker = new ReadinessTracker(
      stubClient(async () => {
        calls += 1;
        return 0;
      }),
      { pollMs: 5 },
    );
    await sleep(25); // a few background polls happened
    tracker.dispose();
    const settled = calls;
    expect(await tracker.refresh()).toBe("starting");
    await sleep(25);
    expect(calls).toBe(settled);
  });
});
