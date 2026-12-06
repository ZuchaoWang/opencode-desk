// The scripted turn runner. A prompt on an idle session starts an async
// runner that executes the session's ScriptStep sequence against a running
// assistant message, emitting the matching native events along the way.
// Text and reasoning steps stream deltas, tool steps settle after their
// duration, form steps pause until a reply arrives, child steps run a nested
// session, and an "end" step (or the end of the script) writes the idle
// record the way a native turn ends. Queued inbox items are delivered in
// order afterwards.
import type { InboxUser, NativeFormField, NativeMessage } from "../opencode/shapes.js";
import { defaultScript } from "./scenarios.js";
import {
  type MockSession,
  type MockState,
  type SessionOutcome,
  type TokenUsage,
  zeroTokens,
} from "./state.js";

export const MOCK_AGENT = "build";
export const MOCK_MODEL = { id: "mock/model-0", providerID: "mock" };

export type PromptBehavior = (sessionId: string) => Promise<void> | void;

export type ScriptStep =
  | { type: "text"; text: string; chunkSize?: number; delayMs?: number }
  | { type: "reasoning"; text: string; chunkSize?: number; delayMs?: number }
  | { type: "tool"; name: string; durationMs?: number; status?: "completed" | "error" }
  | { type: "form"; title: string; fields: NativeFormField[] }
  | { type: "child"; title: string; script: ScriptStep[] }
  | { type: "wait"; ms: number }
  | { type: "end"; outcome: SessionOutcome; error?: string };

type TextPart = { type: "text"; text: string };
type ReasoningPart = {
  type: "reasoning";
  text: string;
  time: { created: number; completed?: number };
};
type ToolState =
  | { status: "running"; input: Record<string, never>; metadata: Record<string, never> }
  | {
      status: "completed";
      input: Record<string, never>;
      content: TextPart[];
      metadata: Record<string, never>;
    }
  | {
      status: "error";
      input: Record<string, never>;
      error: { type: string; message: string };
      content: TextPart[];
    };
type ToolPart = {
  type: "tool";
  id: string;
  name: string;
  executed: boolean;
  state: ToolState;
  time: { created: number; completed?: number };
};

export type AssistantMessage = {
  id: string;
  type: "assistant";
  time: { created: number; completed?: number };
  agent: string;
  model: { id: string; providerID: string };
  content: (TextPart | ReasoningPart | ToolPart)[];
  finish?: "stop" | "error" | "tool-calls";
  cost: number;
  tokens: TokenUsage;
};

// One active turn. Runs form a tree through `children`; cancelling a run
// cancels its descendants.
export type TurnRun = {
  session: MockSession;
  assistant: AssistantMessage;
  cancelled: boolean;
  children: Set<TurnRun>;
  sleepers: Set<() => void>;
  formWait: { resolve: (verdict: "reply" | "cancelled") => void } | null;
};

function createAssistantMessage(state: MockState): AssistantMessage {
  return {
    id: state.nextMessageId(),
    type: "assistant",
    time: { created: Date.now() },
    agent: MOCK_AGENT,
    model: { ...MOCK_MODEL },
    content: [],
    cost: 0,
    tokens: zeroTokens(),
  };
}

export function cancelTree(run: TurnRun): void {
  run.cancelled = true;
  for (const wake of run.sleepers) wake();
  run.sleepers.clear();
  run.formWait?.resolve("cancelled");
  run.formWait = null;
  // Only clear the active flag while this run is still the session's turn:
  // finishTurn may already have delivered the next queued item, and that new
  // turn must keep running.
  if (run.session.run === run) run.session.run = null;
  for (const child of run.children) cancelTree(child);
  run.children.clear();
}

// Resolves with false when the run was cancelled instead of the timer firing.
function sleep(run: TurnRun, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (run.cancelled) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      run.sleepers.delete(wake);
      resolve(true);
    }, ms);
    const wake = (): void => {
      clearTimeout(timer);
      run.sleepers.delete(wake);
      resolve(false);
    };
    run.sleepers.add(wake);
  });
}

// Marks the session active, emits the execution/step start events, and
// appends the (still running) assistant message.
function beginTurn(state: MockState, session: MockSession): TurnRun {
  const assistant = createAssistantMessage(state);
  const run: TurnRun = {
    session,
    assistant,
    cancelled: false,
    children: new Set(),
    sleepers: new Set(),
    formWait: null,
  };
  session.run = run;
  session.time.updated = Date.now();
  state.emitFor(session, "session.execution.started", { sessionID: session.id }, true);
  session.messages.push(assistant);
  state.emitFor(
    session,
    "session.step.started",
    {
      sessionID: session.id,
      assistantMessageID: assistant.id,
      agent: MOCK_AGENT,
      model: { ...MOCK_MODEL },
      snapshot: "",
      started: Date.now(),
    },
    true,
  );
  return run;
}

export function startTurn(
  state: MockState,
  session: MockSession,
  mode: { kind: "script"; steps: ScriptStep[] } | { kind: "behavior"; behavior: PromptBehavior },
): { run: TurnRun; done: Promise<void> } {
  const run = beginTurn(state, session);
  const done = (async () => {
    if (mode.kind === "behavior") {
      try {
        await mode.behavior(session.id);
      } catch (error) {
        if (!run.cancelled && session.run === run) {
          finishTurn(state, session, run, run.assistant, "failed", errorText(error));
        }
        return;
      }
    } else {
      await runSteps(state, session, run, mode.steps);
    }
    if (!run.cancelled && session.run === run) {
      finishTurn(state, session, run, run.assistant, "succeeded");
    }
  })();
  return { run, done };
}

// Steer delivery (the default): before the agent's next model call, the
// steered prompt joins the work even mid-turn. At a step boundary the
// current assistant message is closed, the user message joins the
// transcript, and the remaining steps continue in a new assistant message;
// the turn's single idle record covers everything. Queue items wait for the
// turn to end (see deliverNext).
function deliverSteerItems(state: MockState, session: MockSession, run: TurnRun): number {
  let delivered = 0;
  for (;;) {
    const next = session.inbox[0];
    if (next === undefined || next.type !== "user") return delivered;
    const item = next as InboxUser;
    if (item.delivery === "queue") return delivered;
    session.inbox.shift();
    state.emitFor(
      session,
      "session.inbox.delivered",
      { sessionID: session.id, inboxID: item.id },
      true,
    );
    const finished = run.assistant;
    finished.time.completed = Date.now();
    finished.finish = "tool-calls";
    // Stored with the delivery time: the transcript joins a message when it
    // is delivered, so the stored times keep the transcript's order (the
    // message list endpoint answers ordered by `time.created`).
    session.messages.push({
      id: item.id,
      type: "user",
      time: { created: Date.now() },
      text: item.payload.text,
    });
    session.time.updated = Date.now();
    const assistant = createAssistantMessage(state);
    run.assistant = assistant;
    session.messages.push(assistant);
    state.emitFor(
      session,
      "session.step.started",
      {
        sessionID: session.id,
        assistantMessageID: assistant.id,
        agent: MOCK_AGENT,
        model: { ...MOCK_MODEL },
        snapshot: "",
        started: Date.now(),
      },
      true,
    );
    delivered += 1;
  }
}

async function runSteps(
  state: MockState,
  session: MockSession,
  run: TurnRun,
  steps: ScriptStep[],
): Promise<void> {
  // The position of the message's next text part, counted from 0 — the way
  // the recorded 2.4.3 server counts `ordinal`. A steered delivery starts a
  // new assistant message, so the count restarts with it.
  let ordinal = 0;
  // Reasoning parts are counted the same way, from 0, by analogy with text:
  // the recorded schema gives the reasoning events an `ordinal` but not its
  // rule.
  let reasoningOrdinal = 0;
  for (const step of steps) {
    if (run.cancelled) return;
    switch (step.type) {
      case "text": {
        state.emitFor(
          session,
          "session.text.started",
          { sessionID: session.id, assistantMessageID: run.assistant.id, ordinal },
          true,
        );
        // Like the recorded server: the part exists in storage from its start
        // with empty text, and its text is written when the part ends — and
        // when the turn is stopped in the middle of the part, with the
        // partial text, so the interrupted reply stays honest. What the
        // stream carries while the part runs lives in the events, not here.
        const part: TextPart = { type: "text", text: "" };
        run.assistant.content.push(part);
        const chunkSize = Math.max(1, step.chunkSize ?? 12);
        let buffered = "";
        for (let offset = 0; offset < step.text.length; offset += chunkSize) {
          const awake = await sleep(run, step.delayMs ?? 20);
          if (!awake) {
            part.text = buffered;
            return;
          }
          const delta = step.text.slice(offset, offset + chunkSize);
          buffered += delta;
          state.emitFor(
            session,
            "session.text.delta",
            { sessionID: session.id, assistantMessageID: run.assistant.id, ordinal, delta },
            false,
          );
        }
        part.text = buffered;
        state.emitFor(
          session,
          "session.text.ended",
          {
            sessionID: session.id,
            assistantMessageID: run.assistant.id,
            ordinal,
            text: buffered,
          },
          true,
        );
        ordinal += 1;
        break;
      }
      case "reasoning": {
        const reasoningID = { sessionID: session.id, assistantMessageID: run.assistant.id };
        state.emitFor(
          session,
          "session.reasoning.started",
          { ...reasoningID, ordinal: reasoningOrdinal },
          true,
        );
        // Stored like a text part: the part exists from its start with empty
        // text, and its text is written when the part ends. A turn stopped
        // in the middle keeps the text so far and no completion time.
        const part: ReasoningPart = { type: "reasoning", text: "", time: { created: Date.now() } };
        run.assistant.content.push(part);
        const chunkSize = Math.max(1, step.chunkSize ?? 12);
        let buffered = "";
        for (let offset = 0; offset < step.text.length; offset += chunkSize) {
          const awake = await sleep(run, step.delayMs ?? 20);
          if (!awake) {
            part.text = buffered;
            return;
          }
          const delta = step.text.slice(offset, offset + chunkSize);
          buffered += delta;
          state.emitFor(
            session,
            "session.reasoning.delta",
            { ...reasoningID, ordinal: reasoningOrdinal, delta },
            false,
          );
        }
        part.text = buffered;
        part.time.completed = Date.now();
        state.emitFor(
          session,
          "session.reasoning.ended",
          { ...reasoningID, ordinal: reasoningOrdinal, text: buffered },
          true,
        );
        reasoningOrdinal += 1;
        break;
      }
      case "tool": {
        const callId = state.nextToolCallId();
        const part: ToolPart = {
          type: "tool",
          id: callId,
          name: step.name,
          executed: true,
          state: { status: "running", input: {}, metadata: {} },
          time: { created: Date.now() },
        };
        run.assistant.content.push(part);
        state.emitFor(
          session,
          "session.tool.called",
          {
            sessionID: session.id,
            assistantMessageID: run.assistant.id,
            id: callId,
            input: {},
            executed: true,
          },
          true,
        );
        const awake = await sleep(run, step.durationMs ?? 20);
        if (!awake) return;
        if ((step.status ?? "completed") === "completed") {
          const content: TextPart[] = [{ type: "text", text: `${step.name} completed` }];
          part.state = { status: "completed", input: {}, content, metadata: {} };
          part.time.completed = Date.now();
          state.emitFor(
            session,
            "session.tool.success",
            {
              sessionID: session.id,
              assistantMessageID: run.assistant.id,
              id: callId,
              content,
              executed: true,
            },
            true,
          );
        } else {
          const error = { type: "mock_error", message: `${step.name} failed` };
          const content: TextPart[] = [{ type: "text", text: `${step.name} failed` }];
          part.state = { status: "error", input: {}, error, content };
          state.emitFor(
            session,
            "session.tool.failed",
            {
              sessionID: session.id,
              assistantMessageID: run.assistant.id,
              id: callId,
              error,
              content,
              executed: true,
            },
            true,
          );
        }
        break;
      }
      case "form": {
        const form = {
          id: state.nextFormId(),
          sessionID: session.id,
          title: step.title,
          fields: structuredClone(step.fields),
        };
        session.addForm(form);
        state.emit({ type: "form.created", data: { form }, directory: session.directory });
        const verdict = await new Promise<"reply" | "cancelled">((resolve) => {
          run.formWait = { resolve };
        });
        run.formWait = null;
        if (verdict !== "reply") return;
        break;
      }
      case "child": {
        const child = state.createSession({
          directory: session.directory,
          parentID: session.id,
          title: step.title,
        });
        session.children.push(child.id);
        const childTurn = startTurn(state, child, { kind: "script", steps: step.script });
        run.children.add(childTurn.run);
        await childTurn.done;
        if (run.cancelled) return;
        break;
      }
      case "wait": {
        const awake = await sleep(run, step.ms);
        if (!awake) return;
        break;
      }
      case "end": {
        finishTurn(state, session, run, run.assistant, step.outcome, step.error);
        return;
      }
    }
    if (run.cancelled) return;
    // Step boundary: steered prompts join before the next model call. The
    // ordinals restart with the new assistant message.
    if (deliverSteerItems(state, session, run) > 0) {
      ordinal = 0;
      reasoningOrdinal = 0;
    }
  }
}

// Writes time.completed and finish on the assistant message, appends the idle
// record with the outcome, emits session.idle then session.execution.<outcome>,
// and delivers the next queued inbox item, if any. Guarded so it runs once.
export function finishTurn(
  state: MockState,
  session: MockSession,
  run: TurnRun,
  assistant: AssistantMessage,
  outcome: SessionOutcome,
  errorTextValue?: string,
): void {
  if (session.run !== run) return;
  session.run = null;
  const idleError =
    outcome === "failed"
      ? { type: "mock_error", message: errorTextValue ?? "turn failed" }
      : undefined;
  state.emitFor(
    session,
    "session.step.ended",
    {
      sessionID: session.id,
      assistantMessageID: assistant.id,
      finish: outcome === "failed" ? "error" : "stop",
      cost: 0,
      tokens: zeroTokens(),
    },
    true,
  );
  assistant.time.completed = Date.now();
  assistant.finish = outcome === "failed" ? "error" : "stop";
  const idle: NativeMessage = {
    id: state.nextMessageId(),
    type: "idle",
    time: { created: Date.now() },
    outcome,
    ...(idleError !== undefined ? { error: idleError } : {}),
  };
  session.messages.push(idle);
  session.outcome = outcome;
  session.time.updated = Date.now();
  state.emitFor(session, "session.idle", { sessionID: session.id }, false);
  if (outcome === "succeeded") {
    state.emitFor(session, "session.execution.succeeded", { sessionID: session.id }, true);
  } else if (outcome === "failed") {
    state.emitFor(
      session,
      "session.execution.failed",
      { sessionID: session.id, error: idleError },
      true,
    );
  } else {
    state.emitFor(
      session,
      "session.execution.interrupted",
      { sessionID: session.id, reason: "user" },
      true,
    );
  }
  deliverNext(state, session);
}

// Interrupt ends the turn the same way a natural end does: the idle record
// first, then the execution event. (The original brief listed the reverse
// order; the fix review asked for one consistent order for the pair.)
function appendInterrupted(state: MockState, session: MockSession): void {
  const idle: NativeMessage = {
    id: state.nextMessageId(),
    type: "idle",
    time: { created: Date.now() },
    outcome: "interrupted",
  };
  session.messages.push(idle);
  session.outcome = "interrupted";
  session.time.updated = Date.now();
  state.emitFor(session, "session.idle", { sessionID: session.id }, false);
  state.emitFor(
    session,
    "session.execution.interrupted",
    { sessionID: session.id, reason: "user" },
    true,
  );
}

export function interruptTurn(state: MockState, session: MockSession): boolean {
  const run = session.run;
  if (run === null) return false;
  // Only child turns that are still running get an interrupted record; ones
  // that already finished keep their own outcome.
  const activeChildren = [...run.children].filter((child) => child.session.run === child);
  cancelTree(run);
  for (const child of activeChildren) {
    child.assistant.time.completed = Date.now();
    appendInterrupted(state, child.session);
  }
  run.assistant.time.completed = Date.now();
  appendInterrupted(state, session);
  return true;
}

// Delivers the oldest queued inbox item: removes it from the inbox, appends
// the user message, and starts the next turn (scripted or behavior).
export function deliverNext(state: MockState, session: MockSession): void {
  if (session.run !== null) return;
  const next = session.inbox[0];
  if (next === undefined || next.type !== "user") return;
  const item = next as InboxUser;
  session.inbox.shift();
  state.emitFor(
    session,
    "session.inbox.delivered",
    { sessionID: session.id, inboxID: item.id },
    true,
  );
  // Stored with the delivery time, like the steered delivery above, so the
  // stored times keep the transcript's order.
  session.messages.push({
    id: item.id,
    type: "user",
    time: { created: Date.now() },
    text: item.payload.text,
  });
  session.time.updated = Date.now();
  const behavior = state.behaviors.get(session.id);
  if (behavior !== undefined) {
    startTurn(state, session, { kind: "behavior", behavior });
  } else {
    const steps = session.pendingScript ?? defaultScript();
    session.pendingScript = undefined;
    startTurn(state, session, { kind: "script", steps });
  }
}

// Enqueues a prompt item. A repeated id in the same session returns the
// original item; cross-session conflicts are checked by the HTTP layer.
export function enqueuePrompt(
  state: MockState,
  session: MockSession,
  input: { id?: string; text: string; delivery?: "steer" | "queue" },
): InboxUser {
  if (input.id !== undefined) {
    const existing = session.promptIndex.get(input.id);
    if (existing !== undefined) return existing;
  }
  const item: InboxUser = {
    id: input.id ?? state.nextMessageId(),
    sessionID: session.id,
    type: "user",
    time: { created: Date.now() },
    payload: { text: input.text },
    // The recorded Session.Inbox.Item requires a delivery; steer is the
    // native default when the prompt omits it.
    delivery: input.delivery ?? "steer",
  };
  session.promptIndex.set(item.id, item);
  state.promptOwners.set(item.id, session.id);
  session.inbox.push(item);
  // The event carries the slim item the native server emits (recorded
  // Session.Inbox.Item: type, payload, delivery); the full item with id,
  // sessionID and time is what the inbox and the prompt response return.
  state.emitFor(
    session,
    "session.inbox.enqueued",
    {
      sessionID: session.id,
      inboxID: item.id,
      // The event carries the slim recorded Session.Inbox.Item; the full
      // record (id, sessionID, time) is what the prompt endpoint returns.
      item: { type: item.type, payload: item.payload, delivery: item.delivery },
    },
    true,
  );
  deliverNext(state, session);
  return item;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
