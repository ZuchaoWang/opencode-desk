import { automationsResponseSchema } from "@desk/contract";
import type { FastifyPluginAsync } from "fastify";
import type { ConversationService } from "../conversations/service.js";
import type { ProjectService } from "../projects/service.js";
import { createAutomationService } from "./service.js";

export interface AutomationRoutesOptions {
  conversations: ConversationService;
  projects: ProjectService;
}

// `GET /api/projects/:projectId/automations` lives here: the read-only list
// of the project's OpenCode automations. Unknown projects answer 404; a
// server without the experimental endpoint answers an empty list and
// `supported: false`; every other native failure maps like a conversation
// read.
export const automationRoutes: FastifyPluginAsync<AutomationRoutesOptions> = async (app, opts) => {
  const automations = createAutomationService({
    conversations: opts.conversations,
    projects: opts.projects,
  });
  app.get("/api/projects/:projectId/automations", async (request) => {
    const { projectId } = request.params as { projectId: string };
    const result = await automations.list(request.user, projectId);
    return automationsResponseSchema.parse(result);
  });
};
