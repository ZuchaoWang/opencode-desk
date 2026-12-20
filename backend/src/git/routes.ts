import { errorCodes, projectGitResponseSchema } from "@desk/contract";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { DeskError } from "../common/errors.js";
import { closeProject, openProject } from "../projects/service.js";
import { readProjectGit } from "./status.js";

const projectParamsSchema = z.object({ projectId: z.string() });

// `GET /api/projects/:projectId/git`: the read-only summary of the project
// root's own Git repository.
export const gitRoutes: FastifyPluginAsync = async (app) => {
  app.get("/api/projects/:projectId/git", async (request) => {
    const { projectId } = projectParamsSchema.parse(request.params);
    const handle = openProject(request.user, projectId);
    if (handle === null) {
      throw new DeskError(404, errorCodes.notFound, "this project does not exist");
    }
    try {
      const git = await readProjectGit(handle, {
        warn: (message) => request.log.warn(message),
      });
      return projectGitResponseSchema.parse({ git });
    } finally {
      closeProject(handle);
    }
  });
};
