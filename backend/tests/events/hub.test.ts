// Integration tests for the live events hub. Every test drives its own mock
// OpenCode server and asserts the Desk events a browser subscriber receives:
// one upstream per user shared by all that user's subscribers, ids shaped like
// the conversation endpoints, and no event of another user.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  type AppConfig,
  appConfigSchema,
  type DeskEvent,
  deskEventSchema,
  type TurnOutcome,
  type UserConfig,
} from "@desk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/auth/passwords.js";
import { type UserContext, userContext } from "../../src/common/config.js";
import { ReadinessTracker } from "../../src/conversations/readiness.js";
import { messageId, sessionId } from "../../src/conversations/shaping.js";
import { EventsHub } from "../../src/events/hub.js";
import {
  ASK_QUESTION,
  type MockOpenCode,
  SUBAGENT_RUN,
  startMockOpenCode,
} from "../../src/mock/index.js";
import { OpenCodeClient } from "../../src/opencode/client.js";
import type { NativeEvent, SessionInfo } from "../../src/opencode/shapes.js";

const passwordHash = await hashPassword("correct horse");
const openedHomes: string[] = [];
const openedMocks: MockOpenCode[] = [];
const openedHubs: EventsHub[] = [];

afterEach(async () => {
  for (const hub of openedHubs.splice(0)) await hub.close();
  for (const mock of openedMocks.splice(0)) await mock.close();
  for (const home of openedHomes.splice(0)) await rm(home, { recursive: true, force: true });
});

type Recorded = { user: UserContext; connected: boolean };
type TurnEnd = { user: UserContext; projectId: string; outcome: TurnOutcome };
type ListDrop = { user: UserContext; projectId: string };

type Fixture = {
  config: AppConfig;
  mockFor: Map<string, MockOpenCode>;
  clientFor: Map<string, OpenCodeClient>;
  trackerFor: Map<string, ReadinessTracker>;
  users: Map<string, UserContext>;
  hub: EventsHub;
  alice: UserContext;
  bob: UserContext;
  upstreamStates: Recorded[];
  turnEnds: TurnEnd[];
  listDrops: ListDrop[];
  warnings: string[];
};

function requireUser(config: AppConfig, id: string): UserConfig {
  const user = config.users.find((candidate) => candidate.id === id);
  if (user === undefined) throw new Error(`missing user ${id}`);
  return user;
}

// Map reads in tests: a missing fixture entry is a broken test, not a value.
function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

// The app supplies this from ProjectService.resolveDir; the hub test only
// needs the containment rule.
function projectFor(user: UserContext, directory: string): string | null {
  const rel = relative(user.workspace, directory);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  const name = rel.split(sep)[0];
  return name === undefined || name.startsWith(".") ? null : name;
}

function sessionRecord(id: string, directory: string): SessionInfo {
  const now = Date.now();
  return {
    id,
    parentID: null,
    title: "Session",
    outcome: null,
    time: { created: now, updated: now },
    location: { directory },
  };
}

// A client for hub tests that need control over what OpenCode answers,
// independent of the mock's routes (the mock has no arbitrary event emitter).
function controlledClient(options: {
  events: NativeEvent[];
  sessions?: Map<string, SessionInfo>;
  getSession?: (id: string) => Promise<SessionInfo>;
}): OpenCodeClient {
  return {
    async *events(_types: readonly string[], opts: { signal?: AbortSignal } = {}) {
      for (const event of options.events) yield event;
      await new Promise<void>((resolve) => {
        if (opts.signal?.aborted === true) {
          resolve();
          return;
        }
        opts.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
    async getSession(id: string): Promise<SessionInfo> {
      if (options.getSession !== undefined) return options.getSession(id);
      const session = options.sessions?.get(id);
      if (session === undefined) throw new Error("missing session");
      return session;
    },
  } as unknown as OpenCodeClient;
}

function stubTracker(): ReadinessTracker {
  return {
    state: () => "unavailable",
    subscribe: () => () => {},
    refresh: async () => "unavailable",
    dispose: () => {},
  } as unknown as ReadinessTracker;
}

async function setup(
  options: { failFirstEventStream?: boolean; ready?: boolean } = {},
): Promise<Fixture> {
  const homeRoot = await mkdtemp(join(tmpdir(), "desk-events-hub-"));
  openedHomes.push(homeRoot);
  const aliceMock = await startMockOpenCode();
  const bobMock = await startMockOpenCode();
  openedMocks.push(aliceMock, bobMock);
  if (options.ready === false) {
    aliceMock.control.setReady(false);
    bobMock.control.setReady(false);
  }
  const config = appConfigSchema.parse({
    homeRoot,
    users: [
      {
        username: "alice",
        id: "01",
        passwordHash,
        uid: 1001,
        gid: 2001,
        opencodeUrl: aliceMock.url,
      },
      { username: "bob", id: "02", passwordHash, uid: 1002, gid: 2002, opencodeUrl: bobMock.url },
    ],
  });
  const alice = userContext(config, requireUser(config, "01"));
  const bob = userContext(config, requireUser(config, "02"));
  await mkdir(alice.projectDir("Lab"), { recursive: true });
  await mkdir(bob.projectDir("Lab"), { recursive: true });

  const mockFor = new Map([
    ["01", aliceMock],
    ["02", bobMock],
  ]);
  const clientFor = new Map([
    ["01", new OpenCodeClient({ baseUrl: aliceMock.url, password: aliceMock.password })],
    ["02", new OpenCodeClient({ baseUrl: bobMock.url, password: bobMock.password })],
  ]);
  const trackerFor = new Map([
    ["01", new ReadinessTracker(must(clientFor.get("01"), "alice client"), { pollMs: 200 })],
    ["02", new ReadinessTracker(must(clientFor.get("02"), "bob client"), { pollMs: 200 })],
  ]);
  const users = new Map([
    ["01", alice],
    ["02", bob],
  ]);

  const upstreamStates: Recorded[] = [];
  const turnEnds: TurnEnd[] = [];
  const listDrops: ListDrop[] = [];
  const warnings: string[] = [];
  const hub = new EventsHub({
    clientFor: (user) => must(clientFor.get(user.config.id), "client"),
    readinessFor: (user) => must(trackerFor.get(user.config.id), "tracker"),
    userFor: (userId) => users.get(userId),
    projectForDirectory: (user, directory) => projectFor(user, directory),
    log: (message) => warnings.push(message),
    onUpstreamState: (user, connected) => upstreamStates.push({ user, connected }),
    upstream: { reconnectDelayMs: () => 25 },
  });
  openedHubs.push(hub);
  hub.hooks.onTurnEnd = (user, projectId, outcome) => turnEnds.push({ user, projectId, outcome });
  hub.hooks.onSummaryChanged = (user, projectId) => listDrops.push({ user, projectId });

  if (options.failFirstEventStream === true) {
    // The next GET /api/event is dropped before it connects; the hub must
    // report the failure and reconnect.
    aliceMock.control.failNext({ method: "GET", pathPart: "/api/event" }, { drop: true });
  }
  hub.register(alice);
  hub.register(bob);
  return {
    config,
    mockFor,
    clientFor,
    trackerFor,
    users,
    hub,
    alice,
    bob,
    upstreamStates,
    turnEnds,
    listDrops,
    warnings,
  };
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

async function awaitUpstream(mock: MockOpenCode): Promise<void> {
  await eventually(() => expect(mock.control.openStreams()).toBe(1));
}

type ConversationUpdated = Extract<DeskEvent, { type: "conversation.updated" }>;
type ConversationsChanged = Extract<DeskEvent, { type: "conversations.changed" }>;
type TextDelta = Extract<DeskEvent, { type: "text.delta" }>;
type MessageUpdated = Extract<DeskEvent, { type: "message.updated" }>;
type FormsUpdated = Extract<DeskEvent, { type: "forms.updated" }>;
type SubagentsUpdated = Extract<DeskEvent, { type: "subagents.updated" }>;
type StatusEvent = Extract<DeskEvent, { type: "opencode.status" }>;
type FilesChanged = Extract<DeskEvent, { type: "files.changed" }>;

const conversationUpdates = (events: DeskEvent[]): ConversationUpdated[] =>
  events.filter((event): event is ConversationUpdated => event.type === "conversation.updated");
const conversationsChanges = (events: DeskEvent[]): ConversationsChanged[] =>
  events.filter((event): event is ConversationsChanged => event.type === "conversations.changed");
const textDeltas = (events: DeskEvent[]): TextDelta[] =>
  events.filter((event): event is TextDelta => event.type === "text.delta");
const messageUpdates = (events: DeskEvent[]): MessageUpdated[] =>
  events.filter((event): event is MessageUpdated => event.type === "message.updated");
const formsUpdates = (events: DeskEvent[]): FormsUpdated[] =>
  events.filter((event): event is FormsUpdated => event.type === "forms.updated");
const subagentsUpdates = (events: DeskEvent[]): SubagentsUpdated[] =>
  events.filter((event): event is SubagentsUpdated => event.type === "subagents.updated");
const statusEvents = (events: DeskEvent[]): StatusEvent[] =>
  events.filter((event): event is StatusEvent => event.type === "opencode.status");
const fileChanges_ = (events: DeskEvent[]): FilesChanged[] =>
  events.filter((event): event is FilesChanged => event.type === "files.changed");

// A browser stand-in: reads the subscription in the background and lets a
// test wait for an event without depending on timing.
class Collector {
  readonly events: DeskEvent[] = [];
  ended = false;
  private readonly subscription: AsyncGenerator<DeskEvent> & { close(): void };

  constructor(hub: EventsHub, user: UserContext) {
    this.subscription = hub.subscribe(user);
    void (async () => {
      try {
        for await (const event of this.subscription) this.events.push(event);
      } finally {
        this.ended = true;
      }
    })().catch(() => {});
  }

  close(): void {
    this.subscription.close();
  }

  async waitFor(
    check: (events: DeskEvent[]) => boolean,
    label: string,
    timeoutMs = 4000,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check(this.events)) {
      if (Date.now() > deadline) {
        throw new Error(
          `timed out waiting for ${label}; received ${
            this.events.map((event) => event.type).join(", ") || "nothing"
          }`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

describe("events hub", () => {
  it("forwards a file change inside a project and emits nothing for one outside", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);

    mock.control.touchFile(lab, "notes.md", "add");
    await collector.waitFor((events) => fileChanges_(events).length === 1, "files.changed");
    expect(fileChanges_(collector.events)[0]).toEqual({
      type: "files.changed",
      project: "Lab",
      path: "notes.md",
    });

    // A change outside every project carries no project id: no frame, no
    // hook. The in-project change that follows proves the outside one was
    // processed and dropped, not left pending.
    const outside = join(tmpdir(), "opencode-task4-outside");
    mock.control.touchFile(outside, "x.txt", "change");
    mock.control.touchFile(lab, "more.md", "add");
    await collector.waitFor((events) => fileChanges_(events).length === 2, "second files.changed");
    expect(fileChanges_(collector.events)).toEqual([
      { type: "files.changed", project: "Lab", path: "notes.md" },
      { type: "files.changed", project: "Lab", path: "more.md" },
    ]);
    collector.close();
  });

  it("emits conversations.changed and drops the list on session.archived and session.unarchived", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);
    const session = mock.control.seed({ id: "ses_archv001", directory: lab, title: "Moved out" });
    await collector.waitFor(
      (events) =>
        conversationUpdates(events).some(
          (event) => event.conversation.id === sessionId(session.id),
        ),
      "the new conversation's summary",
    );
    f.listDrops.splice(0);

    mock.control.archiveSession(session.id);
    await collector.waitFor(
      (events) => conversationsChanges(events).length === 1,
      "conversations.changed after archiving",
    );
    expect(conversationsChanges(collector.events)[0]).toEqual({
      type: "conversations.changed",
      project: "Lab",
    });
    // The cache was dropped before the frame reached the subscriber, and an
    // open conversation was not removed: archiving is not deletion.
    expect(f.listDrops).toEqual([{ user: f.alice, projectId: "Lab" }]);
    expect(collector.events.some((event) => event.type === "conversation.deleted")).toBe(false);

    mock.control.unarchiveSession(session.id);
    await collector.waitFor(
      (events) => conversationsChanges(events).length === 2,
      "conversations.changed after unarchiving",
    );
    expect(conversationsChanges(collector.events)[1]).toEqual({
      type: "conversations.changed",
      project: "Lab",
    });
    expect(f.listDrops).toEqual([
      { user: f.alice, projectId: "Lab" },
      { user: f.alice, projectId: "Lab" },
    ]);
    expect(f.warnings).toEqual([]);
    collector.close();
  });

  it("emits conversation.updated when a conversation is renamed", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_rename01", directory: lab, title: "First" });
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);

    mock.control.renameSession(session.id, "Renamed");
    await collector.waitFor(
      (events) =>
        conversationUpdates(events).some(
          (event) => event.conversation.id === sessionId(session.id),
        ) && conversationUpdates(events).some((event) => event.conversation.title === "Renamed"),
      "the renamed conversation",
    );
    const update = conversationUpdates(collector.events).find(
      (event) => event.conversation.title === "Renamed",
    );
    expect(update?.conversation).toMatchObject({
      id: sessionId(session.id),
      title: "Renamed",
      state: "idle",
      outcome: null,
    });
    collector.close();
  });

  it("streams one turn: running summary, deltas, the complete message, idle summary, one turn end", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const text = "Streamed reply from the hub test.";
    const session = mock.control.seed({ id: "ses_turn0001", directory: lab, title: "Turn" });
    session.script([{ type: "text", text, chunkSize: 5, delayMs: 5 }]);
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);

    await must(f.clientFor.get("01"), "alice client").prompt(session.id, {
      id: "msg_turn0001",
      text: "go",
      delivery: "steer",
    });

    await collector.waitFor(
      (events) =>
        conversationUpdates(events).some((event) => event.conversation.state === "running"),
      "the running summary",
    );
    await collector.waitFor(
      (events) =>
        conversationUpdates(events).some(
          (event) =>
            event.conversation.state === "idle" && event.conversation.outcome === "succeeded",
        ),
      "the idle summary",
    );
    await collector.waitFor(
      (events) =>
        messageUpdates(events).some(
          (event) => event.message.role === "assistant" && event.message.state === "complete",
        ),
      "the complete message",
    );

    const assistant = session.messages.find((message) => message.type === "assistant");
    expect(assistant).toBeDefined();
    if (assistant === undefined) return;

    const deltas = textDeltas(collector.events);
    expect(deltas.map((event) => event.delta).join("")).toBe(text);
    for (const delta of deltas) {
      expect(delta.conversationId).toBe(sessionId(session.id));
      expect(delta.messageId).toBe(messageId(assistant.id));
    }

    const complete = messageUpdates(collector.events).find(
      (event) => event.message.role === "assistant" && event.message.state === "complete",
    );
    expect(complete?.conversationId).toBe(sessionId(session.id));
    expect(complete?.message.id).toBe(messageId(assistant.id));
    const parts = complete?.message.role === "assistant" ? complete.message.parts : [];
    expect(parts).toEqual([{ type: "text", text }]);

    const idle = conversationUpdates(collector.events).filter(
      (event) => event.conversation.state === "idle" && event.conversation.outcome === "succeeded",
    );
    expect(idle).toHaveLength(1);
    expect(idle[0]?.conversation.id).toBe(sessionId(session.id));
    // The terminal execution event owns the turn end; the idle summary can
    // reach the collector before it, so wait for the hook itself.
    await eventually(() => expect(f.turnEnds).toHaveLength(1));
    expect(f.turnEnds).toEqual([{ user: f.alice, projectId: "Lab", outcome: "succeeded" }]);
    for (const event of collector.events) {
      expect(deskEventSchema.safeParse(event).success).toBe(true);
    }
    collector.close();
  });

  it("emits pending.updated when a message is queued and again when it is delivered", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_pending1", directory: lab, title: "Pending" });
    mock.control.setBehavior(session.id, () => new Promise(() => {}));
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);
    const client = must(f.clientFor.get("01"), "alice client");

    await client.prompt(session.id, {
      id: "msg_pending01",
      text: "first",
      delivery: "steer",
    });
    await client.prompt(session.id, {
      id: "msg_pending02",
      text: "second while running",
      delivery: "steer",
    });
    await collector.waitFor(
      (events) =>
        events.some(
          (event) =>
            event.type === "pending.updated" &&
            event.conversationId === sessionId(session.id) &&
            event.pending.some(
              (item) => item.id === "msg_pending02" && item.text === "second while running",
            ),
        ),
      "pending.updated with the queued message",
    );

    const before = collector.events.length;
    session.finish("succeeded");
    await collector.waitFor((events) => {
      const after = events.slice(before);
      const delivered = after.some(
        (event) =>
          event.type === "message.updated" &&
          event.message.role === "user" &&
          event.message.id === "msg_pending02",
      );
      const cleared = after.some(
        (event) => event.type === "pending.updated" && event.pending.length === 0,
      );
      return delivered && cleared;
    }, "the delivered message and its cleared pending list");
    collector.close();
  });

  it("emits forms.updated when the agent asks a question", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_form0001", directory: lab, title: "Ask" });
    session.script(structuredClone(ASK_QUESTION));
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);

    await must(f.clientFor.get("01"), "alice client").prompt(session.id, {
      id: "msg_form0001",
      text: "ask",
      delivery: "steer",
    });

    await collector.waitFor(
      (events) => formsUpdates(events).some((event) => event.forms.length === 1),
      "the question form",
    );
    const update = formsUpdates(collector.events).find((event) => event.forms.length === 1);
    expect(update?.conversationId).toBe(sessionId(session.id));
    expect(update?.forms[0]).toMatchObject({ title: "Pick one" });
    expect(update?.forms[0]?.fields).toHaveLength(4);
    collector.close();
  });

  it("reports a child session through subagents.updated and never as a conversation", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_parent01", directory: lab, title: "Parent" });
    session.script(structuredClone(SUBAGENT_RUN));
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);

    await must(f.clientFor.get("01"), "alice client").prompt(session.id, {
      id: "msg_parent01",
      text: "go",
      delivery: "steer",
    });

    await collector.waitFor(
      (events) =>
        subagentsUpdates(events).some((event) =>
          event.subagents.some((child) => child.state === "running"),
        ),
      "the running subagent",
    );
    await collector.waitFor(
      (events) =>
        subagentsUpdates(events).some(
          (event) => event.subagents.length === 1 && event.subagents[0]?.state === "idle",
        ),
      "the idle subagent",
    );

    const childId = session.children[0];
    expect(childId).toBeDefined();
    if (childId === undefined) return;
    const shapedChild = sessionId(childId);
    for (const event of subagentsUpdates(collector.events)) {
      expect(event.conversationId).toBe(sessionId(session.id));
      for (const child of event.subagents) expect(child.id).toBe(shapedChild);
    }
    for (const event of collector.events) {
      if (event.type === "conversation.updated") {
        expect(event.conversation.id).not.toBe(shapedChild);
      }
      if (
        event.type === "message.updated" ||
        event.type === "text.delta" ||
        event.type === "forms.updated" ||
        event.type === "subagents.updated"
      ) {
        expect(event.conversationId).not.toBe(shapedChild);
      }
    }
    collector.close();
  });

  it("shares one upstream between subscribers of the same user", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_shared01", directory: lab, title: "Shared" });
    const first = new Collector(f.hub, f.alice);
    const second = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);
    expect(mock.control.openStreams()).toBe(1);

    mock.control.renameSession(session.id, "Both");
    for (const collector of [first, second]) {
      await collector.waitFor(
        (events) =>
          conversationUpdates(events).some((event) => event.conversation.title === "Both"),
        "the shared rename",
      );
      collector.close();
    }
  });

  it("never forwards another user's events", async () => {
    const f = await setup();
    const aliceMock = must(f.mockFor.get("01"), "alice mock");
    const bobMock = must(f.mockFor.get("02"), "bob mock");
    const bobSession = bobMock.control.seed({
      id: "ses_bobonly1",
      directory: f.bob.projectDir("Lab"),
      title: "Bob private",
    });
    const alice = new Collector(f.hub, f.alice);
    const bob = new Collector(f.hub, f.bob);
    await awaitUpstream(aliceMock);
    await awaitUpstream(bobMock);

    bobMock.control.renameSession(bobSession.id, "Bob renamed");
    await bob.waitFor(
      (events) =>
        conversationUpdates(events).some(
          (event) =>
            event.conversation.id === sessionId(bobSession.id) &&
            event.conversation.title === "Bob renamed",
        ),
      "bob's own update",
    );
    expect(
      conversationUpdates(alice.events).some(
        (event) => event.conversation.id === sessionId(bobSession.id),
      ),
    ).toBe(false);
    alice.close();
    bob.close();
  });

  it("reconnects after a dropped upstream and reports the connection state", async () => {
    const f = await setup({ failFirstEventStream: true });
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_reconn01", directory: lab, title: "Before" });
    const collector = new Collector(f.hub, f.alice);

    await eventually(() => expect(mock.control.openStreams()).toBe(1));
    await eventually(() =>
      expect(
        f.upstreamStates.filter((state) => state.user === f.alice).map((state) => state.connected),
      ).toEqual([false, true]),
    );
    mock.control.renameSession(session.id, "After");
    await collector.waitFor(
      (events) => conversationUpdates(events).some((event) => event.conversation.title === "After"),
      "an event after the reconnect",
    );
    collector.close();
  });

  it("reports readiness changes as opencode.status", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const tracker = must(f.trackerFor.get("01"), "alice tracker");
    const collector = new Collector(f.hub, f.alice);
    await eventually(() => expect(tracker.state()).toBe("ready"));

    mock.control.setReady(false);
    await tracker.refresh();
    await collector.waitFor(
      (events) => statusEvents(events).some((event) => event.state === "starting"),
      "opencode.status starting",
    );
    mock.control.setReady(true);
    await collector.waitFor(
      (events) => statusEvents(events).some((event) => event.state === "ready"),
      "opencode.status ready",
      3000,
    );
    collector.close();
  });

  it("drops an event whose shape helper throws, warning with the type only", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const bad = mock.control.seed({ id: "ses_bad", directory: lab, title: "Bad" });
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);

    mock.control.renameSession(bad.id, "Bad renamed");
    await eventually(() => expect(f.warnings).toHaveLength(1));
    expect(f.warnings[0]).toBe("dropped a session.renamed event after an error");
    expect(conversationUpdates(collector.events)).toEqual([]);

    // The bad event did not kill the stream: the next valid event arrives.
    const good = mock.control.seed({ id: "ses_good0001", directory: lab, title: "Good" });
    mock.control.renameSession(good.id, "Good renamed");
    await collector.waitFor(
      (events) =>
        conversationUpdates(events).some((event) => event.conversation.title === "Good renamed"),
      "the next valid event",
    );
    expect(f.warnings).toHaveLength(1);
    collector.close();
  });

  it("drops a frame and a turn end when the refetched session lies outside the workspace", async () => {
    const f = await setup();
    const inside = f.alice.projectDir("Lab");
    const outside = join(tmpdir(), "opencode-task4-outside-session");
    const sessions = new Map([
      ["ses_outside001", sessionRecord("ses_outside001", outside)],
      ["ses_inside001", sessionRecord("ses_inside001", inside)],
    ]);
    const hub = new EventsHub({
      clientFor: () =>
        controlledClient({
          events: [
            {
              type: "session.execution.succeeded",
              data: { sessionID: "ses_outside001" },
              location: { directory: inside },
            },
            {
              type: "session.renamed",
              data: { sessionID: "ses_inside001", title: "Inside" },
              location: { directory: inside },
            },
          ],
          sessions,
        }),
      readinessFor: () => stubTracker(),
      userFor: (userId) => (userId === f.alice.config.id ? f.alice : undefined),
      projectForDirectory: () => null,
      log: () => {},
      upstream: { reconnectDelayMs: () => 5 },
    });
    openedHubs.push(hub);
    const turnEnds: TurnOutcome[] = [];
    hub.hooks.onTurnEnd = (_user, _directory, outcome) => turnEnds.push(outcome);
    const collector = new Collector(hub, f.alice);

    await collector.waitFor(
      (events) =>
        conversationUpdates(events).some(
          (event) => event.conversation.id === sessionId("ses_inside001"),
        ),
      "the contained rename",
    );
    expect(
      conversationUpdates(collector.events).some(
        (event) => event.conversation.id === sessionId("ses_outside001"),
      ),
    ).toBe(false);
    expect(turnEnds).toEqual([]);
    collector.close();
  });

  // The rule the list cache hangs on: whenever the hub is about to tell the
  // page that a root session's summary changed, the cached list of that
  // session's project is dropped first — the turn's start, its three ends,
  // the idle reminder, and a rename alike. A refetch that brings an unchanged
  // summary drops nothing, and a session in no project has no list to drop.
  it("drops a project's list when a root session's summary changes, and only then", async () => {
    const f = await setup();
    const lab = f.alice.projectDir("Lab");
    const root = f.alice.workspace; // inside the workspace, in no project
    const sessions = new Map<string, SessionInfo>([
      ["ses_start001", sessionRecord("ses_start001", lab)],
      ["ses_ok000001", sessionRecord("ses_ok000001", lab)],
      ["ses_fail0001", { ...sessionRecord("ses_fail0001", lab), outcome: "failed" }],
      ["ses_intr0001", { ...sessionRecord("ses_intr0001", lab), outcome: "interrupted" }],
      ["ses_idle0001", sessionRecord("ses_idle0001", lab)],
      ["ses_rename01", sessionRecord("ses_rename01", lab)],
      ["ses_root0001", sessionRecord("ses_root0001", root)],
    ]);
    const events: NativeEvent[] = [
      {
        type: "session.execution.started",
        data: { sessionID: "ses_start001" },
        location: { directory: lab },
      },
      {
        type: "session.execution.succeeded",
        data: { sessionID: "ses_ok000001" },
        location: { directory: lab },
      },
      {
        type: "session.execution.failed",
        data: { sessionID: "ses_fail0001" },
        location: { directory: lab },
      },
      {
        type: "session.execution.interrupted",
        data: { sessionID: "ses_intr0001" },
        location: { directory: lab },
      },
      { type: "session.idle", data: { sessionID: "ses_idle0001" }, location: { directory: lab } },
      {
        type: "session.renamed",
        data: { sessionID: "ses_rename01", title: "Renamed" },
        location: { directory: lab },
      },
      // A second idle for the unchanged session: the refetched summary is the
      // same, so neither a second frame nor a drop follows.
      { type: "session.idle", data: { sessionID: "ses_idle0001" }, location: { directory: lab } },
      // A summary change in no project: the page is told, no list is dropped.
      // It is the last event, so its frame proves the queue ran to the end.
      {
        type: "session.renamed",
        data: { sessionID: "ses_root0001", title: "Root renamed" },
        location: { directory: root },
      },
    ];
    const hub = new EventsHub({
      clientFor: () => controlledClient({ events, sessions }),
      readinessFor: () => stubTracker(),
      userFor: (userId) => (userId === f.alice.config.id ? f.alice : undefined),
      projectForDirectory: (user, directory) => projectFor(user, directory),
      log: () => {},
      upstream: { reconnectDelayMs: () => 5 },
    });
    openedHubs.push(hub);
    // The same observation the fixture's hub carries: every drop, with the
    // user and project it names.
    hub.hooks.onSummaryChanged = (user, projectId) => f.listDrops.push({ user, projectId });
    const collector = new Collector(hub, f.alice);

    // The hub tells the page from the refetched session, not from the event's
    // payload, so the last frame is the root session's own summary — and its
    // arrival means every earlier event was processed before it.
    await collector.waitFor(
      (collected) =>
        conversationUpdates(collected).some(
          (event) => event.conversation.id === sessionId("ses_root0001"),
        ),
      "the summary of the session in no project",
    );

    // One drop per summary change in the project — the turn's start, its
    // succeeded, failed, and interrupted ends, the idle reminder, and the
    // rename — each naming the session's project to the user it belongs to.
    expect(f.listDrops).toHaveLength(6);
    expect(f.listDrops.map((drop) => drop.projectId)).toEqual([
      "Lab",
      "Lab",
      "Lab",
      "Lab",
      "Lab",
      "Lab",
    ]);
    expect(f.listDrops.every((drop) => drop.user === f.alice)).toBe(true);
    // The unchanged refetch produced exactly one frame, not a second.
    expect(
      conversationUpdates(collector.events).filter(
        (event) => event.conversation.id === sessionId("ses_idle0001"),
      ),
    ).toHaveLength(1);
    collector.close();
  });

  it("writes nothing and calls no hook when close() lands during a refetch", async () => {
    const f = await setup();
    const inside = f.alice.projectDir("Lab");
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: (session: SessionInfo) => void;
    const pending = new Promise<SessionInfo>((resolve) => {
      release = resolve;
    });
    const hub = new EventsHub({
      clientFor: () =>
        controlledClient({
          events: [
            {
              type: "session.execution.succeeded",
              data: { sessionID: "ses_terminal01" },
              location: { directory: inside },
            },
          ],
          getSession: () => {
            markStarted();
            return pending;
          },
        }),
      readinessFor: () => stubTracker(),
      userFor: (userId) => (userId === f.alice.config.id ? f.alice : undefined),
      projectForDirectory: () => null,
      log: () => {},
    });
    openedHubs.push(hub);
    const turnEnds: TurnOutcome[] = [];
    hub.hooks.onTurnEnd = (_user, _directory, outcome) => turnEnds.push(outcome);
    const collector = new Collector(hub, f.alice);

    await started;
    await hub.close();
    release(sessionRecord("ses_terminal01", inside));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(turnEnds).toEqual([]);
    expect(conversationUpdates(collector.events)).toEqual([]);
  });

  it("closes a subscriber that stops reading past the buffer cap", async () => {
    const f = await setup();
    const inside = f.alice.projectDir("Lab");
    const changes: NativeEvent[] = Array.from({ length: 8 }, () => ({
      type: "filesystem.changed",
      data: { file: "a.txt", event: "add" },
      location: { directory: inside },
    }));
    const hub = new EventsHub({
      clientFor: () => controlledClient({ events: changes }),
      readinessFor: () => stubTracker(),
      userFor: (userId) => (userId === f.alice.config.id ? f.alice : undefined),
      projectForDirectory: () => "Lab",
      log: () => {},
      maxSubscriberBytes: 300,
    });
    openedHubs.push(hub);
    const reader = new Collector(hub, f.alice);
    // This subscriber never reads, so its buffer grows until the cap closes it.
    const stalled = hub.subscribe(f.alice);

    await reader.waitFor(
      (events) => fileChanges_(events).length === changes.length,
      "all file changes",
    );
    expect((await stalled.next()).done).toBe(true);
    reader.close();
  });

  it("stops every upstream and closes subscribers on close", async () => {
    const f = await setup();
    const aliceMock = must(f.mockFor.get("01"), "alice mock");
    const bobMock = must(f.mockFor.get("02"), "bob mock");
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(aliceMock);
    await awaitUpstream(bobMock);

    await f.hub.close();
    await eventually(() => expect(aliceMock.control.openStreams()).toBe(0));
    await eventually(() => expect(bobMock.control.openStreams()).toBe(0));
    await eventually(() => expect(collector.ended).toBe(true));
  });

  // --- the hub's text entries (fix 11) -----------------------------------------

  // A client for the text-entry tests: events arrive in order on a stream
  // that stays open until its abort signal fires, and the message reads answer
  // what the test prepared — mid-turn, where the stored text can sit empty or
  // behind the stream while the server buffers the part.
  function entryClient(options: {
    events: NativeEvent[];
    directory: string;
    session: (id: string) => SessionInfo;
    listed?: { id: string; type: string }[];
    messages?: Map<string, unknown>;
  }): OpenCodeClient {
    return {
      async *events(_types: readonly string[], opts: { signal?: AbortSignal } = {}) {
        for (const event of options.events) yield event;
        await new Promise<void>((resolve) => {
          if (opts.signal?.aborted === true) {
            resolve();
            return;
          }
          opts.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      async getSession(id: string): Promise<SessionInfo> {
        return options.session(id);
      },
      async listMessages() {
        return options.listed ?? [];
      },
      async getMessage(_sessionId: string, messageId: string): Promise<unknown> {
        const stored = options.messages?.get(messageId);
        if (stored === undefined) throw new Error(`no stored message ${messageId}`);
        return stored;
      },
      async listForms(): Promise<unknown[]> {
        return [];
      },
      async listChildren(): Promise<SessionInfo[]> {
        return [];
      },
    } as unknown as OpenCodeClient;
  }

  function entryHub(
    f: Fixture,
    client: OpenCodeClient,
    hooks: { onSummaryChanged?: (user: UserContext, projectId: string) => void } = {},
  ): EventsHub {
    const hub = new EventsHub({
      clientFor: () => client,
      readinessFor: () => stubTracker(),
      userFor: (userId) => (userId === f.alice.config.id ? f.alice : undefined),
      projectForDirectory: (user, directory) => projectFor(user, directory),
      log: f.warnings.push,
      upstream: { reconnectDelayMs: () => 5 },
    });
    openedHubs.push(hub);
    if (hooks.onSummaryChanged !== undefined) hub.hooks.onSummaryChanged = hooks.onSummaryChanged;
    return hub;
  }

  // A stored assistant record the way the recorded server keeps one mid-turn:
  // the in-progress text part exists with empty text, a tool part after it.
  function storedAssistant(id: string, content: unknown[]): Record<string, unknown> {
    const now = Date.now();
    return {
      id,
      type: "assistant",
      time: { created: now },
      agent: "build",
      model: { id: "mock/model-0", providerID: "mock" },
      content,
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    };
  }

  const textEvent = (
    type: string,
    sessionID: string,
    directory: string,
    extra: Record<string, unknown>,
  ): NativeEvent => ({
    type,
    data: { sessionID, ...extra },
    location: { directory },
  });

  it("keeps each text part and places it in every snapshot while the turn runs", async () => {
    const f = await setup();
    const dir = f.alice.projectDir("Lab");
    const _session = sessionRecord("ses_place001", dir);
    const stored = new Map<string, unknown>([
      [
        "msg_place001",
        storedAssistant("msg_place001", [
          { type: "text", text: "" },
          {
            type: "tool",
            id: "toolu_1",
            name: "read",
            executed: true,
            state: { status: "running", input: {}, metadata: {} },
            time: { created: Date.now() },
          },
        ]),
      ],
      ["msg_place002", storedAssistant("msg_place002", [{ type: "text", text: "" }])],
      ["msg_place003", storedAssistant("msg_place003", [{ type: "text", text: "" }])],
    ]);
    const ses = "ses_place001";
    const events: NativeEvent[] = [
      // Part 0 streams two pieces; the stored part stays empty the whole time.
      textEvent("session.text.started", ses, dir, {
        assistantMessageID: "msg_place001",
        ordinal: 0,
      }),
      textEvent("session.text.delta", ses, dir, {
        assistantMessageID: "msg_place001",
        ordinal: 0,
        delta: "Hel",
      }),
      textEvent("session.text.delta", ses, dir, {
        assistantMessageID: "msg_place001",
        ordinal: 0,
        delta: "lo",
      }),
      // A tool snapshot while part 0 streams: the entry's text replaces the
      // stored empty part.
      textEvent("session.tool.called", ses, dir, {
        assistantMessageID: "msg_place001",
        id: "toolu_1",
        input: {},
        executed: true,
      }),
      // Part 1 begins; the stored message holds no second text part yet.
      textEvent("session.text.started", ses, dir, {
        assistantMessageID: "msg_place001",
        ordinal: 1,
      }),
      textEvent("session.text.delta", ses, dir, {
        assistantMessageID: "msg_place001",
        ordinal: 1,
        delta: " nex",
      }),
      textEvent("session.tool.success", ses, dir, {
        assistantMessageID: "msg_place001",
        id: "toolu_1",
        content: [],
        executed: true,
      }),
      // A delta with no started opens the entry begun elsewhere on part 0 of
      // the next message; its text is not placed until its end event.
      textEvent("session.text.delta", ses, dir, {
        assistantMessageID: "msg_place002",
        ordinal: 0,
        delta: "XYZ",
      }),
      textEvent("session.tool.called", ses, dir, {
        assistantMessageID: "msg_place002",
        id: "toolu_2",
        input: {},
        executed: true,
      }),
      textEvent("session.text.ended", ses, dir, {
        assistantMessageID: "msg_place002",
        ordinal: 0,
        text: "XYZW",
      }),
      // Later snapshots still carry the entries, until the turn ends.
      textEvent("session.tool.called", ses, dir, {
        assistantMessageID: "msg_place001",
        id: "toolu_1",
        input: {},
        executed: true,
      }),
      textEvent("session.execution.succeeded", ses, dir, {}),
      // After the turn's end the entries are gone: a fresh delta opens an
      // entry begun elsewhere, and the snapshot shows the stored text again.
      textEvent("session.text.delta", ses, dir, {
        assistantMessageID: "msg_place001",
        ordinal: 0,
        delta: " more",
      }),
      textEvent("session.tool.called", ses, dir, {
        assistantMessageID: "msg_place001",
        id: "toolu_1",
        input: {},
        executed: true,
      }),
      // The same through session.idle on a third message.
      textEvent("session.text.started", ses, dir, {
        assistantMessageID: "msg_place003",
        ordinal: 0,
      }),
      textEvent("session.text.delta", ses, dir, {
        assistantMessageID: "msg_place003",
        ordinal: 0,
        delta: "kept",
      }),
      textEvent("session.idle", ses, dir, {}),
      textEvent("session.tool.called", ses, dir, {
        assistantMessageID: "msg_place003",
        id: "toolu_3",
        input: {},
        executed: true,
      }),
    ];
    const hub = entryHub(
      f,
      entryClient({
        events,
        directory: dir,
        session: (id) => sessionRecord(id, dir),
        messages: stored,
      }),
    );
    const collector = new Collector(hub, f.alice);

    const messageFrames = () => messageUpdates(collector.events);
    const expectedTool = {
      type: "tool",
      id: "toolu_1",
      name: "read",
      status: "running",
      completedAt: null,
    };
    // Wait for the last frame the sequence must produce: the tool snapshot of
    // msg_place003 after its idle. Every handler runs in order, so its arrival
    // means all earlier ones were handled.
    await collector.waitFor(
      (collected) =>
        messageUpdates(collected).filter((event) => event.message.id === "msg_place003").length >=
        2,
      "the last snapshot",
    );

    const framesOf = (id: string) => messageFrames().filter((event) => event.message.id === id);
    // started, tool.called, started(1), tool.success, tool.called (retention),
    // tool.called (after the turn's end) — six snapshots for msg_place001.
    expect(framesOf("msg_place001")).toHaveLength(6);
    const shapedOf = (index: number) => {
      const frame = framesOf("msg_place001")[index];
      return frame?.message.role === "assistant" ? frame.message.parts : [];
    };
    // The tool snapshot mid-part carries the entry text, not the stored empty.
    expect(shapedOf(1)[0]).toEqual({ type: "text", text: "Hello" });
    expect(shapedOf(1)[1]).toMatchObject(expectedTool);
    // A part the stored message does not hold yet is added as a new last text
    // part.
    expect(shapedOf(3)).toEqual([
      { type: "text", text: "Hello" },
      expect.objectContaining(expectedTool),
      { type: "text", text: " nex" },
    ]);
    // The entry stays in the later snapshot, before the turn ends.
    expect(shapedOf(4)).toEqual([
      { type: "text", text: "Hello" },
      expect.objectContaining(expectedTool),
      { type: "text", text: " nex" },
    ]);
    // After the turn's end: the stored text again, nothing appended.
    expect(shapedOf(5)).toEqual([
      { type: "text", text: "" },
      expect.objectContaining(expectedTool),
    ]);

    // The entry begun elsewhere is not placed...
    const frames02 = messageFrames().filter((event) => event.message.id === "msg_place002");
    expect(frames02).toHaveLength(2);
    expect(frames02[0]?.message.role === "assistant" && frames02[0].message.parts).toEqual([
      { type: "text", text: "" },
    ]);
    // ...until its end event carries the whole text.
    expect(frames02[1]?.message.role === "assistant" && frames02[1].message.parts).toEqual([
      { type: "text", text: "XYZW" },
    ]);

    // session.idle dropped the third message's entry the same way: the
    // started snapshot placed its (empty) entry, and the tool snapshot after
    // the idle shows the stored text, not the delta that streamed before it.
    const frames03 = messageFrames().filter((event) => event.message.id === "msg_place003");
    expect(frames03).toHaveLength(2);
    expect(frames03[0]?.message.role === "assistant" && frames03[0].message.parts).toEqual([
      { type: "text", text: "" },
    ]);
    expect(frames03[1]?.message.role === "assistant" && frames03[1].message.parts).toEqual([
      { type: "text", text: "" },
    ]);

    // The `text.delta` events on the wire are unchanged: same three fields,
    // same pieces, in stream order.
    const deltas = textDeltas(collector.events);
    expect(deltas.map((event) => event.delta)).toEqual([
      "Hel",
      "lo",
      " nex",
      "XYZ",
      " more",
      "kept",
    ]);
    for (const delta of deltas) {
      expect(Object.keys(delta).sort()).toEqual(["conversationId", "delta", "messageId", "type"]);
      expect(delta.conversationId).toBe(sessionId("ses_place001"));
    }
    for (const event of collector.events) {
      expect(deskEventSchema.safeParse(event).success).toBe(true);
    }
    collector.close();
  });

  it("drops the entries at a reconnect: a mid-part snapshot shows the stored text", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_recn0001", directory: lab, title: "Reconnect" });
    session.script([
      { type: "text", text: "word word word word word word word word", chunkSize: 4, delayMs: 60 },
      { type: "tool", name: "read", durationMs: 1_500 },
    ]);
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);
    await must(f.clientFor.get("01"), "alice client").prompt(session.id, {
      id: "msg_recn0001",
      text: "go",
      delivery: "steer",
    });

    // Pieces stream, then the upstream is cut and reconnects.
    await collector.waitFor((collected) => textDeltas(collected).length >= 2, "the first pieces");
    mock.control.closeStreams();
    await collector.waitFor(
      (collected) => textDeltas(collected).length >= 4,
      "pieces after the reconnect",
    );
    const streamed = textDeltas(collector.events)
      .map((event) => event.delta)
      .join("");
    expect(streamed.length).toBeGreaterThan(0);

    // The copy the hub sends for the running conversation: with the entries
    // dropped, the assistant message carries what storage holds — an empty
    // part — and not the words streamed before the reconnect.
    const before = collector.events.length;
    f.hub.requestSync(f.alice, session.id);
    await collector.waitFor(
      (collected) =>
        collected.slice(before).filter((event) => event.type === "message.updated").length >= 2,
      "the sync copy",
    );
    const copy = collector.events.slice(before).filter((event) => event.type === "message.updated");
    const assistant = copy.find((event) => event.message.role === "assistant");
    expect(assistant?.message.role === "assistant" && assistant.message.parts[0]).toEqual({
      type: "text",
      text: "",
    });
    collector.close();
  });

  it("drops the entries at close: nothing answers a request after the hub stopped", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_close001", directory: lab, title: "Close" });
    session.script([{ type: "text", text: "Still streaming.", chunkSize: 4, delayMs: 30 }]);
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);
    await must(f.clientFor.get("01"), "alice client").prompt(session.id, {
      id: "msg_close001",
      text: "go",
      delivery: "steer",
    });
    await collector.waitFor((collected) => textDeltas(collected).length >= 1, "a piece");

    await f.hub.close();
    // After close() the stream object that held the entries is discarded; a
    // sync request lands nowhere and nothing is sent.
    const mark = collector.events.length;
    expect(() => f.hub.requestSync(f.alice, session.id)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(collector.events.length).toBe(mark);
    collector.close();
  });

  it("sends nothing for a child session and one outside the workspace", async () => {
    const f = await setup();
    const dir = f.alice.projectDir("Lab");
    const outside = join(tmpdir(), "opencode-fix11-outside");
    const sessions = new Map<string, SessionInfo>([
      ["ses_child001", { ...sessionRecord("ses_child001", dir), parentID: "ses_parent1" }],
      ["ses_outfix01", sessionRecord("ses_outfix01", outside)],
    ]);
    const events: NativeEvent[] = [
      textEvent("session.text.started", "ses_child001", dir, {
        assistantMessageID: "msg_child0001",
        ordinal: 0,
      }),
      textEvent("session.text.delta", "ses_child001", dir, {
        assistantMessageID: "msg_child0001",
        ordinal: 0,
        delta: "child words",
      }),
      textEvent("session.text.ended", "ses_child001", dir, {
        assistantMessageID: "msg_child0001",
        ordinal: 0,
        text: "child words",
      }),
      textEvent("session.tool.called", "ses_child001", dir, {
        assistantMessageID: "msg_child0001",
        id: "toolu_c1",
        input: {},
        executed: true,
      }),
      textEvent("session.text.started", "ses_outfix01", outside, {
        assistantMessageID: "msg_out00001",
        ordinal: 0,
      }),
      textEvent("session.text.delta", "ses_outfix01", outside, {
        assistantMessageID: "msg_out00001",
        ordinal: 0,
        delta: "outside words",
      }),
    ];
    const hub = entryHub(
      f,
      entryClient({
        events,
        directory: dir,
        session: (id) => must(sessions.get(id), `session ${id}`),
        messages: new Map([
          ["msg_child0001", storedAssistant("msg_child0001", [{ type: "text", text: "" }])],
        ]),
      }),
    );
    const collector = new Collector(hub, f.alice);

    // The last event would open an entry and, through the tool events, emit
    // frames — if either session's text were kept. The stream stays silent.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(collector.events.filter((event) => event.type !== "opencode.status")).toEqual([]);

    // The sync of a child session sends nothing either.
    f.hub.requestSync(f.alice, "ses_child001");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(collector.events.filter((event) => event.type !== "opencode.status")).toEqual([]);
    collector.close();
  });

  it("sends the conversation's copy in band when asked, and nothing for an unregistered user", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_synca001", directory: lab, title: "Sync" });
    session.script([
      { type: "text", text: "The streamed copy words.", chunkSize: 4, delayMs: 30 },
      // A quiet step after the part: the sync lands while no other event is
      // in flight, so the copy's frames are exactly the four below.
      { type: "wait", ms: 2_000 },
      { type: "tool", name: "read", durationMs: 2_500 },
    ]);
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);
    await must(f.clientFor.get("01"), "alice client").prompt(session.id, {
      id: "msg_synca001",
      text: "go",
      delivery: "steer",
    });
    const whole = "The streamed copy words.";
    // The end snapshot — the assistant frame whose text is the whole reply —
    // proves the turn's events were handled, so the mark below sits behind
    // them and the copy's frames are the only ones in its band.
    const wholeSnapshot = (events: DeskEvent[]): boolean =>
      messageUpdates(events).some(
        (event) =>
          event.message.role === "assistant" &&
          event.message.parts[0]?.type === "text" &&
          (event.message.parts[0] as { text: string }).text === whole,
      );
    await collector.waitFor((collected) => wholeSnapshot(collected), "the end snapshot");

    const before = collector.events.length;
    f.hub.requestSync(f.alice, session.id);
    await collector.waitFor(
      (collected) => collected.slice(before).some((event) => event.type === "pending.updated"),
      "the copy's last frame",
    );
    const copy = collector.events.slice(before);
    // In band: the last user message, the last assistant message, then the
    // forms, the subagents and the pending messages of the same conversation.
    expect(copy.map((event) => event.type)).toEqual([
      "message.updated",
      "message.updated",
      "forms.updated",
      "subagents.updated",
      "pending.updated",
    ]);
    const [user, assistant, forms, subagents, pending] = copy;
    expect(user?.type === "message.updated" && user.message.role).toBe("user");
    expect(user?.type === "message.updated" && user.conversationId).toBe(sessionId(session.id));
    // The part streamed whole, so its entry is complete and the copy's text
    // is exact.
    expect(
      assistant?.type === "message.updated" &&
        assistant.message.role === "assistant" &&
        assistant.message.parts[0],
    ).toEqual({ type: "text", text: whole });
    expect(forms?.type === "forms.updated" && forms.forms).toEqual([]);
    expect(subagents?.type === "subagents.updated" && subagents.subagents).toEqual([]);
    expect(pending?.type === "pending.updated" && pending.pending).toEqual([]);

    // An unregistered user's request sends nothing anywhere.
    const unregistered = { ...f.alice, config: { ...f.alice.config, id: "99" } } as UserContext;
    const mark = collector.events.length;
    expect(() => f.hub.requestSync(unregistered, session.id)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(collector.events.length).toBe(mark);
    collector.close();
  });

  it("a sync copy carries the last user and assistant messages of a long conversation", async () => {
    const f = await setup();
    const mock = must(f.mockFor.get("01"), "alice mock");
    const lab = f.alice.projectDir("Lab");
    const session = mock.control.seed({ id: "ses_synclong", directory: lab, title: "Long sync" });
    // 120 stored messages older than the turn: one page of the mock holds 50.
    for (let n = 1; n <= 120; n += 1) {
      const id = `msg_long${String(n).padStart(4, "0")}`;
      if (n % 2 === 1) {
        session.addMessage({
          id,
          type: "user",
          time: { created: 3_000 + n },
          text: `question ${n}`,
        });
      } else {
        session.addMessage({
          id,
          type: "assistant",
          time: { created: 3_000 + n, completed: 3_100 + n },
          content: [{ type: "text", text: `answer ${n}` }],
          finish: "stop",
        });
      }
    }
    // A quiet turn: the copy lands with no other event in flight.
    session.script([{ type: "wait", ms: 5_000 }]);
    const collector = new Collector(f.hub, f.alice);
    await awaitUpstream(mock);
    await must(f.clientFor.get("01"), "alice client").prompt(session.id, {
      id: "msg_latelive1",
      text: "the newest prompt",
      delivery: "steer",
    });
    await eventually(() => {
      const last = session.messages.at(-1);
      expect(last?.type).toBe("assistant");
      expect(session.messages.some((message) => message.id === "msg_latelive1")).toBe(true);
    });
    // Delivery sends pending.updated after the user message. Wait for both
    // so the delivery frame cannot be mistaken for the end of the sync.
    await collector.waitFor(
      (collected) =>
        collected.some(
          (event, i) =>
            event.type === "message.updated" &&
            event.message.id === "msg_latelive1" &&
            collected.slice(i + 1).some((next) => next.type === "pending.updated"),
        ),
      "the prompt and its pending update",
    );

    const before = collector.events.length;
    f.hub.requestSync(f.alice, session.id);
    await collector.waitFor(
      (collected) => collected.slice(before).some((event) => event.type === "pending.updated"),
      "the copy's last frame",
    );
    const copy = collector.events.slice(before).filter((event) => event.type === "message.updated");
    expect(copy).toHaveLength(2);
    const [user, assistant] = copy;
    // The conversation's last user message and its last assistant message —
    // not the oldest ones a first page would name.
    expect(user?.type === "message.updated" && user.message.role).toBe("user");
    expect(user?.type === "message.updated" && user.message.id).toBe("msg_latelive1");
    expect(assistant?.type === "message.updated" && assistant.message.role).toBe("assistant");
    collector.close();
  });

  it("sends an assistant message from the entries alone when the read fails mid-part", async () => {
    const f = await setup();
    const dir = f.alice.projectDir("Lab");
    const ses = "ses_entry001";
    const events: NativeEvent[] = [
      textEvent("session.text.started", ses, dir, {
        assistantMessageID: "msg_entry0001",
        ordinal: 0,
      }),
      textEvent("session.text.delta", ses, dir, {
        assistantMessageID: "msg_entry0001",
        ordinal: 0,
        delta: "Hello",
      }),
    ];
    const hub = entryHub(
      f,
      entryClient({
        events,
        directory: dir,
        session: (id) => sessionRecord(id, dir),
        // The read produces the user message whole and cannot produce the
        // streaming assistant message's content.
        listed: [{ id: "msg_user0001", type: "user", text: "go", time: { created: Date.now() } }],
      }),
    );
    const collector = new Collector(hub, f.alice);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const before = collector.events.length;
    hub.requestSync(f.alice, ses);
    await collector.waitFor(
      (collected) => collected.slice(before).some((event) => event.type === "message.updated"),
      "the entry-only message",
    );
    const copy = collector.events.slice(before);
    expect(copy.map((event) => event.type)).toEqual([
      "message.updated",
      "message.updated",
      "forms.updated",
      "subagents.updated",
    ]);
    const assistant = copy.find(
      (event) => event.type === "message.updated" && event.message.role === "assistant",
    );
    expect(assistant?.type === "message.updated" && assistant.message).toMatchObject({
      id: messageId("msg_entry0001"),
      role: "assistant",
      state: "streaming",
      error: null,
    });
    expect(
      assistant?.type === "message.updated" &&
        assistant.message.role === "assistant" &&
        assistant.message.parts,
    ).toEqual([{ type: "text", text: "Hello" }]);
    collector.close();
  });
});
