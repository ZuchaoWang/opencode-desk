import type { Page } from "@playwright/test";
import { deskEnv } from "./fixtures";
import { control, expect, login, openConversation, sendDraft, test } from "./helpers";

// Fix 11, round 1 — the first brief's §3 asks the page to show a question
// form when it is asked and a subagent's state, on the page that sent the
// message and on a page opened in the middle of the turn. Each test runs in
// its own seeded conversation, so a turn left waiting at a form (the form
// step waits until a reply arrives) can never absorb another test's prompt.

// One question the mock's form step asks and waits on. Small on purpose:
// these tests show the form appearing, not the widget catalogue that
// question-form.spec.ts already covers.
const FORM_FIELDS = [
  {
    key: "mode",
    type: "string",
    title: "Mode",
    options: [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ],
  },
];

// A lead text of about six seconds at 6 characters every 120 ms — the window
// the gated-read pages navigate and fetch their read inside, before the step.
const LEAD_TEXT = Array.from(
  { length: 60 },
  (_, index) => `g${String(index + 1).padStart(3, "0")}`,
).join(" ");

/** A child step whose turn runs long enough to be watched mid-run. */
function childStep(toolMs: number) {
  return {
    type: "child",
    title: "Cohort digests",
    script: [
      { type: "tool", name: "read", durationMs: toolMs },
      { type: "text", text: "Child report." },
    ],
  };
}

/** The status panel's item for one subagent, named by its title. */
function subagentItem(page: Page, title: string) {
  return page.locator('[class*="statusItem"]').filter({ hasText: title });
}

/** The side panel's Status tab — the subagent list lives behind it. */
async function openStatusTab(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "Status" }).click();
}

/** Starts a turn through the API, the way the fixtures seed theirs. */
async function promptViaApi(
  env: Awaited<ReturnType<typeof deskEnv>>,
  seed: { id: string; project: string },
  text: string,
): Promise<void> {
  const response = await fetch(
    `${env.baseUrl}api/projects/${encodeURIComponent(seed.project)}/conversations/${seed.id}/messages`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.tokens.demo}`,
      },
      // The fixtures' id shape for a prompt: the seed's id without its
      // `ses_` prefix — the API rejects ids of any other shape.
      body: JSON.stringify({ text, clientMessageId: `msg_${seed.id.slice(4)}0` }),
    },
  );
  if (!response.ok) throw new Error(`prompt for ${seed.id} failed: ${response.status}`);
}

test.describe("a question form while the turn runs", () => {
  test("appears on the page that sent the message, while the turn waits", async ({ page }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadFormSend;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // Text of about four seconds, then the form step: the turn reaches the
    // question while it is still running, and waits there for a reply.
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: "Reading the rows before the question.", chunkSize: 6, delayMs: 120 },
        { type: "form", title: "Confirm the arm", fields: FORM_FIELDS },
      ],
    });
    await sendDraft(page, "Ask me before you continue");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // The native `form.created` event reaches the hub, which sends
    // `forms.updated` on the user stream: the form appears on the sending
    // page while the turn still runs — not after it ended.
    await expect(page.getByText("Confirm the arm")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  });

  test("appears on a page opened in the middle of the turn, before the step asked it", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadFormMid;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: "Reading the rows before the question.", chunkSize: 6, delayMs: 120 },
        { type: "form", title: "Confirm the arm", fields: FORM_FIELDS },
        { type: "text", text: "Answered once you replied." },
      ],
    });
    await sendDraft(page, "Open the other page before you ask");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // The second page opens while the text still streams — before the form
    // step runs — so its read answer carries no form.
    await page.waitForTimeout(1500);
    const second = await page.context().newPage();
    await openConversation(second, env, seed.project, seed.id);
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // The same live `forms.updated` frame reaches the page that opened
    // before the ask: the form appears on it while the turn waits.
    await expect(second.getByText("Confirm the arm")).toBeVisible({ timeout: 30_000 });
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await second.close();
  });

  test("appears on a page opened after the step asked, while the turn waits for the answer", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadFormOpen;

    // The turn starts through the API and reaches its form before any page
    // exists — the situation question-form.spec opens onto, reached fresh.
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "form", title: "Confirm the arm", fields: FORM_FIELDS },
        { type: "text", text: "Answered once you replied." },
      ],
    });
    await promptViaApi(env, seed, "Open only after the question exists");
    await expect
      .poll(
        async () =>
          await control<{ forms: { id: string }[] }>(env.mocks.demo, "session", {
            id: seed.id,
          }).then((session) => session?.forms?.length ?? 0),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0);

    const second = await page.context().newPage();
    await login(second, env);
    await openConversation(second, env, seed.project, seed.id);

    // The read's answer carries the waiting form, and the copy the page
    // requests after a running answer re-sends it as `forms.updated`: the
    // form is on the page while the turn still waits.
    await expect(second.getByText("Confirm the arm")).toBeVisible({ timeout: 30_000 });
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await second.close();
  });
});

/** A second page whose conversation read is fetched immediately and delivered only once `open` holds. */
async function pageWithGatedRead(
  page: Page,
  chatId: string,
  open: () => Promise<boolean>,
): Promise<Page> {
  const second = await page.context().newPage();
  const conversationRead = `**/api/projects/*/conversations/${chatId}`;
  await second.route(conversationRead, async (route) => {
    // The fetch happens at navigation: the backend answers from storage as
    // the page opens, so the answer reflects the moment before the gate.
    const response = await route.fetch().catch(() => null);
    if (response === null) return;
    await expect.poll(open, { timeout: 30_000 }).toBe(true);
    // The page may be gone by the time the gate opens; that must not fail
    // the test — the answer simply reaches nobody.
    await route.fulfill({ response }).catch(() => {});
  });
  return second;
}

test.describe("the copy's own frames on a page that held no record", () => {
  test("a question form reaches a page whose read was taken before the ask and landed after it", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadFormCopy;

    // A lead text of about six seconds, then the form step: the second page
    // navigates and its read is fetched well inside the text, before the ask.
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: LEAD_TEXT, chunkSize: 6, delayMs: 120 },
        { type: "form", title: "Confirm the arm", fields: FORM_FIELDS },
      ],
    });
    await promptViaApi(env, seed, "Ask while the other page's read is in flight");

    // The read is delivered only when the mock's state shows the form asked —
    // so the answer was computed before the ask and carries no form, and the
    // step's live frame (`form.created` → hub `forms.updated`) arrived while
    // the answer was still held: the page had no record of the conversation
    // and the store drops the frame. The page's own "Connected" badge is
    // visible by then — openConversation waits for it — so its stream was
    // open and the frame was dropped for want of a record, not missed for
    // want of a stream. Only the copy, `runSync`'s in-band `forms.updated`,
    // can put the form on this page.
    const second = await pageWithGatedRead(page, seed.id, async () => {
      const session = await control<{ forms: { id: string }[] }>(env.mocks.demo, "session", {
        id: seed.id,
      });
      return (session?.forms?.length ?? 0) > 0;
    });
    await login(second, env);
    await openConversation(second, env, seed.project, seed.id);

    // The form is on the page while the turn still waits for an answer.
    await expect(second.getByText("Confirm the arm")).toBeVisible({ timeout: 30_000 });
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await second.close();
  });

  test("a running subagent reaches a page whose read was taken before the child started", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadSubCopy;

    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: LEAD_TEXT, chunkSize: 6, delayMs: 120 },
        childStep(8_000),
        { type: "text", text: "Parent summary." },
      ],
    });
    await promptViaApi(env, seed, "Send the child while the other page's read is in flight");

    // The read is delivered when the mock's state shows the child created —
    // the mock starts the child's turn in the same synchronous block that
    // creates it, so the child is already running when the gate opens. The
    // answer was computed before the child step and carries no subagent, and
    // the child's execution events had already fired the live
    // `subagents.updated` frame at a page with no record: dropped. The page's
    // "Connected" badge is visible by then, so the stream was open — the
    // frame was dropped for want of a record. Only the copy, `runSync`'s
    // forced `subagents.updated`, can list the child here while it runs.
    const second = await pageWithGatedRead(page, seed.id, async () => {
      const session = await control<{ children: string[] }>(env.mocks.demo, "session", {
        id: seed.id,
      });
      return (session?.children?.length ?? 0) > 0;
    });
    await login(second, env);
    await openConversation(second, env, seed.project, seed.id);
    await openStatusTab(second);
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // The child is listed with its state while it runs, and its end lands too.
    const item = subagentItem(second, "Cohort digests");
    await expect(item).toContainText("Running", { timeout: 20_000 });
    await expect(item).toContainText("Completed", { timeout: 20_000 });
    await expect(second.locator('[class*="agentMessage"]').last()).toContainText(
      "Parent summary.",
      { timeout: 20_000 },
    );
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
      timeout: 20_000,
    });
    await second.close();
  });
});

test.describe("a subagent's state while the turn runs", () => {
  test("shows the child from its start to its end on the page that sent the message", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadSubSend;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // A child of six seconds, then the parent's closing text: the child's
    // whole life happens inside the parent's running turn.
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [childStep(6_000), { type: "text", text: "Parent summary." }],
    });
    await sendDraft(page, "Send the child out and wait for it");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await openStatusTab(page);

    // The child's execution events reach the hub, which sends
    // `subagents.updated` for the parent: the status panel shows the child
    // running while the parent's turn waits for it.
    const item = subagentItem(page, "Cohort digests");
    await expect(item).toContainText("Running", { timeout: 20_000 });

    // The child ends — still inside the turn — and its state flips.
    await expect(item).toContainText("Completed", { timeout: 20_000 });
    await expect(page.locator('[class*="agentMessage"]').last()).toContainText("Parent summary.", {
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
      timeout: 20_000,
    });
  });

  test("shows the child with its state on a page opened while the child runs", async ({ page }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadSubMid;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [childStep(8_000), { type: "text", text: "Parent summary." }],
    });
    await sendDraft(page, "Open the other page while the child works");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await openStatusTab(page);

    // The sending page marks the moment the child is running; the second
    // page opens inside that window.
    await expect(subagentItem(page, "Cohort digests")).toContainText("Running", {
      timeout: 20_000,
    });
    const second = await page.context().newPage();
    await openConversation(second, env, seed.project, seed.id);
    await openStatusTab(second);
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // The read's answer carries the running child, and the copy the page
    // requests after a running answer re-sends the list as `subagents.updated`
    // with `force`: the child is on the new page with its state, and its end
    // lands there too.
    const item = subagentItem(second, "Cohort digests");
    await expect(item).toContainText("Running", { timeout: 20_000 });
    await expect(item).toContainText("Completed", { timeout: 20_000 });
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
      timeout: 20_000,
    });
    await second.close();
  });
});
