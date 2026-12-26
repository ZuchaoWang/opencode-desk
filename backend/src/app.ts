import { isAbsolute, relative, sep } from "node:path";
import { type AppConfig, type ErrorCode, errorCodes } from "@desk/contract";
import fastifyStatic from "@fastify/static";
import fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { authPlugin, meResponse } from "./auth/plugin.js";
import { automationRoutes } from "./automations/routes.js";
import { userContext } from "./common/config.js";
import { DeskError, formatZodError } from "./common/errors.js";
import { applySecurityHeaders, jsonError } from "./common/http.js";
import { conversationRoutes } from "./conversations/routes.js";
import { type ConversationService, createConversationService } from "./conversations/service.js";
import { EventsHub } from "./events/hub.js";
import { eventRoutes } from "./events/routes.js";
import { type FileHooks, filesRoutes } from "./files/routes.js";
import { createFileService } from "./files/service.js";
import { gitRoutes } from "./git/routes.js";
import { catchUp, type SnapshotLog, snapshotProject } from "./git/snapshot.js";
import { previewRoutes } from "./previews/routes.js";
import { projectRoutes } from "./projects/routes.js";
import { createProjectService } from "./projects/service.js";

export interface BuildAppOptions {
  config: AppConfig;
  tokenSecret: Buffer;
  passwords: Record<string, string>;
  // Frontend build directory; unset in tests and until the frontend exists.
  staticDir?: string | undefined;
  logLevel?: string | undefined;
  // Test seam: an externally built conversation service. Production builds
  // one from the projects service and the control passwords.
  conversations?: ConversationService;
  // Replaces the default no-op write hook; tests pass a spy.
  fileHooks?: FileHooks | undefined;
  // Test seam: a short heartbeat for the browser event stream.
  events?: { heartbeatMs?: number } | undefined;
  // Test seam: where the log lines go; unset writes to stdout.
  logStream?: { write(line: string): void } | undefined;
}

// Client errors Fastify raises before a handler runs, mapped to the contract.
// Unknown 4xx codes fall back to invalid_request: still a client fault.
function statusCodeToErrorCode(status: number): ErrorCode {
  switch (status) {
    case 401:
      return errorCodes.unauthorized;
    case 403:
      return errorCodes.forbidden;
    case 404:
      return errorCodes.notFound;
    case 409:
      return errorCodes.conflict;
    case 413:
      return errorCodes.tooLarge;
    case 415:
      return errorCodes.unsupported;
    case 429:
      return errorCodes.tooManyRequests;
    default:
      return errorCodes.invalidRequest;
  }
}

function clientErrorMessage(status: number): string {
  switch (status) {
    case 413:
      return "this request body is too large";
    case 415:
      return "the request content type is not supported";
    default:
      return "the request is invalid";
  }
}

// Git snapshots for the live streams: a finished turn commits the project it
// ran in. The hook is fire-and-forget — a failing snapshot is logged and never
// fails the turn, the stream, or a request. The project travels by id and the
// snapshot opens it through the one opener; a name that is a link snapshots
// nothing. Exported so the wiring tests can pass a stub hub and observe the
// commits.
export function wireGitSnapshots(hub: EventsHub, log: SnapshotLog): void {
  // The promise is returned for the wiring test; the hub discards it, so a
  // snapshot still never holds a turn, a stream, or a request open.
  hub.hooks.onTurnEnd = async (user, projectId, outcome) => {
    await snapshotProject(user, projectId, `turn ${outcome}`, log);
  };
}

// The conversation service answers a project's list from a cache held for
// five seconds; the hub's summary events are what make an answer stale. The
// hub calls the hook synchronously, before the frame reaches a page, so a
// refetch that the frame triggers cannot be served the old answer. Exported
// so the wiring tests can pass a stub hub and observe the drops.
export function wireConversationLists(hub: EventsHub, conversations: ConversationService): void {
  hub.hooks.onSummaryChanged = (user, projectId) => {
    conversations.invalidateList(user, projectId);
  };
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const staticDir = options.staticDir;
  const app = fastify({
    logger: {
      level: options.logLevel ?? "info",
      ...(options.logStream !== undefined ? { stream: options.logStream } : {}),
    },
    trustProxy: false,
    bodyLimit: 1024 * 1024,
  });
  // The API speaks JSON only. Dropping Fastify's built-in text/plain parser
  // makes any non-JSON content type a client error (415 unsupported media
  // type) instead of a parsed string that would fail schema validation with a
  // confusing message.
  app.removeContentTypeParser(["text/plain"]);

  // Security headers on every response, including errors and static files.
  // A route marks itself with `x-desk-sandbox: 1` to opt into the sandbox CSP
  // (raw file and preview responses, built by later tasks).
  app.addHook("onSend", async (_request, reply) => {
    const sandbox = reply.getHeader("x-desk-sandbox") === "1";
    if (sandbox) reply.removeHeader("x-desk-sandbox");
    applySecurityHeaders(reply, { sandbox });
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DeskError) {
      return jsonError(reply, error.status, error.code, error.message);
    }
    if (error instanceof ZodError) {
      return jsonError(reply, 400, errorCodes.invalidRequest, formatZodError(error));
    }
    // Client errors Fastify raises while routing or parsing (malformed JSON,
    // unsupported media type, body over the limit): answer with the status
    // code and a generic message. Fastify's own message can echo body
    // fragments, so neither it nor the error object reaches the browser, and
    // only the code goes to the log.
    if (error instanceof Error) {
      const statusCode = (error as FastifyError).statusCode;
      if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
        const code = statusCodeToErrorCode(statusCode);
        request.log.warn({ statusCode, code }, "client request rejected");
        return jsonError(reply, statusCode, code, clientErrorMessage(statusCode));
      }
    }
    // The log carries the error's name, its status, and the problem code
    // Desk answers with, never the message or a stack: an OpenCodeError's
    // message embeds the native error body verbatim, and native text never
    // leaves the server.
    const withStatus = error as { status?: unknown; statusCode?: unknown };
    const status =
      typeof withStatus.status === "number"
        ? withStatus.status
        : typeof withStatus.statusCode === "number"
          ? withStatus.statusCode
          : null;
    const name = error instanceof Error ? error.name : "unknown error";
    request.log.error({ name, status, code: errorCodes.internal }, "unhandled request error");
    return jsonError(reply, 500, errorCodes.internal, "an internal error occurred");
  });

  app.setNotFoundHandler((request, reply) => {
    const pathname = (request.raw.url ?? "/").split("?")[0] ?? "/";
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return jsonError(reply, 404, errorCodes.notFound, "unknown API route");
    }
    // The application root is the shell, whatever the client claims to accept:
    // a plain `curl http://host/` must land on the interface, not a 404.
    if (staticDir !== undefined && request.method === "GET" && pathname === "/") {
      return reply.sendFile("index.html");
    }
    const accept = request.headers.accept;
    if (
      staticDir !== undefined &&
      request.method === "GET" &&
      typeof accept === "string" &&
      accept.includes("text/html")
    ) {
      // Single-page application: any non-API HTML navigation gets the shell.
      return reply.sendFile("index.html");
    }
    return jsonError(reply, 404, errorCodes.notFound, "this page does not exist");
  });

  // The conversation service owns the per-user clients, readiness trackers and
  // the send gate. It is built before the auth plugin so `/api/me` and
  // `/api/auth/session` report the same state the send path enforces.
  const projects = createProjectService();
  const conversations =
    options.conversations ?? createConversationService({ projects, passwords: options.passwords });
  const files = createFileService({
    readAsOwner: (handle, relative) =>
      conversations.clientFor(handle.user).readFile(handle.realPath, relative),
  });

  // Called directly so the auth guard and `request.user` apply app-wide.
  await authPlugin(app, {
    tokenSecret: options.tokenSecret,
    config: options.config,
    passwords: options.passwords,
    stateFor: (user) => conversations.readiness(user),
  });

  app.get("/api/health", async () => ({ status: "ok" }));
  app.get("/api/me", async (request) =>
    meResponse(request.user.config, conversations.readiness(request.user)),
  );

  // One upstream per configured user, shared by every browser of that user.
  // Registering all users at start keeps each user's event stream warm and
  // gives a fresh browser a current status frame without a cold connection.
  const hub = new EventsHub({
    clientFor: (user) => conversations.clientFor(user),
    readinessFor: (user) => conversations.trackerFor(user),
    userFor: (userId) => {
      const user = options.config.users.find((candidate) => candidate.id === userId);
      return user === undefined ? undefined : userContext(options.config, user);
    },
    projectForDirectory: (user, directory) => {
      const rel = relative(user.workspace, directory);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
      const projectId = rel.split(sep)[0];
      if (projectId === undefined || projectId.startsWith(".")) return null;
      // Only a real project directory of this user counts, so a path in the
      // workspace that is not a project never becomes a files.changed event.
      return projects.resolveDir(user, projectId) === null ? null : projectId;
    },
    log: (message) => {
      app.log.warn(message);
    },
  });
  for (const user of options.config.users) hub.register(userContext(options.config, user));

  // One logger for every snapshot line: failures at warn, one line per commit
  // at info. No file names, no paths — see the snapshot module.
  const snapshotLog: SnapshotLog = {
    info: (message) => app.log.info(message),
    warn: (message) => app.log.warn(message),
  };
  const gitSnapshots = options.config.gitSnapshots;
  if (gitSnapshots) {
    wireGitSnapshots(hub, snapshotLog);
  }
  wireConversationLists(hub, conversations);

  // Startup catch-up per user, when automatic snapshots are enabled: commits
  // what an earlier run or the agent left behind before this process started.
  // Runs in the background; it never blocks the start and its failure never
  // fails it.
  if (gitSnapshots) {
    for (const user of options.config.users) {
      const context = userContext(options.config, user);
      void catchUp(context, snapshotLog).catch(() => {
        app.log.warn({ userId: user.id }, "startup catch-up failed");
      });
    }
  }

  app.addHook("onClose", async () => {
    await hub.close();
  });

  await app.register(projectRoutes, { projects, conversations });
  await app.register(gitRoutes);
  await app.register(automationRoutes, { conversations, projects });
  await app.register(conversationRoutes, { conversations, hub });
  // The default hook commits the project after every browser write; tests
  // pass a spy instead. The project travels by id. With automatic snapshots
  // off, writes run no hook.
  const fileHooks: FileHooks =
    options.fileHooks ??
    (gitSnapshots
      ? {
          afterWrite: (user, projectId) => {
            void snapshotProject(user, projectId, "file write", snapshotLog);
          },
        }
      : { afterWrite: () => {} });

  await app.register(filesRoutes, {
    files,
    maxUploadBytes: options.config.maxUploadBytes,
    maxUploadFiles: options.config.maxUploadFiles,
    maxUploadTotalBytes: options.config.maxUploadTotalBytes,
    hooks: fileHooks,
  });
  await app.register(previewRoutes, { files, config: options.config });
  await app.register(eventRoutes, {
    hub,
    tokenSecret: options.tokenSecret,
    ...(options.events?.heartbeatMs !== undefined
      ? { heartbeatMs: options.events.heartbeatMs }
      : {}),
  });

  if (staticDir !== undefined) {
    await app.register(fastifyStatic, {
      root: staticDir,
      wildcard: false,
      index: false,
    });
  }

  return app;
}
