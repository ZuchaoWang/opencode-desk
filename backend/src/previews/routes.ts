import { closeSync, createReadStream } from "node:fs";
import { mkdir, rename, stat } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { type AppConfig, errorCodes } from "@desk/contract";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { DeskError } from "../common/errors.js";
import { fdPath } from "../common/fds.js";
import { checkPath, hasHiddenEntry } from "../files/paths.js";
import { contentDisposition, requireProject } from "../files/routes.js";
import type { FileService } from "../files/service.js";
import type { ProjectService } from "../projects/service.js";
import { closeProject } from "../projects/service.js";
import { cachedConversion } from "./cache.js";
import { convertToPdf, previewKind } from "./convert.js";

export interface PreviewRoutesOptions {
  projects: ProjectService;
  files: FileService;
  config: AppConfig;
}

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
  app.get("/api/projects/:projectId/files/preview", async (request, reply) => {
    const handle = requireProject(request, opts.projects);
    try {
      const { path: relative } = previewQuerySchema.parse(request.query);

      // Hidden entries answer 404 before the type check reveals anything
      // about them: `opencode.json` is JSON, but it must look absent, not
      // unsupported. The structural rules run first, as on every file route.
      checkPath(relative);
      if (hasHiddenEntry(relative.split("/"))) {
        throw new DeskError(404, errorCodes.notFound, "this file does not exist");
      }

      const kind = previewKind(relative);
      if (kind === "pdf") {
        // The PDF branch reads through files.open as every raw byte does: the
        // stream carries its own verified descriptor.
        const opened = await opts.files.open(handle, relative);
        return sendPdf(reply, opened.stream, opened.size, contentDisposition(relative, false));
      }
      if (kind !== "office") {
        throw new DeskError(415, errorCodes.unsupported, "this file type cannot be previewed");
      }

      // The office branch opens and judges the source through the handle: the
      // conversion copies from the verified descriptor's path while the
      // descriptor is open, so a name swapped mid-request cannot redirect it.
      const source = await opts.files.openSource(handle, relative);
      try {
        const cached = cachedConversion({
          previewRoot: opts.config.previewRoot,
          userId: request.user.config.id,
          projectId: (request.params as { projectId: string }).projectId,
          sourcePath: relative,
          sourceMtimeMs: source.mtimeMs,
          sourceSize: source.size,
        });
        if (!cached.exists) {
          const outputDir = dirname(cached.pdfPath);
          await mkdir(outputDir, { recursive: true, mode: 0o700 });
          const produced = await convertToPdf(fdPath(source.fd), outputDir, {
            extension: extname(relative),
          });
          await rename(produced, cached.pdfPath);
        }
        const pdfInfo = await statOrNull(cached.pdfPath);
        if (pdfInfo === null || !pdfInfo.isFile()) {
          throw new DeskError(
            422,
            errorCodes.conversionFailed,
            "this document could not be converted",
          );
        }
        const name = `${basename(relative, extname(relative))}.pdf`;
        return sendPdf(
          reply,
          createReadStream(cached.pdfPath),
          pdfInfo.size,
          contentDisposition(name, false),
        );
      } finally {
        closeSync(source.fd);
      }
    } finally {
      closeProject(handle);
    }
  });
};
