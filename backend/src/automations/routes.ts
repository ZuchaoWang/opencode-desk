import type { FastifyPluginAsync } from "fastify";
import type { ConversationService } from "../conversations/service.js";
import type { ProjectService } from "../projects/service.js";

export interface AutomationRoutesOptions {
  conversations: ConversationService;
  projects: ProjectService;
}

// `GET /api/projects/:projectId/automations` lives here: the read-only list
// of the project's OpenCode automations.
export const automationRoutes: FastifyPluginAsync<AutomationRoutesOptions> = async () => {};
