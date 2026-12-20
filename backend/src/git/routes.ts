import type { FastifyPluginAsync } from "fastify";

// `GET /api/projects/:projectId/git` lives here: the read-only summary of the
// project root's own Git repository.
export const gitRoutes: FastifyPluginAsync = async () => {};
