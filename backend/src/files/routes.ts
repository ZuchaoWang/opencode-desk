import { basename, extname } from "node:path";
import {
  errorCodes,
  fileEntryResponseSchema,
  fileEntrySchema,
  filesResponseSchema,
  filesUploadResponseSchema,
  mkdirRequestSchema,
  renameRequestSchema,
} from "@desk/contract";
import multipart from "@fastify/multipart";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { UserContext } from "../common/config.js";
import { DeskError } from "../common/errors.js";
import type { ProjectService } from "../projects/service.js";
import type { FileService, StagedUpload } from "./service.js";

// Called after every successful write, so Task 10 can take a Git snapshot.
export type FileHooks = {
  afterWrite(user: UserContext, projectDir: string): void;
};

export interface FileRoutesOptions {
  files: FileService;
  projects: ProjectService;
  hooks: FileHooks;
  maxUploadBytes: number;
  maxUploadFiles: number;
  maxUploadTotalBytes: number;
}

const CONTENT_TYPES: Record<string, string> = {
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export const contentTypeFor = (name: string): string =>
  CONTENT_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";

// RFC 5987 value: the UTF-8 name, percent-encoded, usable in
// `Content-Disposition: inline; filename*=UTF-8''…`.
export function encodeFilename(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function contentDisposition(name: string, attachment: boolean): string {
  return `${attachment ? "attachment" : "inline"}; filename*=UTF-8''${encodeFilename(basename(name))}`;
}

const projectParamsSchema = z.object({ projectId: z.string() });
const directoryQuerySchema = z.object({ path: z.string().default("") });
const rawQuerySchema = z.object({ path: z.string().min(1), download: z.string().optional() });

function requireProject(request: FastifyRequest, projects: ProjectService): string {
  const { projectId } = projectParamsSchema.parse(request.params);
  const dir = projects.resolveDir(request.user, projectId);
  if (dir === null) throw new DeskError(404, errorCodes.notFound, "this project does not exist");
  return dir;
}

export const filesRoutes: FastifyPluginAsync<FileRoutesOptions> = async (app, opts) => {
  // The plugin's default per-file limit is Fastify's body limit, 1 MiB here,
  // sized for JSON bodies. Left alone it cuts every part at that size, far
  // below `maxUploadBytes`, and ends the request with its own 413. The file
  // writer enforces the per-file limit instead: it stops keeping bytes at the
  // limit, drains the part so the answer is delivered, and the request stays
  // atomic. The parser must not cut first.
  await app.register(multipart, { limits: { fileSize: Infinity } });

  function notifyWrite(request: FastifyRequest, projectDir: string): void {
    try {
      opts.hooks.afterWrite(request.user, projectDir);
    } catch (error) {
      request.log.error({ err: error }, "file write hook failed");
    }
  }

  app.get("/api/projects/:projectId/files", async (request) => {
    const { projectId } = projectParamsSchema.parse(request.params);
    const { path: dirRelative } = directoryQuerySchema.parse(request.query);
    const result = await opts.files.list(request.user, projectId, dirRelative);
    return filesResponseSchema.parse(result);
  });

  // Uploads to one project run one at a time. Committing moves an existing
  // entry aside and a failed commit puts it back; two requests doing that to
  // the same name at once could remove each other's file. A request waits for
  // the one before it, its drain included.
  const inflight = new Map<string, Promise<unknown>>();
  function serialized<T>(projectDir: string, receive: () => Promise<T>): Promise<T> {
    const previous = inflight.get(projectDir) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(receive);
    inflight.set(projectDir, run);
    return run.finally(() => {
      if (inflight.get(projectDir) === run) inflight.delete(projectDir);
    });
  }

  app.post("/api/projects/:projectId/files/upload", async (request, reply) => {
    const projectDir = requireProject(request, opts.projects);
    return serialized(projectDir, () => receive(request, reply, projectDir));
  });

  async function receive(
    request: FastifyRequest,
    reply: FastifyReply,
    projectDir: string,
  ): Promise<unknown> {
    const { projectId } = projectParamsSchema.parse(request.params);
    const { path: dirRelative } = directoryQuerySchema.parse(request.query);
    if (!request.isMultipart()) {
      throw new DeskError(
        400,
        errorCodes.invalidRequest,
        "this request must be multipart/form-data",
      );
    }

    const staged: StagedUpload[] = [];
    let totalBytes = 0;
    let failure: unknown = null;
    try {
      for await (const part of request.parts()) {
        if (part.type !== "file") continue;
        // Every part is read to its end even after a failure, so the answer is
        // always delivered instead of the connection being cut.
        if (part.fieldname !== "files" || failure !== null) {
          part.file.resume();
          continue;
        }
        try {
          if (staged.length >= opts.maxUploadFiles) {
            throw new DeskError(413, errorCodes.tooLarge, "too many files in one upload");
          }
          const upload = await opts.files.stageUploaded(
            request.user,
            projectId,
            dirRelative,
            part.filename,
            part.file,
            opts.maxUploadBytes,
          );
          staged.push(upload);
          totalBytes += upload.size;
          if (totalBytes > opts.maxUploadTotalBytes) {
            throw new DeskError(
              413,
              errorCodes.tooLarge,
              "this upload is larger than the request limit",
            );
          }
        } catch (error) {
          if (failure === null) failure = error;
          part.file.resume();
        }
      }
    } catch {
      // The parser stopped on the body itself. When no part has failed yet,
      // the body is unusable — incomplete or malformed — which is the client's
      // fault: a 400 in Desk's words, never the parser's text or a 500.
      if (failure === null) {
        failure = new DeskError(
          400,
          errorCodes.invalidRequest,
          "the multipart body is malformed or incomplete",
        );
      }
      // The parser unpiped the request; read the rest so the client can finish
      // sending and still receives the answer.
      request.raw.resume();
    }
    if (failure !== null) {
      await opts.files.discardUploads(staged);
      throw failure;
    }
    if (staged.length === 0) {
      throw new DeskError(400, errorCodes.invalidRequest, "no files were uploaded");
    }
    // Nothing was visible until here: one rename pass, then one hook.
    const entries = await opts.files.commitUploads(staged);
    notifyWrite(request, projectDir);
    reply.code(201);
    return filesUploadResponseSchema.parse({
      entries: entries.map((entry) => fileEntrySchema.parse(entry)),
    });
  }

  app.post("/api/projects/:projectId/files/mkdir", async (request, reply) => {
    const { projectId } = projectParamsSchema.parse(request.params);
    const projectDir = requireProject(request, opts.projects);
    const { path: dirRelative, name } = mkdirRequestSchema.parse(request.body);
    const entry = await opts.files.mkdir(request.user, projectId, dirRelative, name);
    notifyWrite(request, projectDir);
    reply.code(201);
    return fileEntryResponseSchema.parse({ entry: fileEntrySchema.parse(entry) });
  });

  app.post("/api/projects/:projectId/files/rename", async (request) => {
    const { projectId } = projectParamsSchema.parse(request.params);
    const projectDir = requireProject(request, opts.projects);
    const { path: relative, name } = renameRequestSchema.parse(request.body);
    const entry = await opts.files.rename(request.user, projectId, relative, name);
    notifyWrite(request, projectDir);
    return fileEntryResponseSchema.parse({ entry: fileEntrySchema.parse(entry) });
  });

  app.delete("/api/projects/:projectId/files", async (request, reply) => {
    const { projectId } = projectParamsSchema.parse(request.params);
    const projectDir = requireProject(request, opts.projects);
    const { path: relative } = directoryQuerySchema.parse(request.query);
    await opts.files.remove(request.user, projectId, relative);
    notifyWrite(request, projectDir);
    return reply.code(204).send();
  });

  app.get("/api/projects/:projectId/files/raw", async (request, reply) => {
    const { projectId } = projectParamsSchema.parse(request.params);
    const { path: relative, download } = rawQuerySchema.parse(request.query);
    const opened = await opts.files.open(request.user, projectId, relative);
    reply.header("content-type", contentTypeFor(relative));
    reply.header("content-length", String(opened.size));
    reply.header("content-disposition", contentDisposition(relative, download === "1"));
    reply.header("cache-control", "no-store");
    // Marks the response for the sandbox CSP in app.ts's onSend hook.
    reply.header("x-desk-sandbox", "1");
    return reply.send(opened.stream);
  });
};
