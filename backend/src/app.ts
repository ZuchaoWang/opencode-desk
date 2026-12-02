import { type AppConfig, errorCodes } from "@desk/contract";
import fastifyStatic from "@fastify/static";
import fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { authPlugin, meResponse } from "./auth/plugin.js";
import { DeskError, formatZodError } from "./common/errors.js";
import { applySecurityHeaders, jsonError } from "./common/http.js";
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
  // Replaces the default no-op write hook; tests pass a spy.
  fileHooks?: FileHooks | undefined;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const staticDir = options.staticDir;
  const app = fastify({
    logger: { level: options.logLevel ?? "info" },
    trustProxy: false,
    bodyLimit: 1024 * 1024,
  });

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
    // Fastify's body-limit failure carries statusCode 413 (FastifyError is a
    // type-only export, so the check stays structural).
    if (error instanceof Error && (error as FastifyError).statusCode === 413) {
      return jsonError(reply, 413, errorCodes.tooLarge, "this request body is too large");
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

  await app.register(projectRoutes, { projects });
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
