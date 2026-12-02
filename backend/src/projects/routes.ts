import {
  errorCodes,
  projectCreateRequestSchema,
  projectResponseSchema,
  projectsResponseSchema,
} from "@desk/contract";
import type { FastifyPluginAsync } from "fastify";
import { jsonError } from "../common/http.js";
import type { ProjectService } from "./service.js";

export interface ProjectRoutesOptions {
  projects: ProjectService;
}

export const projectRoutes: FastifyPluginAsync<ProjectRoutesOptions> = async (app, opts) => {
  app.get("/api/projects", async (request) => {
    const projects = await opts.projects.list(request.user);
    return projectsResponseSchema.parse({ projects });
  });

  app.post("/api/projects", async (request, reply) => {
    const { name } = projectCreateRequestSchema.parse(request.body);
    const project = await opts.projects.create(request.user, name);
    reply.code(201);
    return projectResponseSchema.parse({ project, conversations: [] });
  });

  // Task 3 completes this route with the project detail and its conversations.
  app.get("/api/projects/:projectId", async (_request, reply) => {
    return jsonError(reply, 404, errorCodes.notFound, "this project does not exist");
  });
};
