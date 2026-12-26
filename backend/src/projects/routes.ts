import {
  errorCodes,
  projectCreateRequestSchema,
  projectResponseSchema,
  projectsResponseSchema,
} from "@desk/contract";
import type { FastifyPluginAsync } from "fastify";
import { jsonError } from "../common/http.js";
import type { ConversationService } from "../conversations/service.js";
import { closeProject, openProject, type ProjectService } from "./service.js";
import { readProjectTimes } from "./times.js";

export interface ProjectRoutesOptions {
  projects: ProjectService;
  conversations: ConversationService;
}

// Counts come from the conversation service's cached list, so one listing
// costs the same as one conversation list call per project.
const counterFor =
  (
    conversations: ConversationService,
    user: Parameters<ConversationService["list"]>[0],
  ): ((projectId: string) => Promise<number>) =>
  async (projectId) =>
    (await conversations.list(user, projectId)).length;

export const projectRoutes: FastifyPluginAsync<ProjectRoutesOptions> = async (app, opts) => {
  app.get("/api/projects", async (request) => {
    const projects = await opts.projects.list(
      request.user,
      counterFor(opts.conversations, request.user),
    );
    return projectsResponseSchema.parse({ projects });
  });

  app.post("/api/projects", async (request, reply) => {
    const { name } = projectCreateRequestSchema.parse(request.body);
    const project = await opts.projects.create(request.user, name);
    // A brand-new project has no conversations yet.
    reply.code(201);
    return projectResponseSchema.parse({ project, conversations: [] });
  });

  app.get("/api/projects/:projectId", async (request, reply) => {
    const { projectId } = request.params as { projectId: string };
    // list() resolves the project directory and 404s on an unknown project.
    const conversations = await opts.conversations.list(request.user, projectId);
    const project = (
      await opts.projects.list(request.user, counterFor(opts.conversations, request.user))
    ).find((candidate) => candidate.id === projectId);
    if (project === undefined) {
      return jsonError(reply, 404, errorCodes.notFound, "this project does not exist");
    }
    return projectResponseSchema.parse({ project, conversations });
  });

  // The project folder's own times: read-only, and independent of any
  // conversation. A project whose entry is not a directory answers 404, like
  // its detail.
  app.get("/api/projects/:projectId/times", async (request, reply) => {
    const { projectId } = request.params as { projectId: string };
    const handle = openProject(request.user, projectId);
    if (handle === null) {
      return jsonError(reply, 404, errorCodes.notFound, "this project does not exist");
    }
    try {
      return readProjectTimes(handle);
    } finally {
      closeProject(handle);
    }
  });
};
