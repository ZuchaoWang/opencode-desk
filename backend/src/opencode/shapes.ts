// Schemas for the subset of the native OpenCode V2 HTTP API that Desk uses,
// as observed on OpenCode 2.4.3 and re-checked on 2.6.7, which changed them
// only by additions (see docs/implementation/opencode-2.6.7.openapi.json).
//
// Every native response is parsed with one of these before any of its fields
// reaches Desk code. Unknown properties are kept but never forwarded: some
// native endpoints return secret values (model headers, credentials), so the
// browser only ever sees the DTOs in @desk/contract.
import { z } from "zod";

const ms = z.number().int().nonnegative();

export const sessionIdSchema = z.string().regex(/^ses/);
export const messageIdSchema = z.string().regex(/^msg_/);

// --- GET /api/info -----------------------------------------------------------

export const serverInfoSchema = z.looseObject({
  version: z.string(),
});
export type ServerInfo = z.infer<typeof serverInfoSchema>;

// --- GET /api/model -----------------------------------------------------------

export const modelListSchema = z.looseObject({
  data: z.array(z.looseObject({ id: z.string() })),
});

// --- sessions -----------------------------------------------------------------

export const sessionInfoSchema = z.looseObject({
  id: sessionIdSchema,
  parentID: sessionIdSchema.nullable().optional(),
  title: z.string().nullable().optional(),
  outcome: z.enum(["succeeded", "failed", "interrupted"]).nullable().optional(),
  time: z.looseObject({
    created: ms,
    updated: ms,
    busy: ms.optional(),
    idle: ms.optional(),
    archived: ms.optional(),
  }),
  location: z.looseObject({ directory: z.string() }),
});
export type SessionInfo = z.infer<typeof sessionInfoSchema>;

export const sessionsPageSchema = z.looseObject({
  data: z.array(sessionInfoSchema),
  cursor: z.looseObject({ previous: z.string().nullable(), next: z.string().nullable() }),
});
export type SessionsPage = z.infer<typeof sessionsPageSchema>;

export const activeSessionsSchema = z.looseObject({
  data: z.record(z.string(), z.looseObject({ type: z.literal("running") })),
});
export type ActiveSessions = z.infer<typeof activeSessionsSchema>;

// --- messages -------------------------------------------------------------------

export const structuredErrorSchema = z.looseObject({
  type: z.string().optional(),
  message: z.string(),
  status: z.number().int().optional(),
});

const assistantTextPart = z.looseObject({
  type: z.literal("text"),
  text: z.string(),
});
// A reasoning part carries its text and its times. Every field but `type` is
// optional: a part that has just started may hold neither yet, and a part
// that fails this schema would send its whole message to the catch-all kind
// below, which drops the message from the transcript.
const assistantReasoningPart = z.looseObject({
  type: z.literal("reasoning"),
  text: z.string().optional(),
  time: z.looseObject({ created: ms.optional(), completed: ms.optional() }).optional(),
});
const toolStateRunning = z.looseObject({ status: z.literal("running") });
const toolStateStreaming = z.looseObject({ status: z.literal("streaming") });
const toolStateCompleted = z.looseObject({ status: z.literal("completed") });
const toolStateError = z.looseObject({ status: z.literal("error") });
const assistantToolPart = z.looseObject({
  type: z.literal("tool"),
  id: z.string(),
  name: z.string(),
  executed: z.boolean().optional(),
  state: z.union([toolStateRunning, toolStateStreaming, toolStateCompleted, toolStateError]),
  time: z.looseObject({ created: ms.optional(), ran: ms.optional(), completed: ms.optional() }),
});

export const userMessageSchema = z.looseObject({
  id: messageIdSchema,
  type: z.literal("user"),
  time: z.looseObject({ created: ms }),
  text: z.string(),
});
export const assistantMessageSchema = z.looseObject({
  id: messageIdSchema,
  type: z.literal("assistant"),
  time: z.looseObject({ created: ms, completed: ms.optional() }),
  content: z.array(z.union([assistantTextPart, assistantReasoningPart, assistantToolPart])),
  finish: z.enum(["stop", "length", "tool-calls", "content-filter", "error", "unknown"]).optional(),
  error: structuredErrorSchema.nullable().optional(),
});
export const idleMessageSchema = z.looseObject({
  id: messageIdSchema,
  type: z.literal("idle"),
  time: z.looseObject({ created: ms }),
  outcome: z.enum(["succeeded", "failed", "interrupted"]),
  error: structuredErrorSchema.nullable().optional(),
});
// Every other message kind (compaction, system, synthetic, ...) is ignored.
const otherMessageSchema = z.looseObject({
  id: z.string(),
  type: z.string(),
});

export const nativeMessageSchema = z.union([
  userMessageSchema,
  assistantMessageSchema,
  idleMessageSchema,
  otherMessageSchema,
]);
export type NativeMessage = z.infer<typeof nativeMessageSchema>;

export const messagesPageSchema = z.looseObject({
  data: z.array(nativeMessageSchema),
  cursor: z.looseObject({ previous: z.string().nullable(), next: z.string().nullable() }),
});
export type MessagesPage = z.infer<typeof messagesPageSchema>;

// --- inbox -----------------------------------------------------------------------

export const inboxUserSchema = z.looseObject({
  id: messageIdSchema,
  sessionID: sessionIdSchema,
  type: z.literal("user"),
  time: z.looseObject({ created: ms }),
  payload: z.looseObject({ text: z.string() }),
  delivery: z.enum(["steer", "queue"]).optional(),
});
export type InboxUser = z.infer<typeof inboxUserSchema>;

export const inboxItemSchema = z.union([
  inboxUserSchema,
  z.looseObject({ id: z.string(), type: z.string() }),
]);
export type InboxItem = z.infer<typeof inboxItemSchema>;

// --- forms -------------------------------------------------------------------------

const formWhen = z.looseObject({ key: z.string(), op: z.string(), value: z.unknown() });

const formCommon = {
  key: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
  when: z.array(formWhen).optional(),
};
const formStringField = z.looseObject({
  ...formCommon,
  type: z.literal("string"),
  options: z.array(z.looseObject({ value: z.string(), label: z.string() })).optional(),
  placeholder: z.string().optional(),
  default: z.string().optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  pattern: z.string().optional(),
});
const formNumberField = z.looseObject({
  ...formCommon,
  type: z.literal("number"),
  default: z.number().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
});
const formIntegerField = z.looseObject({
  ...formCommon,
  type: z.literal("integer"),
  default: z.number().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
});
const formBooleanField = z.looseObject({
  ...formCommon,
  type: z.literal("boolean"),
  default: z.boolean().optional(),
});
const formMultiselectField = z.looseObject({
  ...formCommon,
  type: z.literal("multiselect"),
  options: z.array(z.looseObject({ value: z.string(), label: z.string() })),
  default: z.array(z.string()).optional(),
});
const formExternalField = z.looseObject({
  ...formCommon,
  type: z.literal("external"),
  url: z.string(),
});

export const nativeFormFieldSchema = z.union([
  formStringField,
  formNumberField,
  formIntegerField,
  formBooleanField,
  formMultiselectField,
  formExternalField,
]);
export type NativeFormField = z.infer<typeof nativeFormFieldSchema>;

export const nativeFormSchema = z.looseObject({
  id: z.string().min(1),
  sessionID: sessionIdSchema,
  title: z.string(),
  fields: z.array(nativeFormFieldSchema).min(1),
});
export type NativeForm = z.infer<typeof nativeFormSchema>;

export const formValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export type FormValue = z.infer<typeof formValueSchema>;

// --- diffs ----------------------------------------------------------------------------

export const fileDiffSchema = z.looseObject({
  file: z.string(),
  status: z.enum(["added", "deleted", "modified"]),
  additions: z.number(),
  deletions: z.number(),
});
export type FileDiff = z.infer<typeof fileDiffSchema>;

// --- events (GET /api/event, server-sent events) ----------------------------------------

// One SSE `data:` line, parsed. Only the envelope is validated here; each
// consumer validates the `data` payload it cares about.
export const nativeEventSchema = z.looseObject({
  id: z.string().optional(),
  type: z.string().min(1),
  created: ms.optional(),
  location: z.looseObject({ directory: z.string().optional() }).optional(),
  data: z.unknown().optional(),
});
export type NativeEvent = z.infer<typeof nativeEventSchema>;

export const sessionEventDataSchema = z.looseObject({ sessionID: sessionIdSchema });
