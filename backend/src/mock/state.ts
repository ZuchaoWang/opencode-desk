// In-memory state for the mock OpenCode server: sessions, messages, inbox,
// forms, the event bus, and the control-plane methods that tests use to
// arrange and inspect that state. Every emitted record mirrors the native
// shapes in backend/src/opencode/shapes.ts so consumers parse mock data the
// same way they parse a real OpenCode server. The records were recorded on
// 2.4.3; in the 2.6.7 document the schemas of the events Desk carries are the
// same, apart from the numbering of the durable-version references.
import { createHash } from "node:crypto";
import type {
  InboxItem,
  InboxUser,
  NativeForm,
  NativeMessage,
  SessionInfo,
} from "../opencode/shapes.js";
import {
  cancelTree,
  finishTurn,
  type PromptBehavior,
  type ScriptStep,
  type TurnRun,
} from "./script.js";

export const MOCK_VERSION = "mock-2.6.7";

// Recorded schemas: every durable event carries version 1 (the 2.6.7 document's
// Event.VersionEncoded_49) except tool results and session deletion, which
// carry version 2 (Event.VersionEncoded_39).
const DURABLE_VERSION_2 = new Set([
  "session.tool.success",
  "session.tool.failed",
  "session.deleted",
]);

function durableVersion(type: string): 1 | 2 {
  return DURABLE_VERSION_2.has(type) ? 2 : 1;
}

export type SessionOutcome = "succeeded" | "failed" | "interrupted";
export type FailNextMatch = { method: string; pathPart: string };
export type FailNextFailure = { status: number } | { drop: true };
export type TokenUsage = {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
};

export function zeroTokens(): TokenUsage {
  return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
}

export function projectID(directory: string): string {
  return createHash("sha256").update(directory).digest("hex").slice(0, 24);
}

const SLUG_ADJECTIVES = ["swift", "quiet", "bright", "calm", "bold", "neat"];
const SLUG_NOUNS = ["rocket", "harbor", "meadow", "circuit", "lantern", "comet"];

function slug(): string {
  const adjective = SLUG_ADJECTIVES[Math.floor(Math.random() * SLUG_ADJECTIVES.length)] ?? "swift";
  const noun = SLUG_NOUNS[Math.floor(Math.random() * SLUG_NOUNS.length)] ?? "rocket";
  return `${adjective}-${noun}`;
}

// One SSE subscriber. server.ts supplies the write/end closures so this
// module stays free of node:http types.
export type Subscriber = {
  types: string[] | null;
  respond(chunk: string): void;
  end(): void;
};

export class MockSession {
  readonly id: string;
  readonly projectID: string;
  readonly seq: number;
  readonly time: { created: number; updated: number; archived?: number };
  directory: string;
  title: string | null;
  parentID: string | null;
  readonly messages: NativeMessage[] = [];
  readonly inbox: InboxItem[] = [];
  readonly forms: NativeForm[] = [];
  readonly children: string[] = [];
  outcome: SessionOutcome | null = null;
  // Internal bookkeeping: pending-form lifecycle, prompt idempotency, the
  // one-shot script for the next prompt, and the active turn, if any.
  readonly formState = new Map<string, "pending" | "answered" | "cancelled">();
  readonly promptIndex = new Map<string, InboxUser>();
  pendingScript: ScriptStep[] | undefined;
  run: TurnRun | null = null;
  private durableSeq = 0;

  constructor(
    private readonly state: MockState,
    init: {
      id: string;
      directory: string;
      title: string | null;
      parentID: string | null;
      seq: number;
      now: number;
    },
  ) {
    this.id = init.id;
    this.directory = init.directory;
    this.title = init.title;
    this.parentID = init.parentID;
    this.projectID = projectID(init.directory);
    this.seq = init.seq;
    this.time = { created: init.now, updated: init.now };
  }

  addMessage(message: NativeMessage): void {
    this.messages.push(message);
  }

  addForm(form: NativeForm): void {
    this.forms.push(form);
    this.formState.set(form.id, "pending");
  }

  script(input: ScriptStep[]): void {
    this.pendingScript = input;
  }

  crash(): void {
    const run = this.run;
    if (run !== null) cancelTree(run);
    this.outcome = null;
  }

  finish(outcome: SessionOutcome, error?: string): void {
    const run = this.run;
    if (run === null) return;
    finishTurn(this.state, this, run, run.assistant, outcome, error);
    cancelTree(run);
  }

  takeDurableSeq(): number {
    return this.durableSeq++;
  }

  info(): SessionInfo {
    return {
      id: this.id,
      projectID: this.projectID,
      cost: 0,
      tokens: zeroTokens(),
      time: { ...this.time },
      location: { directory: this.directory },
      ...(this.parentID !== null ? { parentID: this.parentID } : {}),
      ...(this.title !== null ? { title: this.title } : {}),
      ...(this.outcome !== null ? { outcome: this.outcome } : {}),
    };
  }
}

export class MockState {
  readonly password: string;
  readonly modelTotal: number;
  ready = true;
  url = "";
  readonly sessions = new Map<string, MockSession>();
  readonly locations = new Map<string, string>();
  readonly behaviors = new Map<string, PromptBehavior>();
  readonly promptOwners = new Map<string, string>();
  readonly subscribers = new Set<Subscriber>();
  readonly requestLog: { method: string; path: string }[] = [];
  readonly failQueue: { match: FailNextMatch; failure: FailNextFailure }[] = [];
  // Native automation records per project directory, answered by the
  // experimental list route. `automationsSupported: false` makes that route
  // answer 404 like a server without the feature.
  readonly automations = new Map<string, unknown[]>();
  automationsSupported = true;
  sessionSeq = 0;
  private messageSeq = 0;
  private eventSeq = 0;
  private formSeq = 0;
  private toolSeq = 0;

  constructor(options: { password: string; modelTotal: number }) {
    this.password = options.password;
    this.modelTotal = options.modelTotal;
  }

  // Generated ids are deterministic and satisfy the contract's patterns
  // (`^ses_[A-Za-z0-9]{8,64}$`, `^msg_[A-Za-z0-9]{8,64}$`), so the backend
  // passes them through verbatim. Forms, events and tools keep their ids.
  nextMessageId(): string {
    return `msg_${String(++this.messageSeq).padStart(8, "0")}`;
  }

  nextEventId(): string {
    return `evt_${++this.eventSeq}`;
  }

  nextFormId(): string {
    return `frm_${++this.formSeq}`;
  }

  nextToolCallId(): string {
    return `toolu_${++this.toolSeq}`;
  }

  createSession(input: {
    id?: string;
    directory: string;
    title?: string | null;
    parentID?: string | null;
  }): MockSession {
    if (input.id !== undefined && this.sessions.has(input.id)) {
      throw new Error(`session id already exists: ${input.id}`);
    }
    const seq = ++this.sessionSeq;
    const session = new MockSession(this, {
      id: input.id ?? `ses_${String(seq).padStart(8, "0")}`,
      directory: input.directory,
      title: input.title ?? null,
      parentID: input.parentID ?? null,
      seq,
      now: Date.now(),
    });
    this.sessions.set(session.id, session);
    this.locations.set(input.directory, projectID(input.directory));
    this.emitFor(
      session,
      "session.created",
      {
        sessionID: session.id,
        projectID: session.projectID,
        location: { directory: session.directory },
        slug: slug(),
        version: MOCK_VERSION,
        ...(session.parentID !== null ? { parentID: session.parentID } : {}),
      },
      true,
    );
    return session;
  }

  renameSession(id: string, title: string): void {
    const session = this.sessions.get(id);
    if (session === undefined) throw new Error(`unknown session: ${id}`);
    session.title = title;
    session.time.updated = Date.now();
    this.emitFor(session, "session.renamed", { sessionID: id, title }, true);
  }

  archiveSession(id: string): void {
    this.setArchived(id, true);
  }

  unarchiveSession(id: string): void {
    this.setArchived(id, false);
  }

  // Repeating the current state is a no-op, as the native PATCH route says.
  setArchived(id: string, archived: boolean): void {
    const session = this.sessions.get(id);
    if (session === undefined) throw new Error(`unknown session: ${id}`);
    if ((session.time.archived !== undefined) === archived) return;
    const now = Date.now();
    if (archived) session.time.archived = now;
    else delete session.time.archived;
    session.time.updated = now;
    this.emitFor(
      session,
      archived ? "session.archived" : "session.unarchived",
      { sessionID: id },
      true,
    );
  }

  deleteSession(id: string): void {
    const session = this.sessions.get(id);
    if (session === undefined) throw new Error(`unknown session: ${id}`);
    this.sessions.delete(id);
    this.emit({
      type: "session.deleted",
      data: { sessionID: id },
      directory: session.directory,
      durable: {
        aggregateID: id,
        seq: session.takeDurableSeq(),
        version: durableVersion("session.deleted"),
      },
    });
  }

  setBehavior(sessionId: string, behavior: PromptBehavior): void {
    if (!this.sessions.has(sessionId)) throw new Error(`unknown session: ${sessionId}`);
    this.behaviors.set(sessionId, behavior);
  }

  setAutomations(directory: string, automations: unknown[]): void {
    this.automations.set(directory, structuredClone(automations));
  }

  setAutomationsSupported(supported: boolean): void {
    this.automationsSupported = supported;
  }

  automationsFor(directory: string): unknown[] {
    return structuredClone(this.automations.get(directory) ?? []);
  }

  touchFile(directory: string, file: string, event: "add" | "change" | "unlink"): void {
    this.emit({ type: "filesystem.changed", data: { file, event }, directory });
  }

  failNext(match: FailNextMatch, failure: FailNextFailure): void {
    this.failQueue.push({ match, failure });
  }

  takeFailure(method: string, path: string): FailNextFailure | undefined {
    const index = this.failQueue.findIndex(
      (entry) => entry.match.method === method && path.includes(entry.match.pathPart),
    );
    if (index < 0) return undefined;
    const entry = this.failQueue.splice(index, 1)[0];
    return entry?.failure;
  }

  modelList(): { id: string; providerID: string }[] {
    if (!this.ready) return [];
    return Array.from({ length: this.modelTotal }, (_, index) => ({
      id: `mock/model-${index}`,
      providerID: "mock",
    }));
  }

  serverDirectory(): string {
    for (const directory of this.locations.keys()) return directory;
    return process.cwd();
  }

  emitFor(
    session: MockSession,
    type: string,
    data: Record<string, unknown>,
    durable: boolean,
  ): void {
    this.emit({
      type,
      data,
      directory: session.directory,
      durable: durable
        ? { aggregateID: session.id, seq: session.takeDurableSeq(), version: durableVersion(type) }
        : undefined,
    });
  }

  emit(input: {
    type: string;
    data: Record<string, unknown>;
    directory?: string | undefined;
    durable?: { aggregateID: string; seq: number; version: number } | undefined;
  }): void {
    // Key order mirrors the observed native frames: id, created, type,
    // location, data, durable. Session events carry the session's directory;
    // durable events carry the per-session aggregate sequence.
    const event: Record<string, unknown> = {
      id: this.nextEventId(),
      created: Date.now(),
      type: input.type,
    };
    if (input.directory !== undefined) event.location = { directory: input.directory };
    event.data = input.data;
    if (input.durable !== undefined) event.durable = input.durable;
    this.publish(event);
  }

  private publish(event: Record<string, unknown>): void {
    const type = String(event.type);
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const subscriber of this.subscribers) {
      if (subscriber.types !== null && !subscriber.types.includes(type)) continue;
      subscriber.respond(frame);
    }
  }

  writeHeartbeat(): void {
    for (const subscriber of this.subscribers) subscriber.respond(": heartbeat\n\n");
  }

  endSubscribers(): void {
    for (const subscriber of [...this.subscribers]) {
      this.subscribers.delete(subscriber);
      subscriber.end();
    }
  }
}

// The control plane used by tests (in-process) and by browser tests over the
// loopback /__control/<method> endpoint.
export type MockControl = {
  // `id` omitted: the mock generates a contract-compliant id
  // (`ses_00000001`), like the real server does.
  seed(input: {
    id?: string;
    directory: string;
    title?: string;
    parentID?: string | null;
  }): MockSession;
  session(id: string): MockSession | undefined;
  renameSession(id: string, title: string): void;
  archiveSession(id: string): void;
  unarchiveSession(id: string): void;
  deleteSession(id: string): void;
  setReady(ready: boolean): void;
  modelCount(): number;
  failNext(match: FailNextMatch, failure: FailNextFailure): void;
  // Ends every open server-sent-events response, so a test can force the
  // backend to reconnect its upstream event stream (a `failNext` drop only
  // arms the NEXT request; an established stream never re-requests).
  closeStreams(): void;
  touchFile(directory: string, file: string, event: "add" | "change" | "unlink"): void;
  openStreams(): number;
  requests(): { method: string; path: string }[];
  setBehavior(sessionId: string, behavior: PromptBehavior): void;
  // Appends stored messages to a session (the way the mock's own tests seed
  // a history); returns the session's stored count.
  seedMessages(sessionId: string, messages: NativeMessage[]): number;
  // Replaces the native automation records answered for one project
  // directory by GET /api/experimental/automation?directory=...; records are
  // stored as given and not validated. Over HTTP (/__control/setAutomations)
  // the arguments are `{ directory, automations }`.
  setAutomations(directory: string, automations: unknown[]): void;
  // When false, GET /api/experimental/automation answers 404 like a server
  // without the experimental automation list. Over HTTP
  // (/__control/setAutomationsSupported) the argument is `{ supported }`.
  setAutomationsSupported(supported: boolean): void;
};

export function createControl(state: MockState): MockControl {
  return {
    seed: (input) => state.createSession(input),
    session: (id) => state.sessions.get(id),
    renameSession: (id, title) => state.renameSession(id, title),
    archiveSession: (id) => state.archiveSession(id),
    unarchiveSession: (id) => state.unarchiveSession(id),
    deleteSession: (id) => state.deleteSession(id),
    setReady: (ready) => {
      state.ready = ready;
    },
    modelCount: () => (state.ready ? state.modelTotal : 0),
    failNext: (match, failure) => state.failNext(match, failure),
    closeStreams: () => state.endSubscribers(),
    touchFile: (directory, file, event) => state.touchFile(directory, file, event),
    openStreams: () => state.subscribers.size,
    requests: () => state.requestLog.map((entry) => ({ method: entry.method, path: entry.path })),
    setBehavior: (sessionId, behavior) => state.setBehavior(sessionId, behavior),
    seedMessages: (sessionId, messages) => {
      const session = state.sessions.get(sessionId);
      if (session === undefined) throw new Error(`unknown session: ${sessionId}`);
      for (const message of messages) session.addMessage(structuredClone(message));
      return session.messages.length;
    },
    setAutomations: (directory, automations) => state.setAutomations(directory, automations),
    setAutomationsSupported: (supported) => state.setAutomationsSupported(supported),
  };
}
