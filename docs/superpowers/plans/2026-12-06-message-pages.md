# Message pages implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Desk reads every page of a conversation's stored messages, so a conversation opens whole after a reload.

**Architecture:** The pinned OpenCode server answers a conversation's messages in pages: 50 by default, 200 at most, the next page named by an opaque cursor that cannot be combined with `order`. The client follows the cursor to the end; the two readers (the conversation read and the hub's mid-turn copy) receive one whole list. The mock OpenCode server pages the same way.

**Tech Stack:** TypeScript, Node 24, Fastify backend, Zod, the mock server in `backend/src/mock/`, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-06-conversation-progress-and-files-layout-design.md`

## Global Constraints

- OpenCode is used through its HTTP API only. Desk keeps no copy of a conversation.
- Tests first: each task writes its failing test, watches it fail, then implements.
- `bash scripts/check.sh` passes before every commit. `bash scripts/e2e.sh` passes before the last commit.
- Never log a payload of a conversation. A log line names a step or a count.
- Do not reformat files the task does not change. Files are `kebab-case`.
- Commit messages say what changed, in the style of `git log` (for example `fix(git): run a hash again when Git refuses it`).

Verified on the deployed server on 2026-12-06 (OpenCode 2.4.3), for `GET /api/session/{sessionID}/message`:

- Without `limit`: 50 messages. `limit` above 200: HTTP 400 `{"_tag":"InvalidRequestError","message":"Expected a value less than or equal to 200\n  at [\"limit\"]","kind":"Query"}`.
- `order` is `asc` or `desc` and applies to the first page; the default is `desc`.
- The answer is `{ data: [...], cursor: { previous, next } }`. Both cursors are strings even on the last page.
- `cursor` takes the value of an earlier answer and cannot be combined with `order`: HTTP 400 `{"_tag":"InvalidCursorError","message":"Cursor cannot be combined with order"}`. After an oldest-first page it continues towards the newer messages.
- Stored kinds that Desk drops (`model-switched`, `synthetic`, `system`, `location-switched`, `compaction`) count towards the page size.

## Review Focus

1. A conversation with exactly 200 × k stored messages: the page after the last full page is empty. The read must end and return every message. (Task 2)
2. A cursor is base64 and can contain `=`, `+`, `/`: it must travel through `URLSearchParams`, never through string joining. (Task 2)
3. The second or a later page fails: the read fails as a whole. A part of a history is never shown as the whole. (Task 2)
4. The hub's copy of a long conversation that is running: it must name the newest user message and the newest assistant message, not the oldest. (Task 3)
5. A page opened while a turn runs on a long conversation: after the copy, the new prompt and the running tool row are on the page. (Task 4)

---

### Task 1: The mock server pages messages like the pinned server

**Files:**
- Modify: `backend/src/mock/server.ts` (the `GET /api/session/:id/message` route, near lines 225–300)
- Test: `backend/tests/mock/mock.test.ts`

**Interfaces:**
- Produces: the route's behaviour listed under Global Constraints. `data` is ordered by `time.created`, ties by id. A cursor that points past the last message answers `{ data: [], cursor: { previous, next } }`. `cursor.previous` and `cursor.next` are always strings.
- The `__control` surface keeps working: tests that seed messages read them back whole only when they ask for `limit=200` or follow the cursor.

- [ ] **Step 1: Write the failing tests**

```ts
it("a message list comes in pages of 50 by default and 200 at most", async () => {
  // seed 230 messages in one session
  // GET /api/session/<id>/message?order=asc            → 50 messages, the oldest first
  // GET .../message?order=asc&limit=200                → 200 messages
  // GET .../message?order=asc&limit=201                → 400, body._tag "InvalidRequestError"
});

it("the cursor continues a page in its direction and cannot be combined with order", async () => {
  // first = GET .../message?order=asc&limit=100
  // next  = GET .../message?cursor=<first.cursor.next>&limit=100   → messages 101–200, ascending
  // end   = GET .../message?cursor=<third.cursor.next>&limit=100   → 30 messages, then an empty page
  // GET .../message?cursor=<first.cursor.next>&order=asc           → 400, body._tag "InvalidCursorError"
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run backend/tests/mock/mock.test.ts`
Expected: FAIL — the mock answers every message and no cursor.

- [ ] **Step 3: Implement the paging in the route**

An opaque cursor is the base64 of a JSON object that names the last message's id and the direction. Read the request with `URLSearchParams`. Keep the response shape `{ data, cursor: { previous, next } }`.

- [ ] **Step 4: Run the mock tests and then the backend tests**

Run: `npx vitest run backend/tests/mock/mock.test.ts` then `bash scripts/test.sh`
Expected: PASS. A test that relied on reading every message in one request now asks for `limit=200` or follows the cursor.

- [ ] **Step 5: Commit**: `fix(mock): page a session's messages like the pinned server`

### Task 2: The client follows the pages

**Files:**
- Modify: `backend/src/opencode/client.ts` (`listMessages`, lines 96–104)
- Test: `backend/tests/opencode/client.test.ts`

**Interfaces:**
- Produces: `listMessages(id: string, order: "asc" | "desc" = "asc"): Promise<NativeMessage[]>` — every stored message of the session, in `order`. It replaces the method that returned `MessagesPage`.
- Constant: `MAX_MESSAGE_PAGES = 500`.
- Requests: the first is `?order=<order>&limit=200`. While the last page holds exactly 200 messages and `cursor.next` is a non-empty string, the next is `?cursor=<cursor.next>&limit=200`. A page with fewer than 200 messages, or without a next cursor, ends the read.
- After 500 full pages the method throws `new Error("a conversation holds more messages than Desk reads")`.

- [ ] **Step 1: Write the failing tests**

The test file starts a local HTTP server that pages the way Task 1's mock does.

```ts
it("listMessages reads every page of a conversation, oldest first", async () => {
  // 450 messages on the server
  const messages = await client.listMessages("ses_1", "asc");
  expect(messages).toHaveLength(450);
  expect(messages[0]!.id).toBe("msg_1");
  expect(messages.at(-1)!.id).toBe("msg_450");
  expect(requests.map((r) => r.search)).toEqual([
    "?order=asc&limit=200", "?cursor=…&limit=200", "?cursor=…&limit=200",
  ]);
});

it("listMessages ends on a page that is not full and on a missing cursor", async () => {
  // 200 messages: one full page whose next page is empty → 200 messages, two requests
  // 200 messages with cursor.next null on the first page → 200 messages, one request
});

it("listMessages fails when a conversation is longer than the page cap", async () => {
  // every page full and never empty → rejects with /more messages than Desk reads/
});

it("listMessages fails as a whole when a later page fails", async () => {
  // page one 200 messages, page two HTTP 500 → rejects; the caller receives no list
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `npx vitest run backend/tests/opencode/client.test.ts`
Expected: FAIL — `listMessages` returns a page object, one request.

- [ ] **Step 3: Implement `listMessages`**

- [ ] **Step 4: Run the backend tests**

Run: `bash scripts/test.sh` — the type change breaks the two callers; Task 3 fixes them. Make this commit pass by updating the callers to `.data`-free use in the same commit only if Task 3 is done in the same working session; otherwise keep the method's old name returning the whole list and update the callers minimally.
Expected: PASS.

- [ ] **Step 5: Commit**: `fix(opencode): follow a session's message pages to the end`

### Task 3: The conversation read and the hub's copy use the whole list

**Files:**
- Modify: `backend/src/conversations/service.ts` (`get`, lines 208–264)
- Modify: `backend/src/events/hub.ts` (`runSync`, lines 677–707)
- Test: `backend/tests/conversations/service.test.ts` (or `routes.test.ts`, whichever drives `get`), `backend/tests/events/hub.test.ts`

**Interfaces:**
- Consumes: `client.listMessages(id, order)` from Task 2.
- `get` returns every shaped message; `lastUser` and `lastAssistant` come from the whole list. For the hub's copy read with `"desc"` and take the first user message and the first assistant message of that list.

- [ ] **Step 1: Write the failing tests**

```ts
it("a conversation longer than one page returns every message", async () => {
  // 120 stored messages, alternating user and assistant, on the fake OpenCode server, paged at 50
  const conversation = await service.get(user, "project", "ses_1");
  expect(conversation.messages).toHaveLength(120);
  expect(conversation.messages.at(-1)!.id).toBe("msg_120");
  expect(conversation.startedAt).toBe(/* time of the last user message while running */);
});

it("a sync copy carries the last user and assistant messages of a long conversation", async () => {
  // 120 stored messages, the session running
  // after requestSync: the stream holds a user message with id msg_119 and an assistant message with id msg_120
});
```

- [ ] **Step 2: Run and watch them fail** — the fake server in these tests must page like the mock (50 by default); if it returns everything in one answer, give it the same paging helper first, in the test utilities, never in production code.
- [ ] **Step 3: Implement both reads.**
- [ ] **Step 4: Run `bash scripts/check.sh`** — Expected: PASS.
- [ ] **Step 5: Commit**: `fix(conversations): read and copy a conversation to its last message`

### Task 4: The browser shows a long conversation whole

**Files:**
- Create: `frontend/tests/e2e-textual/long-conversation.spec.ts`
- Modify if needed: `frontend/tests/e2e-textual/fixtures.ts` (a helper that seeds many messages through `control(mockUrl, "seed", …)`)
- Modify: `docs/implementation/api.md` (the conversation record: how it is read), `docs/implementation/architecture.md` §7.1 (the five facts under Global Constraints, as verified facts of the pinned release)

- [ ] **Step 1: Write the failing tests**

```ts
test("a conversation with more messages than one page opens whole and stays whole after a reload", async ({ page }) => {
  // seed 120 stored messages: 60 user, 60 assistant, each text unique
  // open the conversation: the first message and the last message are both on the page
  // reload: both are still on the page
});

test("a page opened mid-turn on a long conversation gets the new prompt and the running tool row", async ({ page }) => {
  // seed 120 messages; start a turn with a tool that runs 6 s; reload after 1 s
  // after the reload: the new prompt is on the page and the tool row shows Running; then Completed
});
```

- [ ] **Step 2: Run and watch them fail on the code before Task 3** (if Task 3 is already in the tree, verify the test's power by reverting the `service.ts` change locally for one run, then restoring it): `bash scripts/e2e.sh long-conversation`.
- [ ] **Step 3: No new code is expected.** If a test fails for a reason in the browser code, report it; do not change the browser code in this plan.
- [ ] **Step 4: Update the two documents.** In `architecture.md` §7.1 add one paragraph with the five facts. In `api.md` state that the conversation record holds every stored message and that a conversation above 500 full pages fails with 500 `internal`.
- [ ] **Step 5: Run `bash scripts/e2e.sh`** — Expected: PASS. Then commit: `test(e2e): a long conversation opens whole, and the facts it rests on`
