import { createReadStream } from "node:fs";
import { mkdir, rename, stat } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { type AppConfig, errorCodes } from "@desk/contract";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import type { UserContext } from "../common/config.js";
import { DeskError } from "../common/errors.js";
import { hasHiddenEntry, hasHiddenRealPath, resolveInside } from "../files/paths.js";
import { contentDisposition } from "../files/routes.js";
import type { FileService } from "../files/service.js";
import type { ProjectService } from "../projects/service.js";
import { cachedConversion } from "./cache.js";
import { convertToPdf, previewKind } from "./convert.js";

export interface PreviewRoutesOptions {
  projects: ProjectService;
  files: FileService;
  config: AppConfig;
}

const projectParamsSchema = z.object({ projectId: z.string() });
const previewQuerySchema = z.object({ path: z.string().min(1) });

async function statOrNull(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

function sendPdf(
  reply: FastifyReply,
  stream: NodeJS.ReadableStream,
  size: number,
  disposition: string,
) {
  reply.header("content-type", "application/pdf");
  reply.header("content-length", String(size));
  reply.header("content-disposition", disposition);
  reply.header("cache-control", "no-store");
  // Marks the response for the sandbox CSP in app.ts's onSend hook.
  reply.header("x-desk-sandbox", "1");
  return reply.send(stream);
}

export const previewRoutes: FastifyPluginAsync<PreviewRoutesOptions> = async (app, opts) => {
  function requireProject(user: UserContext, projectId: string): string {
    const dir = opts.projects.resolveDir(user, projectId);
    if (dir === null) throw new DeskError(404, errorCodes.notFound, "this project does not exist");
    return dir;
  }

  app.get("/api/projects/:projectId/files/preview", async (request, reply) => {
    const { projectId } = projectParamsSchema.parse(request.params);
    const projectDir = requireProject(request.user, projectId);
    const { path: relative } = previewQuerySchema.parse(request.query);
    const user = request.user;

    // Hidden entries answer 404 before the type check reveals anything about
    // them: `opencode.json` is JSON, but it must look absent, not unsupported.
    const resolved = resolveInside(projectDir, relative);
    if (hasHiddenEntry(resolved.parts) || hasHiddenRealPath(projectDir, resolved.path)) {
      throw new DeskError(404, errorCodes.notFound, "this file does not exist");
    }

    const kind = previewKind(relative);
    if (kind === "pdf") {
      const opened = await opts.files.open(user, projectId, relative);
      return sendPdf(reply, opened.stream, opened.size, contentDisposition(relative, false));
    }
    if (kind !== "office") {
      throw new DeskError(415, errorCodes.unsupported, "this file type cannot be previewed");
    }

    const info = await statOrNull(resolved.path);
    if (info === null) throw new DeskError(404, errorCodes.notFound, "this file does not exist");
    if (!info.isFile()) {
      throw new DeskError(400, errorCodes.invalidRequest, "this path is not a file");
    }

    const cached = cachedConversion({
      previewRoot: opts.config.previewRoot,
      userId: user.config.id,
      projectId,
      sourcePath: relative,
      sourceMtimeMs: info.mtimeMs,
      sourceSize: info.size,
    });
    if (!cached.exists) {
      const outputDir = dirname(cached.pdfPath);
      await mkdir(outputDir, { recursive: true, mode: 0o700 });
      const produced = await convertToPdf(resolved.path, outputDir);
      await rename(produced, cached.pdfPath);
    }
    const pdfInfo = await statOrNull(cached.pdfPath);
    if (pdfInfo === null || !pdfInfo.isFile()) {
      throw new DeskError(422, errorCodes.conversionFailed, "this document could not be converted");
    }
    const name = `${basename(relative, extname(relative))}.pdf`;
    return sendPdf(
      reply,
      createReadStream(cached.pdfPath),
      pdfInfo.size,
      contentDisposition(name, false),
    );
  });
};
