// Shared API contract between the backend and the frontend.
//
// Every DTO the browser receives is one of these schemas. The backend validates
// outgoing data against them in tests; the frontend treats the inferred types as
// the shape of the API. Native OpenCode responses never cross this boundary.
import { z } from "zod";

// --- identifiers -----------------------------------------------------------
//
// Project ids are directory names under the user's workspace. Conversation ids
// are native OpenCode session ids; message ids are native message ids. The
// browser generates client ids before the first Send so a retry cannot create
// a second session or message (OpenCode treats a repeated id as the same item).

export const SESSION_ID = z.string().regex(/^ses_[A-Za-z0-9]{8,64}$/);
export const MESSAGE_ID = z.string().regex(/^msg_[A-Za-z0-9]{8,64}$/);
export const FORM_ID = z.string().min(1).max(128);
export const PROJECT_NAME_MAX_LENGTH = 80;
export const MESSAGE_TEXT_MAX_LENGTH = 100_000;
export const FILE_NAME_MAX_LENGTH = 255;

// --- application configuration (server side only) ---------------------------

export const userConfigSchema = z
  .strictObject({
    username: z.string().trim().min(1).max(64),
    id: z.string().regex(/^\d{2}$/, "two digits"),
    passwordHash: z.string().min(20),
    uid: z.number().int().min(1001).max(65533),
    gid: z.number().int().min(1001).max(65533),
    opencodeUrl: z.url(),
  })
  .refine((user) => isLoopbackUrl(user.opencodeUrl), {
    message: "opencodeUrl must point at container loopback",
    path: ["opencodeUrl"],
  });
export type UserConfig = z.infer<typeof userConfigSchema>;

export const appConfigSchema = z.strictObject({
  port: z.number().int().min(1).max(65535).default(8080),
  // Parent of the user homes (`<homeRoot>/user-<id>`). Tests and development
  // point this at a temporary directory; the deployment leaves the default.
  homeRoot: z.string().min(1).default("/home"),
  previewRoot: z.string().min(1).default("/tmp/opencode-desk/previews"),
  // A per-file limit and the two request-level limits: an upload is staged to
  // temporary files and committed only when every part was staged, so the
  // request as a whole needs a bound of its own. Four files at the per-file
  // limit fit in one request by default.
  maxUploadBytes: z
    .number()
    .int()
    .positive()
    .default(100 * 1024 * 1024),
  maxUploadFiles: z.number().int().positive().default(20),
  maxUploadTotalBytes: z
    .number()
    .int()
    .positive()
    .default(400 * 1024 * 1024),
  // Desk commits project changes automatically after file writes, turn ends,
  // and startup catch-up. Turn it off to leave commits to the agent.
  gitSnapshots: z.boolean().default(true),
  users: z.array(userConfigSchema).min(1),
});
export type AppConfig = z.infer<typeof appConfigSchema>;

function isLoopbackUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

// --- errors ------------------------------------------------------------------

// `error` is a stable machine code the frontend switches on; `message` is a
// short human-readable sentence that never contains a secret or a stack trace.
export const apiErrorSchema = z.object({
  error: z.string().min(1),
  message: z.string().min(1),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const errorCodes = {
  unauthorized: "unauthorized",
  invalidRequest: "invalid_request",
  notFound: "not_found",
  forbidden: "forbidden",
  conflict: "conflict",
  tooManyRequests: "too_many_requests",
  tooLarge: "too_large",
  unsupported: "unsupported",
  conversionFailed: "conversion_failed",
  opencodeUnavailable: "opencode_unavailable",
  opencodeNotReady: "opencode_not_ready",
  uncertain: "uncertain",
  internal: "internal",
} as const;
export type ErrorCode = (typeof errorCodes)[keyof typeof errorCodes];

// --- auth ---------------------------------------------------------------------

export const publicUserSchema = z.object({ id: z.string(), username: z.string() });
export type PublicUser = z.infer<typeof publicUserSchema>;

export const loginRequestSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
});

export const loginResponseSchema = z.object({
  token: z.string().min(1),
  user: publicUserSchema,
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

// `state` reports the user's OpenCode server: `ready` once it answers with a
// loaded model catalog, `starting` while it is reachable but not ready,
// `unavailable` when it cannot be reached.
export const opencodeStateSchema = z.enum(["ready", "starting", "unavailable"]);
export type OpencodeState = z.infer<typeof opencodeStateSchema>;

export const meResponseSchema = z.object({
  user: publicUserSchema,
  opencode: z.object({ state: opencodeStateSchema }),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

// --- projects -------------------------------------------------------------------

export const projectSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  permanent: z.boolean(),
  conversationCount: z.number().int().nonnegative(),
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const projectsResponseSchema = z.object({ projects: z.array(projectSummarySchema) });
export const projectCreateRequestSchema = z.object({
  name: z.string().min(1).max(PROJECT_NAME_MAX_LENGTH),
});
export const projectResponseSchema = z.object({
  project: projectSummarySchema,
  conversations: z.array(z.lazy(() => conversationSummarySchema)),
});
export type ProjectResponse = z.infer<typeof projectResponseSchema>;

// --- conversations -----------------------------------------------------------------

export const turnOutcomeSchema = z.enum(["succeeded", "failed", "interrupted"]);
export type TurnOutcome = z.infer<typeof turnOutcomeSchema>;

// Why a failed turn failed, as far as the browser is told. The server
// classifies the provider's error text into this closed set and drops the
// text: no provider or native sentence reaches the browser, and the interface
// shows its own sentence for the reason.
export const turnFailureReasonSchema = z.enum([
  // Wait a moment, then send again.
  "rate_limited",
  // The server's model credential was refused: tell the operator.
  "credential_rejected",
  // Quota or billing exhausted: tell the operator.
  "quota_exhausted",
  // The model is not available: tell the operator.
  "model_unavailable",
  // The request is too long for the model: start a new conversation.
  "request_too_long",
  // Overloaded or unavailable: try again shortly.
  "service_unavailable",
  // The turn timed out: send again.
  "timed_out",
  // Unrecognized: try again; if it persists, tell the operator. The reason is
  // in OpenCode's own log.
  "other",
]);
export type TurnFailureReason = z.infer<typeof turnFailureReasonSchema>;

export const conversationSummarySchema = z.object({
  id: SESSION_ID,
  title: z.string(),
  state: z.enum(["running", "idle"]),
  outcome: turnOutcomeSchema.nullable(),
  updatedAt: z.number().int().nonnegative(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export const conversationsResponseSchema = z.object({
  conversations: z.array(conversationSummarySchema),
});

export const textPartSchema = z.object({ type: z.literal("text"), text: z.string() });
// The model's reasoning as OpenCode stored it, whole once the part ended. It
// is the one content besides reply text that the contract carries; tool
// arguments and tool output stay out.
export const reasoningPartSchema = z.object({
  type: z.literal("reasoning"),
  text: z.string(),
  startedAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative().nullable(),
});
export const toolPartSchema = z.object({
  type: z.literal("tool"),
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(["running", "completed", "error"]),
  startedAt: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative().nullable(),
});
export const messagePartSchema = z.discriminatedUnion("type", [
  textPartSchema,
  reasoningPartSchema,
  toolPartSchema,
]);
export type MessagePart = z.infer<typeof messagePartSchema>;

export const userMessageSchema = z.object({
  id: MESSAGE_ID,
  role: z.literal("user"),
  text: z.string(),
  createdAt: z.number().int().nonnegative(),
});
export const assistantMessageSchema = z.object({
  id: MESSAGE_ID,
  role: z.literal("assistant"),
  createdAt: z.number().int().nonnegative(),
  parts: z.array(messagePartSchema),
  // `incomplete`: the turn was cut off before OpenCode finished this message.
  state: z.enum(["streaming", "complete", "error", "incomplete"]),
  error: turnFailureReasonSchema.nullable(),
});
// A turn ended. `source` is `opencode` when it recorded the outcome, `desk`
// when Desk inferred `interrupted` after the server was cut off mid-turn.
export const noticeMessageSchema = z.object({
  id: z.string().min(1),
  role: z.literal("notice"),
  outcome: turnOutcomeSchema,
  error: turnFailureReasonSchema.nullable(),
  createdAt: z.number().int().nonnegative(),
  source: z.enum(["opencode", "desk"]),
});
export const messageSchema = z.discriminatedUnion("role", [
  userMessageSchema,
  assistantMessageSchema,
  noticeMessageSchema,
]);
export type DeskMessage = z.infer<typeof messageSchema>;

// A message the user sent that OpenCode accepted into the inbox but has not
// delivered to the agent yet. It is shown with its text while it waits and
// leaves the list when the delivered user message arrives in `messages`.
export const pendingMessageSchema = z.object({
  id: MESSAGE_ID,
  text: z.string(),
  createdAt: z.number().int().nonnegative(),
});
export type PendingMessage = z.infer<typeof pendingMessageSchema>;

export const formFieldSchema = z.object({
  key: z.string().min(1),
  type: z.enum(["string", "number", "integer", "boolean", "multiselect"]),
  title: z.string().nullable(),
  description: z.string().nullable(),
  required: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).nullable(),
  placeholder: z.string().nullable(),
  default: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).nullable(),
  minimum: z.number().nullable(),
  maximum: z.number().nullable(),
});
export type FormField = z.infer<typeof formFieldSchema>;

export const formSchema = z.object({
  id: FORM_ID,
  title: z.string(),
  fields: z.array(formFieldSchema).min(1),
});
export type DeskForm = z.infer<typeof formSchema>;

export const formAnswerValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);
export const formReplyRequestSchema = z.object({
  answer: z.record(z.string(), formAnswerValueSchema),
});

export const subagentSchema = z.object({
  id: SESSION_ID,
  title: z.string(),
  state: z.enum(["running", "idle"]),
  createdAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().nullable(),
});
export type Subagent = z.infer<typeof subagentSchema>;

export const conversationSchema = z.object({
  id: SESSION_ID,
  title: z.string(),
  state: z.enum(["running", "idle"]),
  outcome: turnOutcomeSchema.nullable(),
  // Start of the active turn in epoch milliseconds; null when idle.
  startedAt: z.number().int().nonnegative().nullable(),
  // When OpenCode created the conversation and when it last changed, in epoch
  // milliseconds.
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  messages: z.array(messageSchema),
  forms: z.array(formSchema),
  subagents: z.array(subagentSchema),
  // Messages the user sent that OpenCode has accepted but not yet delivered.
  pending: z.array(pendingMessageSchema),
});
export type Conversation = z.infer<typeof conversationSchema>;

export const conversationCreateRequestSchema = z.object({
  text: z.string().min(1).max(MESSAGE_TEXT_MAX_LENGTH),
  clientSessionId: SESSION_ID,
  clientMessageId: MESSAGE_ID,
});
export const conversationCreateResponseSchema = z.object({
  conversation: z.object({ id: SESSION_ID }),
});

export const messageSendRequestSchema = z.object({
  text: z.string().min(1).max(MESSAGE_TEXT_MAX_LENGTH),
  clientMessageId: MESSAGE_ID,
});
export const messageSendResponseSchema = z.object({ accepted: z.literal(true) });

export const stopResponseSchema = z.object({ interrupted: z.boolean() });

// --- files ------------------------------------------------------------------------

export const fileEntrySchema = z.object({
  name: z.string().min(1),
  // Project-relative path with `/` separators; `''` never appears (root has no entry).
  path: z.string().min(1),
  kind: z.enum(["file", "dir"]),
  size: z.number().int().nonnegative().nullable(),
  modifiedAt: z.number().int().nonnegative().nullable(),
});
export type FileEntry = z.infer<typeof fileEntrySchema>;

export const filesResponseSchema = z.object({
  path: z.string(),
  entries: z.array(fileEntrySchema),
});
export type FilesResponse = z.infer<typeof filesResponseSchema>;

// `mkdir` and `rename` answer with one entry.
export const fileEntryResponseSchema = z.object({ entry: fileEntrySchema });
export type FileEntryResponse = z.infer<typeof fileEntryResponseSchema>;

// `upload` answers with every entry it wrote.
export const filesUploadResponseSchema = z.object({ entries: z.array(fileEntrySchema) });
export type FilesUploadResponse = z.infer<typeof filesUploadResponseSchema>;

export const mkdirRequestSchema = z.object({
  path: z.string(),
  name: z.string().min(1).max(FILE_NAME_MAX_LENGTH),
});
export const renameRequestSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1).max(FILE_NAME_MAX_LENGTH),
});

// --- project status: folder times, Git repository and automations (read-only) -----

// The project folder's own times in epoch milliseconds. `createdAt` is the
// folder's birth time, and null when the filesystem records none. `updatedAt`
// is the folder's last change: a top-level entry created, renamed or removed
// moves it; a change inside a file or a subfolder does not.
export const projectTimesResponseSchema = z.object({
  createdAt: z.number().int().nonnegative().nullable(),
  updatedAt: z.number().int().nonnegative(),
});
export type ProjectTimesResponse = z.infer<typeof projectTimesResponseSchema>;

// The remote a Git repository fetches from.
export const gitRemoteSchema = z.object({
  name: z.string().min(1),
  // The remote's fetch address as text, with any credentials, query string and
  // fragment removed ("github.com/nemo/research"); null when the address
  // cannot be shown safely.
  label: z.string().min(1).nullable(),
  // A web address for the remote. Only an http or https address has one.
  href: z.url().nullable(),
});
export type GitRemote = z.infer<typeof gitRemoteSchema>;

export const gitCommitSchema = z.object({
  hash: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  shortHash: z.string().regex(/^[0-9a-f]{4,64}$/),
  committedAt: z.number().int().nonnegative(),
  subject: z.string(),
});
export type GitCommit = z.infer<typeof gitCommitSchema>;

// Uncommitted changes in the work tree. An untracked file counts as `added`,
// and a path changed both in the index and in the work tree counts once.
export const gitChangesSchema = z.object({
  modified: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
});
export type GitChanges = z.infer<typeof gitChangesSchema>;

// What the project root's own Git repository looks like right now. Desk reads
// it without contacting any remote, so `ahead` and `behind` compare with the
// remote-tracking branch as it was last fetched.
export const projectGitSchema = z.discriminatedUnion("state", [
  // The project root holds no `.git` directory.
  z.object({ state: z.literal("none") }),
  // A repository is there, and Git could not read it.
  z.object({ state: z.literal("unavailable") }),
  z.object({
    state: z.literal("ready"),
    // The checked-out branch; null on a detached HEAD.
    branch: z.string().nullable(),
    // The remote-tracking branch of the current branch, such as "origin/main".
    // Null when the branch tracks none.
    upstream: z.string().nullable(),
    // Commits the branch has that the upstream lacks, and the other way round.
    // Null when the two cannot be compared.
    ahead: z.number().int().nonnegative().nullable(),
    behind: z.number().int().nonnegative().nullable(),
    // Every remote of the repository, the one the current branch tracks
    // first, then the others by name. Empty when there is none.
    remotes: z.array(gitRemoteSchema),
    // The uncommitted changes of the work tree, each path counted once. Before
    // the first commit every path is new.
    changes: gitChangesSchema,
    // The commit the current branch points at; null before the first commit.
    commit: gitCommitSchema.nullable(),
  }),
]);
export type ProjectGit = z.infer<typeof projectGitSchema>;

export const projectGitResponseSchema = z.object({ git: projectGitSchema });

// An OpenCode automation as the interface shows it. What it does is named by
// kind only: its prompt, code, command and output never leave the backend.
export const automationTriggerSchema = z.discriminatedUnion("type", [
  // `at` is an instant or a wall-clock time, as OpenCode stores it.
  z.object({ type: z.literal("at"), at: z.string() }),
  // `every` is a duration such as "90 seconds" or "2 hours".
  z.object({ type: z.literal("every"), every: z.string() }),
  // `cron` is a cron expression such as "0 9 * * 1-5".
  z.object({ type: z.literal("cron"), cron: z.string() }),
  // An event of a connected MCP server.
  z.object({ type: z.literal("event"), server: z.string(), event: z.string() }),
]);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

export const automationSchema = z.object({
  id: z.string().regex(/^aut_/),
  name: z.string(),
  status: z.enum(["active", "paused", "done"]),
  trigger: automationTriggerSchema,
  // The time zone the schedule is written in.
  timeZone: z.string(),
  action: z.enum(["prompt", "code", "shell"]),
  // Epoch milliseconds; null when OpenCode records none.
  nextDueAt: z.number().int().nonnegative().nullable(),
  lastRunAt: z.number().int().nonnegative().nullable(),
  lastOutcome: z.enum(["fired", "late", "skipped", "disabled", "failed", "expired"]).nullable(),
  runCount: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative().nullable(),
  // The conversation that created the automation, when it is a conversation
  // of this project.
  conversation: z.object({ id: SESSION_ID, title: z.string() }).nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type Automation = z.infer<typeof automationSchema>;

export const automationsResponseSchema = z.object({
  automations: z.array(automationSchema),
  // False when the user's OpenCode server has no automation list; the array
  // is then empty.
  supported: z.boolean(),
});

// --- live events (server-sent events, one JSON object per `data:` line) -----------

export const deskEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("opencode.status"), state: opencodeStateSchema }),
  z.object({
    type: z.literal("conversation.updated"),
    conversation: conversationSummarySchema,
  }),
  z.object({ type: z.literal("conversation.deleted"), id: SESSION_ID }),
  z.object({ type: z.literal("conversations.changed"), project: z.string().min(1) }),
  z.object({
    type: z.literal("message.updated"),
    conversationId: SESSION_ID,
    message: messageSchema,
  }),
  z.object({
    type: z.literal("pending.updated"),
    conversationId: SESSION_ID,
    pending: z.array(pendingMessageSchema),
  }),
  z.object({
    type: z.literal("text.delta"),
    conversationId: SESSION_ID,
    messageId: MESSAGE_ID,
    delta: z.string(),
  }),
  z.object({
    type: z.literal("forms.updated"),
    conversationId: SESSION_ID,
    forms: z.array(formSchema),
  }),
  z.object({
    type: z.literal("subagents.updated"),
    conversationId: SESSION_ID,
    subagents: z.array(subagentSchema),
  }),
  // A file under `project` changed through the agent or OpenCode. `path` is
  // project-relative and null when OpenCode did not name one.
  z.object({
    type: z.literal("files.changed"),
    project: z.string().min(1),
    path: z.string().nullable(),
  }),
]);
export type DeskEvent = z.infer<typeof deskEventSchema>;
