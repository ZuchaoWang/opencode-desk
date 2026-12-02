import { type AppConfig, type ErrorCode, errorCodes } from "@desk/contract";
import fastifyStatic from "@fastify/static";
import fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { authPlugin, meResponse } from "./auth/plugin.js";
import { DeskError, formatZodError } from "./common/errors.js";
import { applySecurityHeaders, jsonError } from "./common/http.js";
import { conversationRoutes } from "./conversations/routes.js";
import { type ConversationService, createConversationService } from "./conversations/service.js";
import { type FileHooks, filesRoutes } from "./files/routes.js";
import { createFileService } from "./files/service.js";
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

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const staticDir = options.staticDir;
  const app = fastify({
    logger: { level: options.logLevel ?? "info" },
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
    // The message goes to the log only; the browser gets no internals.
    request.log.error({ err: error }, "unhandled request error");
    return jsonError(reply, 500, errorCodes.internal, "an internal error occurred");
  });

  app.setNotFoundHandler((request, reply) => {
    const pathname = (request.raw.url ?? "/").split("?")[0] ?? "/";
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return jsonError(reply, 404, errorCodes.notFound, "unknown API route");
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

  // Called directly so the auth guard and `request.user` apply app-wide.
  await authPlugin(app, {
    tokenSecret: options.tokenSecret,
    config: options.config,
    passwords: options.passwords,
  });

  app.get("/api/health", async () => ({ status: "ok" }));
  app.get("/api/me", async (request) => meResponse(request.user.config));

  const projects = createProjectService();
  const files = createFileService(projects);
  const conversations =
    options.conversations ?? createConversationService({ projects, passwords: options.passwords });

  await app.register(projectRoutes, { projects, conversations });
  await app.register(conversationRoutes, { conversations });
  await app.register(filesRoutes, {
    files,
    projects,
    maxUploadBytes: options.config.maxUploadBytes,
    // Task 10 wires the default hook to the events hub and Git snapshots.
    hooks: options.fileHooks ?? { afterWrite: () => {} },
  });
  await app.register(previewRoutes, { projects, files, config: options.config });

  if (staticDir !== undefined) {
    await app.register(fastifyStatic, {
      root: staticDir,
      wildcard: false,
      index: false,
    });
  }

  return app;
}
