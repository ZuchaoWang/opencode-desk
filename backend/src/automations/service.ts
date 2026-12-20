// Read-only list of a project's OpenCode automations for the Status view. The
// native endpoint is experimental and may be absent: a server without it
// answers `supported: false` and an empty list. Only the fields the interface
// shows leave this module. An automation's prompt, code, command, state, last
// output, directory and project id are dropped here and never reach the
// browser.
import type { Automation, AutomationTrigger } from "@desk/contract";
import { errorCodes } from "@desk/contract";
import { z } from "zod";
import type { UserContext } from "../common/config.js";
import { DeskError, formatZodError } from "../common/errors.js";
import type { ConversationService } from "../conversations/service.js";
import { OpenCodeError } from "../opencode/errors.js";
import type { ProjectService } from "../projects/service.js";

const ms = z.number().int().nonnegative();

const nativeTriggerSchema = z.union([
  z.looseObject({ type: z.literal("at"), at: z.string() }),
  z.looseObject({ type: z.literal("every"), every: z.string() }),
  z.looseObject({ type: z.literal("cron"), cron: z.string() }),
  z.looseObject({ type: z.literal("event"), server: z.string(), event: z.string() }),
]);

// Only `action.type` is mapped; any prompt, code or command beside it stays
// behind with the rest of the unknown fields.
const nativeActionSchema = z.union([
  z.looseObject({ type: z.literal("prompt") }),
  z.looseObject({ type: z.literal("code") }),
  z.looseObject({ type: z.literal("shell") }),
]);

// One Automation.Info record as OpenCode 2.4.3 answers it. Unknown fields are
// tolerated and never forwarded.
const nativeAutomationSchema = z.looseObject({
  id: z.string().regex(/^aut_/),
  name: z.string(),
  status: z.enum(["active", "paused", "done"]),
  trigger: nativeTriggerSchema,
  tz: z.string(),
  action: nativeActionSchema,
  runCount: z.number().int().nonnegative(),
  time: z.looseObject({ created: ms, updated: ms }),
  sessionID: z.string().nullable().optional(),
  nextDueAt: ms.nullable().optional(),
  lastRunAt: ms.nullable().optional(),
  lastOutcome: z
    .enum(["fired", "late", "skipped", "disabled", "failed", "expired"])
    .nullable()
    .optional(),
  expires: ms.nullable().optional(),
});
type NativeAutomation = z.infer<typeof nativeAutomationSchema>;

function mapTrigger(trigger: NativeAutomation["trigger"]): AutomationTrigger {
  switch (trigger.type) {
    case "at":
      return { type: "at", at: trigger.at };
    case "every":
      return { type: "every", every: trigger.every };
    case "cron":
      return { type: "cron", cron: trigger.cron };
    case "event":
      return { type: "event", server: trigger.server, event: trigger.event };
  }
}

const STATUS_RANK: Record<Automation["status"], number> = { active: 0, paused: 1, done: 2 };

// Active first by next due time (undated last), then paused, then done; ties
// by name, then id.
function compareAutomations(a: Automation, b: Automation): number {
  const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (rank !== 0) return rank;
  if (a.status === "active") {
    const aDue = a.nextDueAt ?? Number.POSITIVE_INFINITY;
    const bDue = b.nextDueAt ?? Number.POSITIVE_INFINITY;
    if (aDue !== bDue) return aDue - bDue;
  }
  const byName = a.name.localeCompare(b.name);
  if (byName !== 0) return byName;
  return a.id.localeCompare(b.id);
}

// The failure table the conversation reads use: whatever makes the server
// unusable answers 503 opencode_unavailable; anything else propagates to its
// own mapping or the catch-all. Kept identical to conversations/service.ts.
function isServerDown(error: OpenCodeError): boolean {
  return (
    error.kind === "network" ||
    error.kind === "timeout" ||
    (error.kind === "http" &&
      ((error.status ?? 0) >= 500 ||
        error.status === 401 ||
        error.status === 403 ||
        (error.status === 404 && error.tag === "LocationNotFoundError")))
  );
}

function mapReadFailure(error: unknown): never {
  if (error instanceof OpenCodeError && isServerDown(error)) {
    throw new DeskError(
      503,
      errorCodes.opencodeUnavailable,
      "OpenCode cannot be reached right now",
    );
  }
  throw error;
}

export type AutomationService = {
  list(
    user: UserContext,
    projectId: string,
  ): Promise<{ automations: Automation[]; supported: boolean }>;
};

export function createAutomationService(options: {
  conversations: ConversationService;
  projects: ProjectService;
}): AutomationService {
  return {
    async list(user, projectId) {
      const dir = options.projects.resolveDir(user, projectId);
      if (dir === null) {
        throw new DeskError(404, errorCodes.notFound, "this project does not exist");
      }
      let records: unknown[];
      try {
        records = await options.conversations.clientFor(user).listAutomations({ directory: dir });
      } catch (error) {
        if (error instanceof OpenCodeError && error.kind === "http") {
          // The server does not know this project directory yet: a project
          // created in Desk has no conversation, so OpenCode has never seen
          // it. The list exists; the project simply has no automations.
          if (error.status === 404 && error.tag === "LocationNotFoundError") {
            return { automations: [], supported: true };
          }
          // A server without the experimental automation list has no answer
          // to give: the view shows that automations are unsupported.
          if (error.status === 404 || error.status === 405 || error.status === 501) {
            return { automations: [], supported: false };
          }
        }
        mapReadFailure(error);
      }
      const parsed: NativeAutomation[] = [];
      for (const record of records) {
        const result = nativeAutomationSchema.safeParse(record);
        if (!result.success) {
          // A malformed native record fails the whole request loudly; it is
          // never skipped. The message names field paths only and the app's
          // catch-all neither logs it nor returns it to the browser.
          throw new Error(`unexpected OpenCode automation record: ${formatZodError(result.error)}`);
        }
        parsed.push(result.data);
      }
      const conversations =
        parsed.length > 0 ? await options.conversations.list(user, projectId) : [];
      const conversationsById = new Map(
        conversations.map((conversation) => [conversation.id, conversation]),
      );
      const automations: Automation[] = parsed.map((record) => {
        const sessionId = record.sessionID;
        const conversation =
          typeof sessionId === "string" && sessionId.length > 0
            ? conversationsById.get(sessionId)
            : undefined;
        return {
          id: record.id,
          name: record.name,
          status: record.status,
          trigger: mapTrigger(record.trigger),
          timeZone: record.tz,
          action: record.action.type,
          nextDueAt: record.nextDueAt ?? null,
          lastRunAt: record.lastRunAt ?? null,
          lastOutcome: record.lastOutcome ?? null,
          runCount: record.runCount,
          expiresAt: record.expires ?? null,
          conversation:
            conversation === undefined ? null : { id: conversation.id, title: conversation.title },
          createdAt: record.time.created,
          updatedAt: record.time.updated,
        };
      });
      automations.sort(compareAutomations);
      return { automations, supported: true };
    },
  };
}
