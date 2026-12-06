// Conversations over the native OpenCode API. One conversation is one native
// session bound to a project directory. Every method first authorizes the
// project through ProjectService.resolveDir and then checks that the session
// really lives in that directory, so a session of another project or user is
// never served. OpenCode owns all conversation state; Desk keeps only a
// short-lived list cache and per-user client and readiness handles.
import {
  type Conversation,
  type ConversationSummary,
  errorCodes,
  type OpencodeState,
} from "@desk/contract";
import type { UserContext } from "../common/config.js";
import { DeskError } from "../common/errors.js";
import { OpenCodeClient } from "../opencode/client.js";
import { OpenCodeError } from "../opencode/errors.js";
import type { InboxUser, NativeMessage, SessionInfo } from "../opencode/shapes.js";
import type { ProjectService } from "../projects/service.js";
import { ReadinessTracker } from "./readiness.js";
import {
  messageId,
  sessionId,
  shapeForms,
  shapeMessages,
  shapeSubagents,
  shapeSummary,
} from "./shaping.js";

const PAGE_LIMIT = 100;
const MAX_SESSIONS = 500;
const DEFAULT_CACHE_MS = 5000;

export type ConversationService = {
  list(user: UserContext, projectId: string, search?: string): Promise<ConversationSummary[]>;
  get(user: UserContext, projectId: string, chatId: string): Promise<Conversation>;
  // The read's authorization front half, for a caller that must be sure the
  // conversation exists and belongs here without reading its record: the
  // project must exist, the server must be configured, and the session must
  // live in the project and be no child. Throws the read's errors.
  ensureConversation(user: UserContext, projectId: string, chatId: string): Promise<void>;
  sendFirst(
    user: UserContext,
    projectId: string,
    input: { text: string; clientSessionId: string; clientMessageId: string },
  ): Promise<{ id: string }>;
  send(
    user: UserContext,
    projectId: string,
    chatId: string,
    input: { text: string; clientMessageId: string },
  ): Promise<void>;
  stop(user: UserContext, projectId: string, chatId: string): Promise<boolean>;
  replyForm(
    user: UserContext,
    projectId: string,
    chatId: string,
    formId: string,
    answer: Record<string, string | number | boolean | string[]>,
  ): Promise<void>;
  readiness(user: UserContext): OpencodeState;
  // The same tracker `readiness` reads, for consumers that need to observe
  // changes (the events hub). Null when the user has no control password:
  // there is no reachable server, so no tracker is created and no probe runs.
  trackerFor(user: UserContext): ReadinessTracker | null;
  clientFor(user: UserContext): OpenCodeClient;
  // Drops one project's cached list. The events hub calls it when a summary
  // event is about to make the cached answers stale; the send paths drop
  // through their own closure.
  invalidateList(user: UserContext, projectId: string): void;
};

export function createConversationService(options: {
  projects: ProjectService;
  passwords: Record<string, string>;
  // Test seam for the cache lifetime; production caches a list for 5 seconds.
  cacheMs?: number;
  // Test seam for the client timeout; production waits 30 seconds.
  timeoutMs?: number;
}): ConversationService {
  const cacheMs = options.cacheMs ?? DEFAULT_CACHE_MS;
  const clientTimeoutMs = options.timeoutMs;
  const clients = new Map<string, OpenCodeClient>();
  const trackers = new Map<string, ReadinessTracker>();
  const listCache = new Map<string, { at: number; summaries: ConversationSummary[] }>();

  const clientFor = (user: UserContext): OpenCodeClient => {
    const existing = clients.get(user.config.id);
    if (existing !== undefined) return existing;
    // A missing control password cannot succeed; the empty password keeps the
    // client constructible while readiness reports `unavailable`.
    const client = new OpenCodeClient({
      baseUrl: user.config.opencodeUrl,
      password: options.passwords[user.config.id] ?? "",
      ...(clientTimeoutMs !== undefined ? { timeoutMs: clientTimeoutMs } : {}),
    });
    clients.set(user.config.id, client);
    return client;
  };

  // A user without a control password has no reachable server: reads answer
  // `opencode_unavailable` without a call, writes are already gated by the
  // readiness state that reports `unavailable` for the same reason.
  const refuseWithoutPassword = (user: UserContext): void => {
    if (options.passwords[user.config.id] === undefined) {
      throw new DeskError(
        503,
        errorCodes.opencodeUnavailable,
        "OpenCode is not configured for this account",
      );
    }
  };

  // Synchronous view of the user's readiness state. The first call creates the
  // tracker, which probes the model catalog in the background; sends consult
  // this state and refuse until it reports `ready`. `trackerFor` returns the
  // same instance so the events hub can subscribe to its changes.
  const readiness = (user: UserContext): OpencodeState => {
    return trackerFor(user)?.state() ?? "unavailable";
  };

  const trackerFor = (user: UserContext): ReadinessTracker | null => {
    // Without a control password there is no reachable server. No tracker is
    // created, so no readiness probe runs at all and every reader reports
    // `unavailable`.
    if (options.passwords[user.config.id] === undefined) return null;
    let tracker = trackers.get(user.config.id);
    if (tracker === undefined) {
      tracker = new ReadinessTracker(clientFor(user));
      trackers.set(user.config.id, tracker);
    }
    return tracker;
  };

  const projectDir = (user: UserContext, projectId: string): string => {
    const dir = options.projects.resolveDir(user, projectId);
    if (dir === null) throw new DeskError(404, errorCodes.notFound, "this project does not exist");
    return dir;
  };

  const loadOwnedSession = async (
    user: UserContext,
    dir: string,
    chatId: string,
  ): Promise<SessionInfo> => {
    let session: SessionInfo;
    try {
      session = await clientFor(user).getSession(chatId);
    } catch (error) {
      if (error instanceof OpenCodeError && error.kind === "http" && error.status === 404) {
        throw new DeskError(404, errorCodes.notFound, "this conversation does not exist");
      }
      throw error;
    }
    if (session.location.directory !== dir) {
      throw new DeskError(404, errorCodes.notFound, "this conversation does not exist");
    }
    // A child session (a subagent run) is never a conversation: it shares
    // its parent's directory, so the directory check above lets it through.
    // Root sessions carry `parentID` absent or null.
    if (typeof session.parentID === "string" && session.parentID !== "") {
      throw new DeskError(404, errorCodes.notFound, "this conversation does not exist");
    }
    return session;
  };

  const cacheKey = (user: UserContext, projectId: string): string =>
    `${user.config.id}\n${projectId}`;

  const invalidateList = (user: UserContext, projectId: string): void => {
    listCache.delete(cacheKey(user, projectId));
  };

  return {
    async list(user, projectId, search) {
      const dir = projectDir(user, projectId);
      refuseWithoutPassword(user);
      const key = cacheKey(user, projectId);
      if (search === undefined) {
        const cached = listCache.get(key);
        if (cached !== undefined && Date.now() - cached.at < cacheMs) return cached.summaries;
      }
      const client = clientFor(user);
      try {
        const sessions: SessionInfo[] = [];
        let cursor: string | undefined;
        do {
          const page = await client.listSessions({
            directory: dir,
            limit: PAGE_LIMIT,
            order: "desc",
            ...(search !== undefined ? { search } : {}),
            ...(cursor !== undefined ? { cursor } : {}),
          });
          sessions.push(...page.data);
          cursor = page.cursor.next ?? undefined;
        } while (cursor !== undefined && sessions.length < MAX_SESSIONS);
        const active = await client.listActive();
        const summaries = sessions
          .slice(0, MAX_SESSIONS)
          .map((session) => shapeSummary(session, active));
        if (search === undefined) listCache.set(key, { at: Date.now(), summaries });
        return summaries;
      } catch (error) {
        mapReadFailure(error);
      }
    },

    async get(user, projectId, chatId) {
      const dir = projectDir(user, projectId);
      refuseWithoutPassword(user);
      try {
        const session = await loadOwnedSession(user, dir, chatId);
        const client = clientFor(user);
        const [messagePage, forms, active, children, inbox] = await Promise.all([
          client.listMessages(chatId, "asc"),
          client.listForms(chatId),
          client.listActive(),
          client.listChildren(chatId),
          client.listInbox(chatId),
        ]);
        const running = active.has(chatId);
        const shaped = shapeMessages(messagePage.data, { running });
        const messages = [...shaped.messages];
        const lastAssistant = messagePage.data.findLast(
          (message): message is Extract<NativeMessage, { type: "assistant" }> =>
            message.type === "assistant",
        );
        // OpenCode records no outcome when it was cut off mid-turn. Desk tells
        // the user the turn was interrupted and marks the reply incomplete.
        if (
          (session.outcome ?? null) === null &&
          !running &&
          shaped.incomplete &&
          lastAssistant !== undefined
        ) {
          messages.push({
            id: `desk-interrupted-${chatId}`,
            role: "notice",
            outcome: "interrupted",
            error: null,
            createdAt: lastAssistant.time.created,
            source: "desk",
          });
        }
        const lastUser = messagePage.data.findLast(
          (message): message is Extract<NativeMessage, { type: "user" }> => message.type === "user",
        );
        return {
          id: sessionId(session.id),
          title: session.title ?? "",
          state: running ? "running" : "idle",
          outcome: session.outcome ?? null,
          startedAt: running && lastUser !== undefined ? lastUser.time.created : null,
          createdAt: session.time.created,
          updatedAt: session.time.updated,
          messages,
          forms: shapeForms(forms),
          subagents: shapeSubagents(children, active),
          pending: inbox
            .filter((item): item is InboxUser => item.type === "user")
            .map((item) => messageId(item.id)),
        };
      } catch (error) {
        mapReadFailure(error);
      }
    },

    async ensureConversation(user, projectId, chatId) {
      const dir = projectDir(user, projectId);
      refuseWithoutPassword(user);
      try {
        await loadOwnedSession(user, dir, chatId);
      } catch (error) {
        mapReadFailure(error);
      }
    },

    async sendFirst(user, projectId, input) {
      const dir = projectDir(user, projectId);
      if (readiness(user) !== "ready") {
        throw new DeskError(
          503,
          errorCodes.opencodeNotReady,
          "OpenCode is not ready to accept messages",
        );
      }
      let session: SessionInfo;
      try {
        session = await clientFor(user).createSession({
          id: input.clientSessionId,
          directory: dir,
        });
      } catch (error) {
        mapSendFailure(error);
      }
      // A client-supplied id may already exist (a retry, or an id from another
      // project or user); only a session inside this project may be used.
      if (session.location.directory !== dir) {
        throw new DeskError(404, errorCodes.notFound, "this conversation does not exist");
      }
      // The refusal every :chatId route has: a child session (a subagent run)
      // is never a conversation, so it is never prompted.
      if (typeof session.parentID === "string" && session.parentID !== "") {
        throw new DeskError(404, errorCodes.notFound, "this conversation does not exist");
      }
      try {
        await clientFor(user).prompt(input.clientSessionId, {
          id: input.clientMessageId,
          text: input.text,
          delivery: "steer",
        });
      } catch (error) {
        mapSendFailure(error);
      }
      invalidateList(user, projectId);
      return { id: sessionId(session.id) };
    },

    async send(user, projectId, chatId, input) {
      const dir = projectDir(user, projectId);
      if (readiness(user) !== "ready") {
        throw new DeskError(
          503,
          errorCodes.opencodeNotReady,
          "OpenCode is not ready to accept messages",
        );
      }
      // The ownership read is a read: if the server cannot be reached for it,
      // the message never left, and the answer is the read failure table's
      // (503 opencode_unavailable), not the catch-all's 500.
      try {
        await loadOwnedSession(user, dir, chatId);
      } catch (error) {
        mapReadFailure(error);
      }
      try {
        await clientFor(user).prompt(chatId, {
          id: input.clientMessageId,
          text: input.text,
          delivery: "steer",
        });
      } catch (error) {
        mapSendFailure(error);
      }
      invalidateList(user, projectId);
    },

    async stop(user, projectId, chatId) {
      const dir = projectDir(user, projectId);
      refuseWithoutPassword(user);
      try {
        await loadOwnedSession(user, dir, chatId);
        return await clientFor(user).interrupt(chatId);
      } catch (error) {
        mapReadFailure(error);
      }
    },

    async replyForm(user, projectId, chatId, formId, answer) {
      const dir = projectDir(user, projectId);
      await loadOwnedSession(user, dir, chatId);
      try {
        await clientFor(user).replyForm(chatId, formId, answer);
      } catch (error) {
        if (error instanceof OpenCodeError && error.kind === "http") {
          if (error.status === 404) {
            throw new DeskError(404, errorCodes.notFound, "this question no longer exists");
          }
          if (error.status === 409) {
            throw new DeskError(409, errorCodes.conflict, "this question was already answered");
          }
        }
        throw error;
      }
    },

    readiness,

    trackerFor,

    clientFor,

    invalidateList,
  };
}

// The failure table shared by the send calls and the reads. One rule in one
// place decides which OpenCode failures mean "the server could not do its
// job"; the send and read mappings then answer with their own codes.

// The message's fate is unknown: the connection was lost, the server did not
// answer in time, or it answered with a server fault.
function isUnconfirmed(error: OpenCodeError): boolean {
  return (
    error.kind === "network" ||
    error.kind === "timeout" ||
    (error.kind === "http" && (error.status ?? 0) >= 500)
  );
}

// The server cannot be used at all: everything above, plus a rejected or
// missing control password (401/403) and the native unknown-location fault.
function isServerDown(error: OpenCodeError): boolean {
  return (
    isUnconfirmed(error) ||
    (error.kind === "http" &&
      (error.status === 401 ||
        error.status === 403 ||
        (error.status === 404 && error.tag === "LocationNotFoundError")))
  );
}

// Send calls: an unknown project location means the server cannot take the
// message at all (503 opencode_unavailable); a lost or unanswered call leaves
// the outcome unknown (502 uncertain); a message id owned by another session
// is a Desk-side fault (500 internal). Everything else propagates to the
// catch-all handler.
function mapSendFailure(error: unknown): never {
  if (error instanceof OpenCodeError) {
    if (error.kind === "http" && error.status === 404 && error.tag === "LocationNotFoundError") {
      throw new DeskError(
        503,
        errorCodes.opencodeUnavailable,
        "OpenCode does not know this project directory",
      );
    }
    if (isUnconfirmed(error)) {
      throw new DeskError(502, errorCodes.uncertain, "OpenCode did not confirm the message");
    }
    if (error.kind === "http" && error.status === 409) {
      throw new DeskError(500, errorCodes.internal, "OpenCode reports a conflicting message id");
    }
  }
  throw error;
}

// Reads: whatever makes the server unusable answers 503
// `opencode_unavailable`. A missing conversation (a plain 404) and anything
// else keep their own answers, which the caller or the catch-all produces.
function mapReadFailure(error: unknown): never {
  if (error instanceof OpenCodeError && isServerDown(error)) {
    throw new DeskError(
      503,
      errorCodes.opencodeUnavailable,
      "OpenCode cannot be reached right now",
    );
  }
  throw error;
}
