// Shaping of native OpenCode records into the browser-facing DTOs of
// @desk/contract. Pure functions: no I/O, no state. Tool arguments and
// output, and every field the interface does not show are dropped here, so
// nothing unexamined crosses to the browser. The model's reasoning is the
// one content passed on besides reply text.
//
// Ids must already satisfy the contract's patterns and pass through
// untouched. A non-compliant id is a server fault: the shaper throws so the
// response fails loudly as 500 `internal` instead of carrying an id the
// browser cannot send back. A provider failure is reduced to a reason from
// the contract's closed vocabulary; its text is never copied into a payload.
import {
  type ConversationSummary,
  type DeskForm,
  type DeskMessage,
  type FormField,
  MESSAGE_ID,
  type MessagePart,
  type PendingMessage,
  SESSION_ID,
  type Subagent,
} from "@desk/contract";
import type {
  InboxItem,
  InboxUser,
  NativeForm,
  NativeFormField,
  NativeMessage,
  SessionInfo,
} from "../opencode/shapes.js";
import { classifyFailure } from "./failure.js";

type AssistantMessage = Extract<NativeMessage, { type: "assistant" }>;
type UserMessage = Extract<NativeMessage, { type: "user" }>;
type IdleMessage = Extract<NativeMessage, { type: "idle" }>;
type VisibleFormField = Exclude<NativeFormField, { type: "external" }>;

// The catch-all native variant types `type` as `string`, so plain `===`
// checks keep it in every narrowed branch and the record fields stay
// unknown. These predicates exclude it, the way the parsed schema does.
function isUser(message: NativeMessage): message is UserMessage {
  return message.type === "user";
}

function isAssistant(message: NativeMessage): message is AssistantMessage {
  return message.type === "assistant";
}

function isIdle(message: NativeMessage): message is IdleMessage {
  return message.type === "idle";
}

// Message ids on the wire must satisfy the contract's MESSAGE_ID pattern.
export function messageId(id: string): string {
  if (!MESSAGE_ID.safeParse(id).success) {
    // The error names the kind only; the value never reaches a log.
    throw new Error("invalid message id");
  }
  return id;
}

// Session ids on the wire must satisfy the contract's SESSION_ID pattern.
export function sessionId(id: string): string {
  if (!SESSION_ID.safeParse(id).success) {
    throw new Error("invalid session id");
  }
  return id;
}

function shapeParts(message: AssistantMessage): MessagePart[] {
  const parts: MessagePart[] = [];
  for (const part of message.content) {
    if (part.type === "text") {
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "reasoning") {
      // A part that has not ended has no completion time. A part without a
      // start time of its own begins with its message.
      parts.push({
        type: "reasoning",
        text: part.text ?? "",
        startedAt: part.time?.created ?? message.time.created,
        completedAt: part.time?.completed ?? null,
      });
    } else if (part.type === "tool") {
      const status =
        part.state.status === "completed"
          ? "completed"
          : part.state.status === "error"
            ? "error"
            : "running";
      parts.push({
        type: "tool",
        id: part.id,
        name: part.name,
        status,
        startedAt: part.time.created ?? message.time.created,
        completedAt: part.time.completed ?? null,
      });
    }
  }
  return parts;
}

// Transcripts, oldest first. `incomplete` reports that the last assistant
// message never finished while no turn is running: OpenCode was cut off
// mid-turn and recorded no outcome.
export function shapeMessages(
  native: NativeMessage[],
  options: { running: boolean },
): { messages: DeskMessage[]; incomplete: boolean } {
  const lastAssistant = native.findLast(isAssistant);
  const messages: DeskMessage[] = [];
  for (const message of native) {
    if (isUser(message)) {
      messages.push({
        id: messageId(message.id),
        role: "user",
        text: message.text,
        createdAt: message.time.created,
      });
      continue;
    }
    if (isAssistant(message)) {
      const unfinished = message.time.completed === undefined;
      const state = unfinished
        ? options.running
          ? "streaming"
          : "incomplete"
        : message.finish === "error"
          ? "error"
          : "complete";
      messages.push({
        id: messageId(message.id),
        role: "assistant",
        createdAt: message.time.created,
        parts: shapeParts(message),
        state,
        error: classifyFailure(message.error),
      });
      continue;
    }
    if (isIdle(message)) {
      messages.push({
        id: messageId(message.id),
        role: "notice",
        outcome: message.outcome,
        error: classifyFailure(message.error),
        createdAt: message.time.created,
        source: "opencode",
      });
    }
    // Every other native kind (compaction, system, ...) is dropped.
  }
  return {
    messages,
    incomplete:
      !options.running && lastAssistant !== undefined && lastAssistant.time.completed === undefined,
  };
}

const isVisible = (field: NativeFormField): field is VisibleFormField =>
  field.type !== "external" && field.hidden !== true;

function shapeField(field: VisibleFormField): FormField {
  const common = {
    key: field.key,
    title: field.title ?? null,
    description: field.description ?? null,
    required: field.required ?? false,
  };
  switch (field.type) {
    case "string":
      return {
        ...common,
        type: "string",
        options: field.options ?? null,
        placeholder: field.placeholder ?? null,
        default: field.default ?? null,
        minimum: null,
        maximum: null,
      };
    case "number":
    case "integer":
      return {
        ...common,
        type: field.type,
        options: null,
        placeholder: null,
        default: field.default ?? null,
        minimum: field.minimum ?? null,
        maximum: field.maximum ?? null,
      };
    case "boolean":
      return {
        ...common,
        type: "boolean",
        options: null,
        placeholder: null,
        default: field.default ?? null,
        minimum: null,
        maximum: null,
      };
    case "multiselect":
      return {
        ...common,
        type: "multiselect",
        options: field.options,
        placeholder: null,
        default: field.default ?? null,
        minimum: null,
        maximum: null,
      };
  }
}

// Pending question forms. External and hidden fields cannot be answered in
// Desk; a form whose every field is such is dropped entirely. Conditional
// display rules (`when`) are dropped with the field kept unconditionally.
export function shapeForms(native: NativeForm[]): DeskForm[] {
  const forms: DeskForm[] = [];
  for (const form of native) {
    const fields = form.fields.filter(isVisible).map((field) => shapeField(field));
    if (fields.length === 0) continue;
    forms.push({ id: form.id, title: form.title, fields });
  }
  return forms;
}

export function shapeSubagents(children: SessionInfo[], active: Set<string>): Subagent[] {
  return children.map((child) => {
    const running = active.has(child.id);
    return {
      id: sessionId(child.id),
      title: child.title ?? "",
      state: running ? "running" : "idle",
      createdAt: child.time.created,
      endedAt: running ? null : child.time.updated,
    };
  });
}

// Messages OpenCode accepted into the inbox but has not delivered yet, in the
// server's order. Only the user's own prompt items become pending messages;
// any other native inbox item kind stays out of the browser.
export function shapePending(inbox: readonly InboxItem[]): PendingMessage[] {
  return inbox
    .filter((item): item is InboxUser => item.type === "user")
    .map((item) => ({
      id: messageId(item.id),
      text: item.payload.text,
      createdAt: item.time.created,
    }));
}

export function shapeSummary(session: SessionInfo, active: Set<string>): ConversationSummary {
  return {
    id: sessionId(session.id),
    title: session.title ?? "",
    state: active.has(session.id) ? "running" : "idle",
    outcome: session.outcome ?? null,
    updatedAt: session.time.updated,
  };
}
