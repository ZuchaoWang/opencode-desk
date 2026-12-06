# Conversation progress implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A turn that runs shows what the agent is doing and for how long, the model's reasoning is shown in the transcript, and the Status panel shows when a conversation started and was last active.

**Architecture:** The backend passes each stored reasoning part with the message and the conversation's creation and update times with the record; no new event. The browser derives the thinking line from what it already holds and draws reasoning blocks in the order they ran.

**Tech Stack:** TypeScript, Zod contract in `shared/`, Fastify backend, the mock OpenCode server in `backend/src/mock/`, React, Redux Toolkit, CSS modules, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-06-conversation-progress-and-files-layout-design.md`

## Global Constraints

- OpenCode is used through its HTTP API only. Tool arguments and tool output never enter the contract. Reasoning text is the one content the contract now carries besides reply text; the owner decided this on 2026-12-06.
- Reasoning text is model output: it is rendered as plain text in a text node, never as Markdown or HTML.
- Every interface label exists in `frontend/src/i18n/en.ts` and `frontend/src/i18n/zh.ts` under the same key.
- Tests first: each task writes its failing test, watches it fail, then implements.
- `bash scripts/check.sh` passes before every commit; `bash scripts/e2e.sh` passes before the last commit.
- Do not reformat files the task does not change. Files are `kebab-case`, components `PascalCase`.
- The UI specification (`docs/project/ui_design.md`), the other documents, and the mockup (`frontend/design/`) change together with the interface.

## Review Focus

1. A reply whose text has arrived and the turn then stays running a few seconds longer: the line may appear after one second of silence and must disappear at the turn's end. (Task 4)
2. Reasoning in Chinese: a word is what the platform's segmenter calls one, the cut falls on a segment boundary, and it never splits a surrogate pair. (Task 2)
3. A block of exactly 100 words: no ellipsis and no link. (Task 3)
4. A page opened while a reasoning part runs: the line's time counts from the change before that part, because the part is not shown. (Task 2, Task 4)
5. A turn whose last part is a running tool call: no thinking line, the tool row shows the time. (Task 2)

---

### Task 1: The contract, the backend, and the mock carry reasoning and activity times

Done on `dev` directly: one commit that touches `shared/`, `backend/`, and the one browser file whose types it changes.

**Files:**
- Modify: `shared/src/contract.ts` (`messagePartSchema` near line 201, `conversationSchema` near line 275)
- Modify: `backend/src/opencode/shapes.ts` (`assistantReasoningPart`, line 64)
- Modify: `backend/src/conversations/shaping.ts` (`shapeParts`, lines 66–90)
- Modify: `backend/src/conversations/service.ts` (`get`, the returned record)
- Modify: `backend/src/mock/script.ts` (`ScriptStep` and the runner), `backend/src/mock/server.ts` where a step's events are sent
- Modify: `frontend/src/components/message-item.tsx` (type narrowing only)
- Test: `backend/tests/conversations/shaping.test.ts`, `backend/tests/conversations/service.test.ts`, `backend/tests/mock/mock.test.ts`, `shared/tests/` (if the contract has tests)

**Interfaces:**
- Produces in `@desk/contract`:
  ```ts
  export const reasoningPartSchema = z.object({
    type: z.literal("reasoning"),
    text: z.string(),
    startedAt: z.number().int().nonnegative(),
    completedAt: z.number().int().nonnegative().nullable(),
  });
  ```
  `messagePartSchema` is the union of text, tool, and reasoning parts. `conversationSchema` gains `createdAt: z.number().int().nonnegative()` and `updatedAt: z.number().int().nonnegative()`.
- Produces in the mock: the script step `{ type: "reasoning"; text: string; chunkSize?: number; delayMs?: number }`, streamed in chunks like a text step. It adds `{ type: "reasoning", text, time: { created, completed? } }` to the running assistant message, sends `session.reasoning.started` and `session.reasoning.ended` with `{ sessionID, assistantMessageID }`, and makes the message visible to Desk at the next boundary like the pinned server (the next tool, text, or step end, or the turn's end).

- [ ] **Step 1: Write the failing tests**
  - shaping: "keeps a reasoning part with its text and times" (replaces "drops reasoning parts"; the unknown message kinds stay dropped) — a native assistant message with `[reasoning(text "Plan.", time created 10, completed 25)]` shapes to `{ type: "reasoning", text: "Plan.", startedAt: 10, completedAt: 25 }`; a part still running shapes to `completedAt: null` and `startedAt` = the message's `time.created` when the part has no `time.created`.
  - service: "a conversation record carries when it was created and last updated" — `createdAt` is the session's `time.created`, `updatedAt` its `time.updated`.
  - mock: "a reasoning step stores a reasoning part and ends it after its duration".
- [ ] **Step 2: Run and watch them fail** — `npx vitest run backend/tests/conversations backend/tests/mock`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `bash scripts/check.sh`** — fixtures that build a `Conversation` without the two new fields fail the type check; add the fields there.
- [ ] **Step 5: Commit**: `feat(conversations): carry reasoning parts and activity times`

### Task 2: Browser state and pure helpers

**Files:**
- Create: `frontend/src/store/thinking.ts`, `frontend/src/utils/words.ts`, `frontend/src/utils/date-time.ts`
- Modify: `frontend/src/store/conversation-slice.ts` (a `lastChangeAt` record)
- Test: `frontend/tests/unit/thinking.test.ts` (new), `frontend/tests/unit/words.test.ts` (new), `frontend/tests/unit/date-time.test.ts` (new), `frontend/tests/unit/conversation-last-change.test.ts` (new)

**Interfaces:**
- `formatDuration` of `frontend/src/utils/duration.ts` serves the line: `"23.0s"` under a minute, `"1m 04s"` above. No new duration function.
- `REASONING_PREVIEW_WORDS = 100`; `previewWords(text: string, limit: number): { text: string; cut: boolean }` in `frontend/src/utils/words.ts`. A word is what the platform's word segmenter (`Intl.Segmenter`) calls one, so Chinese counts words and not characters.
- `formatDateTime(milliseconds: number, language: Language): string` in `frontend/src/utils/date-time.ts` — `6 Dec 2026, 23:11` in English, `2026年12月6日 23:11` in Chinese, in the browser's time zone.
- `THINKING_DELAY_MS = 1_000`; `thinkingSince(conversation, lastChangeAt)`, `showsThinking(conversation, lastChangeAt, now)` and `changeTimeOf(conversation, now)` in `frontend/src/store/thinking.ts`.
- `ConversationState.lastChangeAt: Record<string, number>` — when the page last applied a change to a conversation: a message snapshot, a text piece it applied, or a read. A read sets it from the answer where storage dates the change (the creation of a message, the end of a tool call) and from the time of the read where it does not (text, a notice, nothing). A reasoning part is not shown and dates nothing. A delta that the page drops does not move it. The conversation's removal and the reset remove it.

`thinkingSince` in order:
- The turn is not running, or the page has no time of a change: `null`.
- The last part of the last reply is a running tool call: `null`. Its row shows the time.
- Otherwise: `lastChangeAt`.

The line shows when `now − since ≥ THINKING_DELAY_MS`.

- [ ] **Step 1: Write the failing tests** — one test per rule above, plus: `formatTicking(23_040) === "23.0s"`, `formatTicking(64_000) === "1m 04s"`; `previewWords` with 130 English words gives 100 words and `cut: true`, with 100 words `cut: false`, with 130 Chinese characters gives 100 characters, with an emoji at position 100 does not split it; the reducer sets and clears `textArrivedAt`.
- [ ] **Step 2: Run and watch them fail** — `npx vitest run frontend/tests/unit`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `bash scripts/test.sh`** — PASS. Commit: `feat(conversation): derive the thinking phase from the record`

### Task 3: Reasoning blocks

**Files:**
- Create: `frontend/src/components/reasoning-block.tsx`
- Modify: `frontend/src/components/message-item.tsx`, `frontend/src/styles/conversation.module.css`, `frontend/src/i18n/en.ts`, `frontend/src/i18n/zh.ts`
- Test: `frontend/tests/e2e-textual/progress.spec.ts` (new)

**Interfaces:** `ReasoningBlock({ part }: { part: ReasoningPart })`. Keys: `Thinking` ("Thinking" / "思考"), `Show all` ("Show all" / "全部显示"), `Show less` ("Show less" / "收起").

- [ ] **Step 1: Write the failing tests**
  ```ts
  test("a finished block of reasoning shows its first 100 words and expands", …);
  // script: reasoning of 130 unique words (200 ms), tool read (200 ms), text "Done."
  // after the turn: [data-reasoning] holds exactly the first 100 words and "…";
  // click "Show all": 130 words and "Show less"; click it: 100 words again
  test("a block of reasoning with at most 100 words has no link", …);
  ```
- [ ] **Step 2: Run and watch them fail** — `bash scripts/e2e.sh progress.spec`.
- [ ] **Step 3: Implement.** The block is muted text, 13 px, under a one-line heading `Thinking · 33.5s` (`formatDuration(completedAt - startedAt)`), placed among the parts in their order. A part that has not ended, or whose text is blank, draws nothing.
- [ ] **Step 4: Run** — PASS. Commit: `feat(conversation): show the model's reasoning in the transcript`

### Task 4: The thinking line and the activity times

**Files:**
- Modify: `frontend/src/components/transcript.tsx`, `frontend/src/components/status-panel.tsx`, `frontend/src/styles/conversation.module.css`, `frontend/src/i18n/en.ts`, `frontend/src/i18n/zh.ts`
- Test: `frontend/tests/e2e-textual/progress.spec.ts`

**Interfaces:**
- The transcript's last element, while it is shown: `<div data-thinking>` with the text `Thinking… 23.0s` (key `thinkingLine`: "Thinking… {duration}" / "思考中… {duration}"). It shows when `thinkingSince` is not `null` and `now − since ≥ THINKING_DELAY_MS`.
- Status panel, a last box `Activity` ("Activity" / "活动") with two rows: `First activity` ("First activity" / "首次活动") and `Last activity` ("Last activity" / "最近活动"), each `formatDateTime(…)`.

- [ ] **Step 1: Write the failing tests**
  ```ts
  test("a turn that has shown nothing yet says Thinking with a running time", …);
  // script: wait 2500 ms, text "Done."; within the wait [data-thinking] matches /Thinking… \d+\.\ds/;
  // the time it shows grows; the line is gone once the text arrived and the turn ended
  test("the thinking line returns after a tool call ends", …);
  // script: tool read (300 ms), wait 2000 ms, text; after the row turns Completed the line shows
  test("the Status panel shows the first and the last activity", …);
  // a seeded conversation: the two rows equal Intl-formatted values of the seeded times
  ```
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Add captures** `conversation-thinking` (a turn inside a 2.5 s wait) and `conversation-reasoning` (the finished turn of Task 3) to `frontend/tests/e2e-visual/capture.ts`; run `bash scripts/e2e-visual.sh` and look at the PNGs.
- [ ] **Step 5: Run `bash scripts/e2e.sh`** — PASS. Commit: `feat(conversation): show a thinking line and the activity times`

### Task 5: Documentation and mockup

**Files:**
- Modify: `docs/project/ui_design.md` (§4.6, §6.1, §6.2, §7.2), `docs/project/concepts.md`, `docs/project/usage_scenarios.md`, `docs/implementation/api.md`, `docs/implementation/architecture.md` (§7.1 reasoning fact), `AGENTS.md` (the "Stay minimal" principle), `docs/project/status.md` (decision and history)
- Modify: `frontend/design/index.html`, `frontend/design/styles.css`, `frontend/design/app.js`
- Read: `/tmp/opencode/ui-work/notes-files-layout.md` (the Files view notes of the other plan)

- [ ] **Step 1: Documents.** Replace every sentence that says reasoning is hidden or never shown with the new behaviour: a block shows its first 100 words, then `…`, with a link to the whole text. Describe the thinking line with its delay and its start times, the two activity rows, and the contract additions.
- [ ] **Step 2: Mockup.** The thread sample shows a thinking line in place of `Working`, a finished reasoning block before a tool row, the Status panel shows the two activity rows, and the Files view follows the notes file. Keep both languages.
- [ ] **Step 3: Open `frontend/design/index.html` in a headless browser** at 1280×800 and 390×844, look at the Files, Status, and conversation screens, and fix what is off.
- [ ] **Step 4: Commit**: `docs: the progress line, reasoning blocks, and the Files layout in the specification and the mockup`
