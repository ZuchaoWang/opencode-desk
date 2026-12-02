// Conversation routes. All sit under the app-wide bearer guard; bodies are
// parsed with the request schemas from @desk/contract and every response is
// parsed with the matching response schema before it is sent. 202 answers
// mean OpenCode accepted the message, not that the agent replied.
import {
  conversationCreateRequestSchema,
  conversationCreateResponseSchema,
  conversationSchema,
  conversationsResponseSchema,
  errorCodes,
  formReplyRequestSchema,
  messageSendRequestSchema,
  messageSendResponseSchema,
  stopResponseSchema,
} from "@desk/contract";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { DeskError } from "../common/errors.js";
import type { ConversationService } from "./service.js";

export interface ConversationRoutesOptions {
  conversations: ConversationService;
}

// The contract defines no query schema for the search; validate by hand.
function searchOf(request: FastifyRequest): string | undefined {
  const q = (request.query as Record<string, unknown>).q;
  if (q === undefined) return undefined;
  if (typeof q !== "string") {
    throw new DeskError(400, errorCodes.invalidRequest, "the query parameter q must be a string");
  }
  return q;
}

export const conversationRoutes: FastifyPluginAsync<ConversationRoutesOptions> = async (
  app,
  opts,
) => {
  app.get("/api/projects/:projectId/conversations", async (request) => {
    const { projectId } = request.params as { projectId: string };
    const conversations = await opts.conversations.list(request.user, projectId, searchOf(request));
    return conversationsResponseSchema.parse({ conversations });
  });

  app.post("/api/projects/:projectId/conversations", async (request, reply) => {
    const { projectId } = request.params as { projectId: string };
    const input = conversationCreateRequestSchema.parse(request.body);
    const created = await opts.conversations.sendFirst(request.user, projectId, input);
    reply.code(202);
    return conversationCreateResponseSchema.parse({ conversation: created });
  });

  app.get("/api/projects/:projectId/conversations/:chatId", async (request) => {
    const { projectId, chatId } = request.params as { projectId: string; chatId: string };
    const conversation = await opts.conversations.get(request.user, projectId, chatId);
    return conversationSchema.parse(conversation);
  });

  app.post("/api/projects/:projectId/conversations/:chatId/messages", async (request, reply) => {
    const { projectId, chatId } = request.params as { projectId: string; chatId: string };
    const input = messageSendRequestSchema.parse(request.body);
    await opts.conversations.send(request.user, projectId, chatId, input);
    reply.code(202);
    return messageSendResponseSchema.parse({ accepted: true });
  });

  app.post("/api/projects/:projectId/conversations/:chatId/stop", async (request) => {
    const { projectId, chatId } = request.params as { projectId: string; chatId: string };
    const interrupted = await opts.conversations.stop(request.user, projectId, chatId);
    return stopResponseSchema.parse({ interrupted });
  });

  app.post(
    "/api/projects/:projectId/conversations/:chatId/forms/:formId/reply",
    async (request, reply) => {
      const { projectId, chatId, formId } = request.params as {
        projectId: string;
        chatId: string;
        formId: string;
      };
      const { answer } = formReplyRequestSchema.parse(request.body);
      await opts.conversations.replyForm(request.user, projectId, chatId, formId, answer);
      reply.code(204);
      return undefined;
    },
  );
};
