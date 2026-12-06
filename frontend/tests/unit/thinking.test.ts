import type { Conversation, DeskMessage, MessagePart } from "@desk/contract";
import { describe, expect, it } from "vitest";
import {
  changeTimeOf,
  showsThinking,
  THINKING_DELAY_MS,
  thinkingSince,
} from "../../src/store/thinking";

const chatId = "ses_00000001";

function userMessage(id: string, createdAt: number): DeskMessage {
  return { id, role: "user", text: "go", createdAt };
}

function reply(id: string, createdAt: number, parts: MessagePart[]): DeskMessage {
  return { id, role: "assistant", createdAt, parts, state: "streaming", error: null };
}

function notice(id: string, createdAt: number): DeskMessage {
  return { id, role: "notice", outcome: "succeeded", error: null, createdAt, source: "opencode" };
}

function conversation(
  messages: DeskMessage[],
  state: Conversation["state"] = "running",
): Conversation {
  return {
    id: chatId,
    title: "A conversation",
    state,
    outcome: state === "running" ? null : "succeeded",
    startedAt: state === "running" ? 1000 : null,
    createdAt: 1000,
    updatedAt: 2000,
    messages,
    forms: [],
    subagents: [],
    pending: [],
  };
}

const tool = (
  status: "running" | "completed" | "error",
  startedAt: number,
  completedAt: number | null,
): MessagePart => ({ type: "tool", id: "call_1", name: "read", status, startedAt, completedAt });

const reasoning = (startedAt: number, completedAt: number | null): MessagePart => ({
  type: "reasoning",
  text: "Plan.",
  startedAt,
  completedAt,
});

describe("thinkingSince", () => {
  it("is null while no turn runs", () => {
    const idle = conversation([userMessage("msg_u1", 1000), reply("msg_a1", 1010, [])], "idle");
    expect(thinkingSince(idle, 5000)).toBeNull();
  });

  it("is the time of the last change while the reply has shown nothing yet", () => {
    const promptOnly = conversation([userMessage("msg_u1", 1000)]);
    expect(thinkingSince(promptOnly, 5000)).toBe(5000);
    const emptyReply = conversation([userMessage("msg_u1", 1000), reply("msg_a1", 1010, [])]);
    expect(thinkingSince(emptyReply, 5000)).toBe(5000);
  });

  it("is null while the last tool call runs, because its row shows the time", () => {
    const running = conversation([reply("msg_a1", 1010, [tool("running", 2000, null)])]);
    expect(thinkingSince(running, 5000)).toBeNull();
  });

  it("stays null after a prompt joined the transcript while that tool call runs on", () => {
    // A message sent during a running tool call is stored after the reply
    // that holds the call; the row of that call still reports the turn.
    const steered = conversation([
      userMessage("msg_u1", 1000),
      reply("msg_a1", 1010, [tool("running", 2000, null)]),
      userMessage("msg_u2", 2500),
    ]);
    expect(thinkingSince(steered, 5000)).toBeNull();
  });

  it("is the time of the last change after a prompt that followed an ended tool call", () => {
    const steered = conversation([
      userMessage("msg_u1", 1000),
      reply("msg_a1", 1010, [tool("completed", 2000, 2400)]),
      userMessage("msg_u2", 2500),
    ]);
    expect(thinkingSince(steered, 5000)).toBe(5000);
  });

  it("is the time of the last change for a new turn, after a notice ended the one whose tool call never ended", () => {
    const anew = conversation([
      userMessage("msg_u1", 1000),
      reply("msg_a1", 1010, [tool("running", 2000, null)]),
      notice("msg_n1", 2600),
      userMessage("msg_u2", 3000),
    ]);
    expect(thinkingSince(anew, 5000)).toBe(5000);
  });

  it("is the time of the last change once a tool call ended, after text, and after reasoning", () => {
    const lastParts: MessagePart[] = [
      tool("completed", 2000, 2600),
      tool("error", 2000, 2600),
      { type: "text", text: "So far" },
      reasoning(2000, 2600),
    ];
    for (const last of lastParts) {
      const current = conversation([reply("msg_a1", 1010, [last])]);
      expect(thinkingSince(current, 2601)).toBe(2601);
    }
  });

  it("is null when the page has no time of a change", () => {
    expect(thinkingSince(conversation([userMessage("msg_u1", 1000)]), undefined)).toBeNull();
  });
});

describe("showsThinking", () => {
  it("hides the line inside the first second of a phase and shows it from then on", () => {
    const current = conversation([userMessage("msg_u1", 1000)]);
    expect(THINKING_DELAY_MS).toBe(1000);
    expect(showsThinking(current, 5000, 5000 + THINKING_DELAY_MS - 1)).toBe(false);
    expect(showsThinking(current, 5000, 5000 + THINKING_DELAY_MS)).toBe(true);
    const idle = conversation([userMessage("msg_u1", 1000)], "idle");
    expect(showsThinking(idle, 5000, 9000)).toBe(false);
  });
});

describe("changeTimeOf", () => {
  // A read, and a message snapshot, answer with what storage holds. Its own
  // times date the last change when it has one; otherwise the time of the
  // read does.
  it("takes the end of the last tool call", () => {
    const done = conversation([reply("msg_a1", 1010, [tool("completed", 2000, 2600)])]);
    expect(changeTimeOf(done, 9000)).toBe(2600);
    const failed = conversation([reply("msg_a1", 1010, [tool("error", 2000, 2600)])]);
    expect(changeTimeOf(failed, 9000)).toBe(2600);
  });

  it("is now when the step's own time lies ahead of the browser's clock", () => {
    // The server's clock is ahead of the browser's. A time in the future
    // would hold the line back for as long as the two clocks differ.
    const done = conversation([reply("msg_a1", 9500, [tool("completed", 9600, 9900)])]);
    expect(changeTimeOf(done, 9000)).toBe(9000);
  });

  it("skips a reasoning block, whose end the page does not see, so the part before it dates the change", () => {
    const afterTool = conversation([
      reply("msg_a1", 1010, [tool("completed", 2000, 2600), reasoning(2700, 3300)]),
    ]);
    expect(changeTimeOf(afterTool, 9000)).toBe(2600);
    const afterText = conversation([
      reply("msg_a1", 1010, [{ type: "text", text: "Hi" }, reasoning(2700, 3300)]),
    ]);
    expect(changeTimeOf(afterText, 9000)).toBe(9000);
    const alone = conversation([reply("msg_a1", 1010, [reasoning(2700, 3300)])]);
    expect(changeTimeOf(alone, 9000)).toBe(1010);
    const running = conversation([reply("msg_a1", 1010, [reasoning(2700, null)])]);
    expect(changeTimeOf(running, 9000)).toBe(1010);
  });

  it("takes the creation of an empty reply, and of the prompt", () => {
    const empty = conversation([userMessage("msg_u1", 1000), reply("msg_a1", 1010, [])]);
    expect(changeTimeOf(empty, 9000)).toBe(1010);
    expect(changeTimeOf(conversation([userMessage("msg_u1", 1000)]), 9000)).toBe(1000);
  });

  it("takes the time of the read when storage names no time: text, a notice, nothing", () => {
    const text = conversation([reply("msg_a1", 1010, [{ type: "text", text: "Hi" }])]);
    expect(changeTimeOf(text, 9000)).toBe(9000);
    expect(changeTimeOf(conversation([notice("msg_n1", 3000)]), 9000)).toBe(9000);
    expect(changeTimeOf(conversation([]), 9000)).toBe(9000);
  });
});
