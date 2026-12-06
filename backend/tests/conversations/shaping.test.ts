// Tests for the conversation shapers: native OpenCode records in, contract
// DTOs out. Every shaped payload is also parsed with the contract schema it
// will be sent under, so nothing outside the browser contract can slip
// through — ids included: they must already satisfy the contract patterns
// and pass through untouched.
import {
  conversationSummarySchema,
  formSchema,
  type MessagePart,
  messageSchema,
  subagentSchema,
} from "@desk/contract";
import { describe, expect, it } from "vitest";
import {
  messageId,
  sessionId,
  shapeForms,
  shapeMessages,
  shapeSubagents,
  shapeSummary,
} from "../../src/conversations/shaping.js";
import type { NativeForm, NativeMessage, SessionInfo } from "../../src/opencode/shapes.js";

type AssistantContent = Extract<NativeMessage, { type: "assistant" }>["content"];
type ToolPart = Extract<MessagePart, { type: "tool" }>;
type DeskUserMessage = Extract<
  MessagePart extends never ? never : import("@desk/contract").DeskMessage,
  { role: "user" }
>;

const user = (id: string, text: string, created: number): NativeMessage => ({
  id,
  type: "user",
  time: { created },
  text,
});

const assistant = (
  id: string,
  created: number,
  content: AssistantContent,
  options: {
    completed?: number;
    finish?: "stop" | "error" | "tool-calls";
    error?: { type: string; message: string };
  } = {},
): NativeMessage => ({
  id,
  type: "assistant",
  time: options.completed === undefined ? { created } : { created, completed: options.completed },
  content,
  ...(options.finish === undefined ? {} : { finish: options.finish }),
  ...(options.error === undefined ? {} : { error: options.error }),
});

const idle = (
  id: string,
  created: number,
  outcome: "succeeded" | "failed" | "interrupted",
  options: { error?: { type: string; message: string } } = {},
): NativeMessage => ({
  id,
  type: "idle",
  time: { created },
  outcome,
  ...(options.error === undefined ? {} : { error: options.error }),
});

const toolPart = (
  name: string,
  status: "running" | "streaming" | "completed" | "error",
  created: number,
  completed?: number,
): AssistantContent[number] => ({
  type: "tool",
  id: `toolu_${name}`,
  name,
  executed: true,
  state:
    status === "completed"
      ? { status, input: {}, content: [{ type: "text", text: `${name} done` }], metadata: {} }
      : status === "error"
        ? {
            status,
            input: {},
            error: { type: "mock_error", message: `${name} failed` },
            content: [{ type: "text", text: `${name} failed` }],
          }
        : { status, input: {}, metadata: {} },
  time: completed === undefined ? { created } : { created, completed },
});

describe("shapeMessages", () => {
  it("maps a user/assistant/idle sequence to user, assistant (complete), and an opencode notice", () => {
    const native = [
      user("msg_user0001", "hello", 1000),
      assistant("msg_assist01", 1010, [{ type: "text", text: "Hi there" }], {
        completed: 1050,
        finish: "stop",
      }),
      idle("msg_idle0001", 1060, "succeeded"),
    ];
    const { messages, incomplete } = shapeMessages(native, { running: false });
    expect(incomplete).toBe(false);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "notice"]);
    for (const message of messages) messageSchema.parse(message);
    const [userMessage, assistantMessage, notice] = messages;
    expect(userMessage).toEqual({
      id: "msg_user0001",
      role: "user",
      text: "hello",
      createdAt: 1000,
    });
    expect(assistantMessage).toEqual({
      id: "msg_assist01",
      role: "assistant",
      createdAt: 1010,
      parts: [{ type: "text", text: "Hi there" }],
      state: "complete",
      error: null,
    });
    expect(notice).toEqual({
      id: "msg_idle0001",
      role: "notice",
      outcome: "succeeded",
      error: null,
      createdAt: 1060,
      source: "opencode",
    });
  });

  it("keeps reasoning parts with their text and times, and drops unknown message kinds", () => {
    const native: NativeMessage[] = [
      user("msg_user0002", "go", 1),
      assistant(
        "msg_assist02",
        2,
        [
          { type: "reasoning", text: "Plan.", time: { created: 10, completed: 25 } },
          { type: "text", text: "answer" },
        ],
        {
          completed: 3,
          finish: "stop",
        },
      ),
      { id: "evt_compact1", type: "compaction" },
    ];
    const { messages } = shapeMessages(native, { running: false });
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const parts = messages.flatMap((message) =>
      message.role === "assistant" ? message.parts : [],
    );
    expect(parts).toEqual([
      { type: "reasoning", text: "Plan.", startedAt: 10, completedAt: 25 },
      { type: "text", text: "answer" },
    ]);
    for (const message of messages) messageSchema.parse(message);
  });

  it("a reasoning part that has not ended starts with its message when it has no time", () => {
    const native: NativeMessage[] = [
      user("msg_user0003", "go on", 1),
      assistant("msg_assist03", 5, [{ type: "reasoning", text: "so far" }]),
    ];
    const { messages } = shapeMessages(native, { running: true });
    const parts = messages.flatMap((message) =>
      message.role === "assistant" ? message.parts : [],
    );
    expect(parts).toEqual([{ type: "reasoning", text: "so far", startedAt: 5, completedAt: null }]);
  });

  it("maps tool states and times onto tool parts", () => {
    const content: AssistantContent = [
      toolPart("read", "running", 100),
      toolPart("grep", "streaming", 200),
      toolPart("list", "completed", 300, 350),
      toolPart("bash", "error", 400, 440),
    ];
    const { messages } = shapeMessages(
      [assistant("msg_assist03", 90, content, { completed: 500, finish: "stop" })],
      { running: false },
    );
    const parts: MessagePart[] = messages.flatMap((message) =>
      message.role === "assistant" ? message.parts : [],
    );
    const tools = parts.filter((part): part is ToolPart => part.type === "tool");
    expect(tools.map((part) => [part.name, part.status, part.startedAt, part.completedAt])).toEqual(
      [
        ["read", "running", 100, null],
        ["grep", "running", 200, null],
        ["list", "completed", 300, 350],
        ["bash", "error", 400, 440],
      ],
    );
  });

  it("marks an unfinished last assistant message streaming while running and incomplete otherwise", () => {
    const native = [
      user("msg_user0003", "hi", 1),
      assistant("msg_assist04", 2, [{ type: "text", text: "partial" }]),
    ];
    const running = shapeMessages(native, { running: true });
    expect(running.incomplete).toBe(false);
    expect(running.messages.find((message) => message.role === "assistant")?.state).toBe(
      "streaming",
    );
    const stopped = shapeMessages(native, { running: false });
    expect(stopped.incomplete).toBe(true);
    expect(stopped.messages.find((message) => message.role === "assistant")?.state).toBe(
      "incomplete",
    );
  });

  it("marks a turn that ended with an error and carries the classified reason", () => {
    const native = [
      assistant("msg_assist05", 1, [{ type: "text", text: "trying" }], {
        completed: 20,
        finish: "error",
        error: { type: "provider_error", message: "provider free limit reached" },
      }),
      idle("msg_idle0002", 30, "failed"),
    ];
    const { messages } = shapeMessages(native, { running: false });
    const assistants = messages.filter((message) => message.role === "assistant");
    expect(assistants.map((message) => [message.state, message.error])).toEqual([
      ["error", "quota_exhausted"],
    ]);
    const notice = messages.find((message) => message.role === "notice");
    expect(notice).toMatchObject({ outcome: "failed", source: "opencode" });
  });

  it("keeps contract-compliant ids and refuses any other id", () => {
    const native = [
      user("msg_abcdef01", "hi", 1),
      assistant("msg_bandcdef01", 2, [{ type: "text", text: "hey" }], {
        completed: 3,
        finish: "stop",
      }),
    ];
    const first = shapeMessages(native, { running: false });
    expect(first.messages[0]?.id).toBe("msg_abcdef01");
    expect(first.messages[1]?.id).toBe("msg_bandcdef01");
    // A non-compliant id is a server fault: the shaper throws loudly, and
    // the error names the kind but never carries the id itself.
    const thrower = () => shapeMessages([user("msg_7", "hi", 1)], { running: false });
    expect(thrower).toThrowError(/^invalid message id$/);
    expect(() => messageId("msg_7")).toThrowError(/^invalid message id$/);
    expect(messageId("msg_seed0001")).toBe("msg_seed0001");
    expect(() => sessionId("ses_1")).toThrowError(/^invalid session id$/);
    expect(() =>
      shapeSummary({ id: "ses_short", time: { created: 1, updated: 2 } } as SessionInfo, new Set()),
    ).toThrowError(/^invalid session id$/);
  });

  it("classifies provider error text on assistant messages and notices", () => {
    const native = [
      user("msg_scrub001", "go", 1),
      assistant("msg_scrub002", 2, [{ type: "text", text: "trying" }], {
        completed: 3,
        finish: "error",
        error: {
          type: "provider",
          message: "request failed: https://api.vendor.test/v1?key=sk-abcdef123456789012",
        },
      }),
      idle("msg_scrub003", 4, "failed", {
        error: { type: "provider", message: "billing failure: sk-ant-api03-zzz99999999999" },
      }),
    ];
    const { messages, incomplete } = shapeMessages(native, { running: false });
    expect(incomplete).toBe(false);
    const assistantMessage = messages.find((message) => message.role === "assistant");
    // The URL and the key are gone; only the reason crosses.
    expect(assistantMessage?.error).toBe("other");
    const notice = messages.find((message) => message.role === "notice");
    expect(notice?.error).toBe("quota_exhausted");
  });

  it("types a user message out of the union for the compiler", () => {
    const shaped = shapeMessages([user("msg_typing01", "t", 1)], { running: false }).messages[0];
    const check = (message: typeof shaped): message is DeskUserMessage => message?.role === "user";
    expect(check(shaped)).toBe(true);
  });
});

describe("shapeForms", () => {
  it("maps the five renderable field types and drops external, hidden, and when", () => {
    const native = {
      id: "frm_question1",
      sessionID: "ses_parent01",
      title: "Pick one",
      fields: [
        {
          key: "mode",
          type: "string",
          title: "Mode",
          description: "How to run",
          required: true,
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
          placeholder: "pick",
          default: "a",
          minLength: 1,
          maxLength: 10,
          pattern: ".*",
          when: [{ key: "other", op: "eq", value: 1 }],
        },
        { key: "ratio", type: "number", default: 0.5, minimum: 0, maximum: 1 },
        { key: "count", type: "integer", default: 2, minimum: 0, maximum: 10 },
        { key: "confirm", type: "boolean", default: true },
        { key: "tags", type: "multiselect", options: [{ value: "x", label: "X" }], default: ["x"] },
        { key: "link", type: "external", url: "https://example.com", title: "External" },
        { key: "secret", type: "string", title: "Hidden", hidden: true },
      ],
    } satisfies NativeForm;
    const forms = shapeForms([native]);
    expect(forms).toHaveLength(1);
    const parsed = formSchema.parse(forms[0]);
    expect(parsed).toEqual({
      id: "frm_question1",
      title: "Pick one",
      fields: [
        {
          key: "mode",
          type: "string",
          title: "Mode",
          description: "How to run",
          required: true,
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
          placeholder: "pick",
          default: "a",
          minimum: null,
          maximum: null,
        },
        {
          key: "ratio",
          type: "number",
          title: null,
          description: null,
          required: false,
          options: null,
          placeholder: null,
          default: 0.5,
          minimum: 0,
          maximum: 1,
        },
        {
          key: "count",
          type: "integer",
          title: null,
          description: null,
          required: false,
          options: null,
          placeholder: null,
          default: 2,
          minimum: 0,
          maximum: 10,
        },
        {
          key: "confirm",
          type: "boolean",
          title: null,
          description: null,
          required: false,
          options: null,
          placeholder: null,
          default: true,
          minimum: null,
          maximum: null,
        },
        {
          key: "tags",
          type: "multiselect",
          title: null,
          description: null,
          required: false,
          options: [{ value: "x", label: "X" }],
          placeholder: null,
          default: ["x"],
          minimum: null,
          maximum: null,
        },
      ],
    });
  });

  it("drops a form whose fields are all external or hidden", () => {
    const native = {
      id: "frm_external1",
      sessionID: "ses_parent01",
      title: "External only",
      fields: [
        { key: "link", type: "external", url: "https://example.com" },
        { key: "secret", type: "string", hidden: true },
      ],
    } satisfies NativeForm;
    expect(shapeForms([native])).toEqual([]);
  });
});

describe("shapeSubagents", () => {
  it("marks children running when active and idle with an end time otherwise", () => {
    const children: SessionInfo[] = [
      {
        id: "ses_child0001",
        title: "Research note",
        time: { created: 100, updated: 200 },
        location: { directory: "/w" },
      },
      { id: "ses_child0002", time: { created: 300, updated: 400 }, location: { directory: "/w" } },
    ];
    const subagents = shapeSubagents(children, new Set(["ses_child0002"]));
    for (const subagent of subagents) subagentSchema.parse(subagent);
    expect(subagents).toEqual([
      { id: "ses_child0001", title: "Research note", state: "idle", createdAt: 100, endedAt: 200 },
      { id: "ses_child0002", title: "", state: "running", createdAt: 300, endedAt: null },
    ]);
  });
});

describe("shapeSummary", () => {
  it("summarizes a session with fallbacks for title and outcome", () => {
    const session: SessionInfo = {
      id: "ses_summary01",
      time: { created: 10, updated: 20 },
      location: { directory: "/w" },
    };
    expect(shapeSummary(session, new Set())).toEqual({
      id: "ses_summary01",
      title: "",
      state: "idle",
      outcome: null,
      updatedAt: 20,
    });
    const running = shapeSummary(session, new Set(["ses_summary01"]));
    conversationSummarySchema.parse(running);
    expect(running.state).toBe("running");
  });
});
