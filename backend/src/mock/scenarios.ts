// Ready-made ScriptStep sequences for backend integration and browser tests.
// A script without an "end" step ends with "succeeded".
import type { ScriptStep } from "./script.js";

export const SIMPLE_REPLY: ScriptStep[] = [
  { type: "text", text: "Mock reply from the scripted turn." },
];

export const TOOL_THEN_REPLY: ScriptStep[] = [
  { type: "tool", name: "read", durationMs: 20 },
  { type: "tool", name: "bash", durationMs: 20, status: "error" },
  { type: "text", text: "Tools finished." },
];

export const ASK_QUESTION: ScriptStep[] = [
  {
    type: "form",
    title: "Pick one",
    fields: [
      {
        key: "mode",
        type: "string",
        title: "Mode",
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
      },
      { key: "count", type: "integer", title: "Count", default: 2, minimum: 0, maximum: 10 },
      { key: "confirm", type: "boolean", title: "Confirm", default: true },
      {
        key: "tags",
        type: "multiselect",
        title: "Tags",
        options: [
          { value: "x", label: "X" },
          { value: "y", label: "Y" },
        ],
        default: ["x"],
      },
    ],
  },
  { type: "text", text: "Question answered." },
];

export const SUBAGENT_RUN: ScriptStep[] = [
  {
    type: "child",
    title: "Research note",
    script: [{ type: "text", text: "Child report." }],
  },
  { type: "text", text: "Parent summary." },
];

export const FAILED_TURN: ScriptStep[] = [
  { type: "text", text: "Trying the work." },
  { type: "end", outcome: "failed", error: "provider free limit reached" },
];

export const SCENARIOS: Record<string, ScriptStep[]> = {
  SIMPLE_REPLY,
  TOOL_THEN_REPLY,
  ASK_QUESTION,
  SUBAGENT_RUN,
  FAILED_TURN,
};

export function defaultScript(): ScriptStep[] {
  return [...SIMPLE_REPLY];
}
