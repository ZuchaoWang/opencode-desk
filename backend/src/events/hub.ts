// The live events hub: one upstream subscription per user, shared by every
// browser signed in as that user, and the mapping from native OpenCode events
// to the Desk events of @desk/contract. Ids and payloads go through the
// conversation shaping helpers, so events carry exactly the ids the browser
// received from the conversation endpoints.
//
// One bad event never kills the stream: refetch failures and shape failures
// are logged (event type only, never a payload) and the event is dropped.

import { isAbsolute, relative } from "node:path";
import {
  type DeskEvent,
  type DeskMessage,
  deskEventSchema,
  type MessagePart,
  type TurnOutcome,
} from "@desk/contract";
import type { UserContext } from "../common/config.js";
import type { ReadinessTracker } from "../conversations/readiness.js";
import {
  messageId,
  sessionId,
  shapeForms,
  shapeMessages,
  shapePending,
  shapeSubagents,
  shapeSummary,
} from "../conversations/shaping.js";
import type { OpenCodeClient } from "../opencode/client.js";
import type { NativeEvent, NativeMessage, SessionInfo } from "../opencode/shapes.js";
import { subscribeUpstream } from "./upstream.js";

export interface EventsHooks {
  // A hook may return its promise so a caller (the wiring test) can await the
  // work; the hub itself never awaits it: a turn is never held open by a hook.
  // The project travels by id; the hook opens it through the project opener
  // like every other privileged operation.
  onTurnEnd?: (user: UserContext, projectId: string, outcome: TurnOutcome) => void | Promise<void>;
  // Drop the cached list synchronously before reporting a change to a
  // root session's summary or its membership in the list.
  onSummaryChanged?: (user: UserContext, projectId: string) => void;
}

export interface EventsHubDeps {
  clientFor(user: UserContext): OpenCodeClient;
  // Null when the user has no control password: the hub then never creates a
  // tracker, never probes, opens no upstream, and reports `unavailable` on
  // every status frame.
  readinessFor(user: UserContext): ReadinessTracker | null;
  userFor(userId: string): UserContext | undefined;
  // The project id (its directory name) when `directory` lies inside one of
  // the user's projects, else null.
  projectForDirectory(user: UserContext, directory: string): string | null;
  // One warning per dropped event; the message carries the event type only.
  log?: (message: string) => void;
  // Test seams: observe connection transitions and shorten the backoff.
  onUpstreamState?: (user: UserContext, connected: boolean) => void;
  upstream?: { reconnectDelayMs?: (attempt: number) => number };
  // Test seam: a smaller per-subscriber buffer cap.
  maxSubscriberBytes?: number;
}

export type EventSubscription = AsyncGenerator<DeskEvent> & { close(): void };

type SessionMeta = { parentID: string | null };

// What the stream alone carries while a text part streams: the part's text,
// keyed by session, message, and the part's ordinal among the message's text
// parts. In memory only, and only while the turn runs. A conversation read
// taken while a part streams answers with the part's stored text empty or
// behind the stream, so while an entry exists every snapshot of that message
// shows the entry's text instead.
type TextEntry = {
  text: string;
  complete: boolean;
  // Opened by a delta whose part's start was never heard (a backend started
  // or reconnected mid-part): the beginning is missing, so the entry is not
  // placed until its end event carries the whole text.
  begunElsewhere: boolean;
};

type UserStream = {
  user: UserContext;
  client: OpenCodeClient;
  // Null for a user without a control password: no probe, no readiness
  // subscription, and `unavailable` in every status frame.
  tracker: ReadinessTracker | null;
  unsubscribeReadiness: () => void;
  upstream: { stop(): Promise<void> } | null;
  subscribers: Set<Subscriber>;
  // Native session ids whose turn is running. Filled by execution.started and
  // the three terminal events; session.idle only clears a hint.
  running: Set<string>;
  // What the hub knows about a session: its parent (null for a conversation).
  // Learned from events and from every session refetch.
  sessions: Map<string, SessionMeta>;
  // Last summary written per session and last subagent list per parent, so the
  // idle/terminal pair of one turn never writes a duplicate event.
  summaries: Map<string, string>;
  subagents: Map<string, string>;
  // The streaming text parts' text per session, message, and ordinal. Dropped
  // when the session's turn ends, when the upstream reconnects, and when the
  // hub closes.
  textEntries: Map<string, Map<string, Map<number, TextEntry>>>;
  // Events of one user are handled in arrival order.
  queue: Promise<void>;
};

const MAX_SUBSCRIBER_BYTES = 1024 * 1024;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textField(source: Record<string, unknown> | null, key: string): string | null {
  const value = source?.[key];
  return typeof value === "string" ? value : null;
}

// The event's text-part position among its message's text parts, or null.
function ordinalOf(source: Record<string, unknown> | null): number | null {
  const value = source?.ordinal;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

// `true` for the workspace root itself and everything below it.
function inside(workspace: string, directory: string): boolean {
  const rel = relative(workspace, directory);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

// The contract asks for a project-relative path. OpenCode may report an
// absolute one; a path outside the project is not named and becomes null.
function projectRelative(projectDir: string | null, path: string | null): string | null {
  if (path === null || !isAbsolute(path)) return path;
  if (projectDir === null) return null;
  const rel = relative(projectDir, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel;
}

// One browser subscription. A consumer that stops reading is closed instead of
// growing its buffer without bound; the browser reloads state when it returns.
class Subscriber {
  private readonly buffer: DeskEvent[] = [];
  private waiter: (() => void) | null = null;
  private closed = false;
  private bytes = 0;

  constructor(private readonly maxBytes = MAX_SUBSCRIBER_BYTES) {}

  push(event: DeskEvent): void {
    if (this.closed) return;
    const size = JSON.stringify(event).length;
    this.bytes += size;
    this.buffer.push(event);
    if (this.bytes > this.maxBytes) {
      this.buffer.length = 0;
      this.bytes = 0;
      this.closed = true;
    }
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.buffer.length = 0;
    this.bytes = 0;
    this.wake();
  }

  async take(): Promise<DeskEvent | null> {
    for (;;) {
      const event = this.buffer.shift();
      if (event !== undefined) {
        this.bytes -= JSON.stringify(event).length;
        return event;
      }
      if (this.closed) return null;
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
  }

  private wake(): void {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.();
  }
}

export class EventsHub {
  // Wiring point for later tasks (Git snapshots); no-ops by default.
  hooks: EventsHooks = {};

  private readonly deps: EventsHubDeps;
  private readonly log: (message: string) => void;
  private readonly streams = new Map<string, UserStream>();
  private closed = false;

  constructor(deps: EventsHubDeps) {
    this.deps = deps;
    this.log = deps.log ?? ((message) => console.warn(message));
  }

  // One upstream per configured user, whether or not a browser is connected.
  register(user: UserContext): void {
    if (this.closed || this.streams.has(user.config.id)) return;
    const canonical = this.deps.userFor(user.config.id) ?? user;
    const tracker = this.deps.readinessFor(canonical);
    const stream: UserStream = {
      user: canonical,
      client: this.deps.clientFor(canonical),
      tracker,
      unsubscribeReadiness: () => {},
      upstream: null,
      subscribers: new Set(),
      running: new Set(),
      sessions: new Map(),
      summaries: new Map(),
      subagents: new Map(),
      textEntries: new Map(),
      queue: Promise.resolve(),
    };
    stream.unsubscribeReadiness =
      tracker?.subscribe((state) => {
        this.emit(stream, { type: "opencode.status", state });
      }) ?? (() => {});
    // A user without a tracker has no reachable server: no upstream at all,
    // so the process never retries a connection that cannot succeed.
    if (tracker !== null) {
      stream.upstream = subscribeUpstream(
        stream.client,
        {
          onEvent: (event) => this.enqueue(stream, event),
          onStateChange: (connected) => {
            this.deps.onUpstreamState?.(canonical, connected);
            if (connected) {
              // A fresh upstream continues mid-part without its beginning: the
              // entries of the cut stream are dropped, in queue order before
              // the reconnected events are handled, so snapshots show storage
              // again until a complete text is heard.
              stream.queue = stream.queue
                .then(() => {
                  stream.textEntries.clear();
                })
                .catch(() => {});
              // The event stream connected: the model catalog may have filled in.
              void tracker.refresh();
            }
          },
        },
        {
          ...(this.deps.upstream?.reconnectDelayMs !== undefined
            ? { reconnectDelayMs: this.deps.upstream.reconnectDelayMs }
            : {}),
          log: this.log,
        },
      );
    }
    this.streams.set(user.config.id, stream);
  }

  // A browser's view of the user's events. The first event is the current
  // OpenCode state, then every change until close().
  subscribe(user: UserContext): EventSubscription {
    this.register(user);
    const stream = this.streams.get(user.config.id);
    const subscriber = new Subscriber(this.deps.maxSubscriberBytes);
    if (stream === undefined) {
      subscriber.close();
    } else {
      stream.subscribers.add(subscriber);
    }
    const drain = async function* (): AsyncGenerator<DeskEvent> {
      try {
        if (stream !== undefined) {
          const snapshot = deskEventSchema.safeParse({
            type: "opencode.status",
            state: stream.tracker?.state() ?? "unavailable",
          });
          if (snapshot.success) subscriber.push(snapshot.data);
        }
        for (;;) {
          const event = await subscriber.take();
          if (event === null) return;
          yield event;
        }
      } finally {
        stream?.subscribers.delete(subscriber);
        subscriber.close();
      }
    };
    return Object.assign(drain(), { close: () => subscriber.close() });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const stream of streams) {
      stream.unsubscribeReadiness();
      stream.textEntries.clear();
      for (const subscriber of stream.subscribers) subscriber.close();
      stream.subscribers.clear();
    }
    await Promise.all(streams.map((stream) => stream.upstream?.stop() ?? Promise.resolve()));
    // The app is shutting down; stop the shared readiness trackers so no poll
    // timer survives it.
    for (const stream of streams) stream.tracker?.dispose();
  }

  private enqueue(stream: UserStream, event: NativeEvent): void {
    stream.queue = stream.queue
      .then(() => this.handle(stream, event))
      .catch(() => {
        // One failed refetch or shape must not end the stream.
        this.log(`dropped a ${event.type} event after an error`);
      });
  }

  private async handle(stream: UserStream, event: NativeEvent): Promise<void> {
    if (this.closed) return;
    const type = event.type;
    if (type === "model.updated") {
      await stream.tracker?.refresh();
      return;
    }
    if (type === "location.shutdown") return;
    if (type === "filesystem.changed") {
      this.handleFileChanged(stream, event);
      return;
    }

    const data = record(event.data);
    // The stream is global for the server: an event of a session outside this
    // user's workspace belongs to nobody here and is ignored silently.
    const directory = event.location?.directory;
    const sessionID = textField(data, "sessionID");
    if (sessionID !== null && typeof directory === "string") {
      if (!inside(stream.user.workspace, directory)) return;
    }

    switch (type) {
      case "session.created": {
        if (sessionID === null) return;
        const parentID = textField(data, "parentID");
        if (parentID !== null) {
          stream.sessions.set(sessionID, { parentID });
          await this.emitSubagents(stream, parentID);
          return;
        }
        await this.refreshSession(stream, sessionID);
        return;
      }
      case "session.renamed":
      case "session.moved": {
        if (sessionID === null) return;
        await this.refreshSession(stream, sessionID);
        return;
      }
      case "session.deleted": {
        if (sessionID === null) return;
        const meta = stream.sessions.get(sessionID);
        stream.running.delete(sessionID);
        stream.sessions.delete(sessionID);
        stream.summaries.delete(sessionID);
        if (meta?.parentID != null) {
          await this.emitSubagents(stream, meta.parentID);
          return;
        }
        this.emit(stream, { type: "conversation.deleted", id: sessionId(sessionID) });
        return;
      }
      case "session.archived":
      case "session.unarchived": {
        // Archiving affects navigation, not an open chat or a running turn.
        if (sessionID === null) return;
        const session = await stream.client.getSession(sessionID);
        if (this.closed || session.parentID != null) return;
        const project = this.invalidateList(stream, session.location.directory);
        if (project !== null) this.emit(stream, { type: "conversations.changed", project });
        return;
      }
      case "session.execution.started": {
        if (sessionID === null) return;
        stream.running.add(sessionID);
        await this.refreshSession(stream, sessionID);
        return;
      }
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted": {
        if (sessionID === null) return;
        stream.running.delete(sessionID);
        // The turn's end makes the stored record the whole truth again: a
        // read taken after it carries every part's final text.
        stream.textEntries.delete(sessionID);
        const session = await this.refreshSession(stream, sessionID);
        if (session !== null) {
          const outcome: TurnOutcome =
            type === "session.execution.succeeded"
              ? "succeeded"
              : type === "session.execution.failed"
                ? "failed"
                : "interrupted";
          this.turnEnded(stream, session, outcome);
        }
        return;
      }
      case "session.idle": {
        if (sessionID === null) return;
        // The terminal execution event owns the update; idle only clears the
        // running hint (a server may emit either, or both).
        stream.running.delete(sessionID);
        stream.textEntries.delete(sessionID);
        await this.refreshSession(stream, sessionID);
        return;
      }
      case "session.inbox.enqueued": {
        if (sessionID === null) return;
        // Pending messages are not part of a summary: a page shows them from
        // the dedicated event, while a summary change still travels as usual.
        await this.refreshSession(stream, sessionID);
        await this.emitPending(stream, sessionID);
        return;
      }
      case "session.text.delta": {
        const assistantMessageID = textField(data, "assistantMessageID");
        const delta = textField(data, "delta");
        if (sessionID === null || assistantMessageID === null || delta === null) return;
        if (await this.isChild(stream, sessionID)) return;
        const ordinal = ordinalOf(data);
        if (ordinal !== null) {
          const entries = this.entryMap(stream, sessionID, assistantMessageID);
          const entry = entries.get(ordinal);
          if (entry === undefined) {
            // No start was heard for this part: the entry opens here with its
            // beginning missing, and stays unplaced until its end event.
            entries.set(ordinal, { text: delta, complete: false, begunElsewhere: true });
          } else if (!entry.complete) {
            entry.text += delta;
          }
        }
        this.emit(stream, {
          type: "text.delta",
          conversationId: sessionId(sessionID),
          messageId: messageId(assistantMessageID),
          delta,
        });
        return;
      }
      case "session.text.started":
      case "session.text.ended":
      case "session.tool.called":
      case "session.tool.success":
      case "session.tool.failed":
      case "session.step.ended": {
        if (sessionID === null) return;
        const assistantMessageID = textField(data, "assistantMessageID");
        const ordinal = ordinalOf(data);
        if (assistantMessageID !== null && ordinal !== null) {
          const entries = this.entryMap(stream, sessionID, assistantMessageID);
          if (type === "session.text.started") {
            entries.set(ordinal, { text: "", complete: false, begunElsewhere: false });
          } else if (type === "session.text.ended") {
            // The end event's text is the part's whole text: an entry whose
            // beginning was missed becomes whole here, and is placed from
            // this event on.
            const text = textField(data, "text");
            if (text !== null) {
              entries.set(ordinal, { text, complete: true, begunElsewhere: false });
            }
          }
        }
        await this.emitMessage(stream, sessionID, assistantMessageID);
        return;
      }
      case "session.inbox.delivered": {
        if (sessionID === null) return;
        await this.emitMessage(stream, sessionID, textField(data, "inboxID"));
        await this.emitPending(stream, sessionID);
        return;
      }
      case "form.created": {
        const form = record(data?.form);
        await this.emitForms(stream, textField(form, "sessionID"));
        return;
      }
      case "form.replied":
      case "form.cancelled": {
        await this.emitForms(stream, sessionID);
        return;
      }
      default:
        // Unknown event types and success-only native events are ignored.
        return;
    }
  }

  // Invalidate before sending the event so the browser's refetch sees the change.
  private invalidateList(stream: UserStream, directory: string): string | null {
    if (!inside(stream.user.workspace, directory)) return null;
    const projectID = this.deps.projectForDirectory(stream.user, directory);
    if (projectID === null) return null;
    const user = this.deps.userFor(stream.user.config.id) ?? stream.user;
    this.hooks.onSummaryChanged?.(user, projectID);
    return projectID;
  }

  // Refetch one session and write its summary, or its parent's subagent list
  // when it is a child. The event envelope was already checked; the session's
  // own directory must also be inside the workspace, or nothing is written.
  // A session that vanished between the event and this call (a 404) is
  // dropped by the per-event catch.
  private async refreshSession(
    stream: UserStream,
    nativeSessionID: string,
    options: { force?: boolean } = {},
  ): Promise<SessionInfo | null> {
    const session = await stream.client.getSession(nativeSessionID);
    if (this.closed) return null;
    if (!inside(stream.user.workspace, session.location.directory)) {
      stream.sessions.delete(nativeSessionID);
      return null;
    }
    const parentID = session.parentID ?? null;
    stream.sessions.set(nativeSessionID, { parentID });
    if (parentID !== null) {
      await this.emitSubagents(stream, parentID);
      return session;
    }
    const summary = shapeSummary(session, stream.running);
    const serialized = JSON.stringify(summary);
    if (options.force !== true && stream.summaries.get(nativeSessionID) === serialized) {
      return session;
    }
    this.invalidateList(stream, session.location.directory);
    stream.summaries.set(nativeSessionID, serialized);
    this.emit(stream, { type: "conversation.updated", conversation: summary });
    return session;
  }

  // The children of one parent as the browser shows them. A child is never a
  // conversation of its own, and a child recorded outside the workspace is
  // dropped rather than named to the browser. `force` skips the change
  // dedupe — the sync's copy must carry the list even when it is unchanged.
  private async emitSubagents(
    stream: UserStream,
    parentNativeID: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const children = (await stream.client.listChildren(parentNativeID)).filter((child) =>
      inside(stream.user.workspace, child.location.directory),
    );
    if (this.closed) return;
    for (const child of children) {
      stream.sessions.set(child.id, { parentID: parentNativeID });
    }
    const subagents = shapeSubagents(children, stream.running);
    const serialized = JSON.stringify(subagents);
    if (options.force !== true && stream.subagents.get(parentNativeID) === serialized) return;
    stream.subagents.set(parentNativeID, serialized);
    this.emit(stream, {
      type: "subagents.updated",
      conversationId: sessionId(parentNativeID),
      subagents,
    });
  }

  private async emitMessage(
    stream: UserStream,
    nativeSessionID: string,
    nativeMessageID: string | null,
  ): Promise<void> {
    if (nativeMessageID === null) return;
    if (await this.isChild(stream, nativeSessionID)) return;
    if (this.closed) return;
    // The events carry the message id on both the mock and the real server.
    const native = await stream.client.getMessage(nativeSessionID, nativeMessageID);
    if (this.closed) return;
    const shaped = shapeMessages([native], { running: stream.running.has(nativeSessionID) });
    const message = shaped.messages[0];
    if (message === undefined) return;
    this.placeEntries(stream, nativeSessionID, nativeMessageID, message);
    this.emit(stream, {
      type: "message.updated",
      conversationId: sessionId(nativeSessionID),
      message,
    });
  }

  // The entries of one message, creating the nested maps on the way.
  private entryMap(
    stream: UserStream,
    nativeSessionID: string,
    nativeMessageID: string,
  ): Map<number, TextEntry> {
    let byMessage = stream.textEntries.get(nativeSessionID);
    if (byMessage === undefined) {
      byMessage = new Map();
      stream.textEntries.set(nativeSessionID, byMessage);
    }
    let entries = byMessage.get(nativeMessageID);
    if (entries === undefined) {
      entries = new Map();
      byMessage.set(nativeMessageID, entries);
    }
    return entries;
  }

  // Places the stream's text into a shaped snapshot while the turn runs: the
  // entry at position `ordinal` replaces the stored text part at that
  // position among the message's text parts, and a part the stored record
  // does not hold yet is added as a new last text part. An entry begun
  // elsewhere stays unplaced until its end event makes it whole.
  private placeEntries(
    stream: UserStream,
    nativeSessionID: string,
    nativeMessageID: string,
    message: DeskMessage,
  ): void {
    if (message.role !== "assistant") return;
    const entries = stream.textEntries.get(nativeSessionID)?.get(nativeMessageID);
    if (entries === undefined || entries.size === 0) return;
    for (const [ordinal, entry] of entries) {
      if (entry.begunElsewhere && !entry.complete) continue;
      let seen = -1;
      let placed = false;
      for (const part of message.parts) {
        if (part.type !== "text") continue;
        seen += 1;
        if (seen === ordinal) {
          part.text = entry.text;
          placed = true;
          break;
        }
      }
      if (!placed) {
        const appended: MessagePart = { type: "text", text: entry.text };
        message.parts = [...message.parts, appended];
      }
    }
  }

  // Asks the hub to send, in band on the user's own stream, a fresh copy of
  // what the stream alone carries for one conversation. A page sends this
  // after a read that found the turn still running: the pieces, tool rows,
  // forms, and subagent states the events carried while that page held no
  // record of the conversation, with every later piece appending to its
  // text. A user without a registered stream — the hub closed, or the user
  // never registered — sends nothing.
  requestSync(user: UserContext, nativeSessionID: string): void {
    const stream = this.streams.get(user.config.id);
    if (stream === undefined) return;
    stream.queue = stream.queue
      .then(() => this.runSync(stream, nativeSessionID))
      .catch(() => {
        // Never log a payload: the reason stays at the event type's level.
        this.log("dropped a conversation sync after an error");
      });
  }

  // The copy itself. Runs as part of the stream's queue, so everything the
  // events had already queued went first and the copy lands after them, in
  // band. The read's ownership rule decides who gets a copy: an unknown
  // session, one outside the workspace, and a child session are not
  // conversations, and nothing is sent for them.
  private async runSync(stream: UserStream, nativeSessionID: string): Promise<void> {
    if (this.closed) return;
    let session: SessionInfo;
    try {
      session = await stream.client.getSession(nativeSessionID);
    } catch {
      return;
    }
    if (this.closed) return;
    if (!inside(stream.user.workspace, session.location.directory)) return;
    const parentID = session.parentID ?? null;
    if (parentID !== null && parentID !== "") return;

    // Fresh reads of the conversation's last user message and its last
    // assistant message. A read taken while a part streams answers with that
    // part's stored text empty or behind the stream, so the entries' text is
    // placed into the assistant snapshot; when the read cannot produce the
    // assistant message while an entry holds its text, the message is sent
    // from the entry alone, as the streaming reply it is.
    let listed: NativeMessage[] = [];
    try {
      // Newest first: the first user message and the first assistant message
      // of the read are the conversation's last ones, on any length of
      // history — an oldest-first page would name the oldest ones.
      listed = await stream.client.listMessages(nativeSessionID, "desc");
    } catch {
      listed = [];
    }
    if (this.closed) return;
    const running = stream.running.has(nativeSessionID);
    const conversationId = sessionId(nativeSessionID);
    const lastUser = listed.find((message) => message.type === "user");
    if (lastUser !== undefined) {
      const shaped = shapeMessages([lastUser], { running });
      const message = shaped.messages[0];
      if (message !== undefined) {
        this.emit(stream, { type: "message.updated", conversationId, message });
      }
    }
    const lastAssistant = listed.find((message) => message.type === "assistant");
    if (lastAssistant !== undefined) {
      const shaped = shapeMessages([lastAssistant], { running });
      const message = shaped.messages[0];
      if (message !== undefined) {
        this.placeEntries(stream, nativeSessionID, lastAssistant.id, message);
        this.emit(stream, { type: "message.updated", conversationId, message });
      }
    } else {
      const byMessage = stream.textEntries.get(nativeSessionID);
      if (byMessage !== undefined) {
        for (const [nativeMessageID, entries] of byMessage) {
          if (entries.size === 0) continue;
          const parts: MessagePart[] = [...entries.values()].map((entry) => ({
            type: "text",
            text: entry.text,
          }));
          const message: DeskMessage = {
            id: messageId(nativeMessageID),
            role: "assistant",
            createdAt: Date.now(),
            parts,
            state: "streaming",
            error: null,
          };
          this.emit(stream, { type: "message.updated", conversationId, message });
        }
      }
    }
    await this.emitForms(stream, nativeSessionID);
    await this.emitSubagents(stream, nativeSessionID, { force: true });
    await this.emitPending(stream, nativeSessionID);
  }

  private async emitPending(stream: UserStream, nativeSessionID: string): Promise<void> {
    if (await this.isChild(stream, nativeSessionID)) return;
    if (this.closed) return;
    const inbox = await stream.client.listInbox(nativeSessionID);
    if (this.closed) return;
    this.emit(stream, {
      type: "pending.updated",
      conversationId: sessionId(nativeSessionID),
      pending: shapePending(inbox),
    });
  }

  private async emitForms(stream: UserStream, nativeSessionID: string | null): Promise<void> {
    if (nativeSessionID === null) return;
    if (await this.isChild(stream, nativeSessionID)) return;
    if (this.closed) return;
    const forms = await stream.client.listForms(nativeSessionID);
    if (this.closed) return;
    this.emit(stream, {
      type: "forms.updated",
      conversationId: sessionId(nativeSessionID),
      forms: shapeForms(forms),
    });
  }

  // Whether a native session is a child. Learned from events and refetches;
  // an unknown session is fetched once. A session outside the workspace counts
  // as "not a conversation" too, so callers drop the frame.
  private async isChild(stream: UserStream, nativeSessionID: string): Promise<boolean> {
    const cached = stream.sessions.get(nativeSessionID);
    if (cached !== undefined) return cached.parentID !== null;
    const session = await stream.client.getSession(nativeSessionID);
    if (this.closed) return true;
    if (!inside(stream.user.workspace, session.location.directory)) {
      stream.sessions.delete(nativeSessionID);
      return true;
    }
    const parentID = session.parentID ?? null;
    stream.sessions.set(nativeSessionID, { parentID });
    return parentID !== null;
  }

  private turnEnded(stream: UserStream, session: SessionInfo, outcome: TurnOutcome): void {
    // close() may run while a terminal event is being refetched; after it,
    // neither a frame nor a hook call may happen.
    if (this.closed) return;
    if (!inside(stream.user.workspace, session.location.directory)) return;
    // The hook snapshots a project, never the whole workspace: the session's
    // directory maps to its project exactly like a file change does. The
    // workspace root itself maps to nothing, so it is never snapshotted and
    // never initialized as a repository.
    const projectID = this.deps.projectForDirectory(stream.user, session.location.directory);
    if (projectID === null) return;
    const user = this.deps.userFor(stream.user.config.id) ?? stream.user;
    this.hooks.onTurnEnd?.(user, projectID, outcome);
  }

  private handleFileChanged(stream: UserStream, event: NativeEvent): void {
    if (this.closed) return;
    const data = record(event.data);
    const nativePath = textField(data, "file");
    const directory = event.location?.directory;
    const user = this.deps.userFor(stream.user.config.id) ?? stream.user;
    const projectID =
      typeof directory === "string" ? this.deps.projectForDirectory(user, directory) : null;
    const projectDir = projectID === null ? null : user.projectDir(projectID);
    if (projectID === null) return;
    this.emit(stream, {
      type: "files.changed",
      project: projectID,
      path: projectRelative(projectDir, nativePath),
    });
  }

  private emit(stream: UserStream, event: DeskEvent): void {
    // close() can land while an event is being refetched; no frame after it.
    if (this.closed) return;
    const parsed = deskEventSchema.safeParse(event);
    if (!parsed.success) {
      // Never log the payload: it may carry user content.
      this.log(`dropped a ${event.type} event that does not match the contract`);
      return;
    }
    for (const subscriber of stream.subscribers) subscriber.push(parsed.data);
  }
}
