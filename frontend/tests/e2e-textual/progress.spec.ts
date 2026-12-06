// The progress of a turn as the page shows it: a thinking line while nothing
// else can be shown, the model's reasoning as a block in the transcript, and
// the conversation's first and last activity in the Status panel.
import type { Page } from "@playwright/test";
import { type ConversationSeed, type DeskEnv, deskEnv } from "./fixtures";
import { apiGet, control, expect, login, openConversation, sendDraft, test } from "./helpers";

// Distinct words, so that what the page shows can be told apart from the
// whole text and from a preview.
const WORDS = Array.from({ length: 130 }, (_, index) => `idea${index + 1}`);
const FIRST_HUNDRED = WORDS.slice(0, 100).join(" ");

// The spec's own idle conversation, one per test: every assertion is about
// this test's turn alone. Ids follow the contract: `ses_` and at least eight
// characters. The mock accepts a shorter one, and the project's list then
// fails for it.
//
// Desk cannot delete a conversation, so each one is removed from the mock
// after its test. Left in, they stay in the Diabetes research project, whose
// conversation count the sidebar specs pin and whose five newest
// conversations they list. A turn a failed test left running is given time
// to end first, so that no event of a deleted session follows it.
let own: string | null = null;

async function awaitQuiet(env: DeskEnv, id: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const session = await control<{ messages: Array<{ type: string }> } | null>(
      env.mocks.demo,
      "session",
      { id },
    );
    if (session === null || session.messages.at(-1)?.type === "idle") return;
    if (Date.now() > deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test.afterEach(async () => {
  const id = own;
  own = null;
  if (id === null) return;
  const env = await deskEnv();
  await awaitQuiet(env, id);
  const existing = await control<{ id: string } | null>(env.mocks.demo, "session", { id });
  if (existing !== null) await control(env.mocks.demo, "deleteSession", { id });
});

async function ownConversation(env: DeskEnv, id: string): Promise<ConversationSeed> {
  const seed = { id, title: "Progress check", project: env.projects.diabetes };
  own = id;
  const existing = await control<{ id: string } | null>(env.mocks.demo, "session", { id });
  if (existing === null) {
    await control(env.mocks.demo, "seed", {
      id,
      directory: env.dirOf("demo", seed.project),
      title: seed.title,
    });
  }
  return seed;
}

const reasoningBlocks = (page: Page) => page.locator("[data-reasoning]");
const thinkingLine = (page: Page) => page.locator("[data-thinking]");
const RUNNING_TIME = /^Thinking… \d+\.\ds$/;

// An exact match on a whole text: anchored, with any run of whitespace for
// one space.
const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exactly = (text: string): RegExp =>
  new RegExp(`^${escapePattern(text).replace(/\s+/g, "\\s+")}$`);

// Waits until `turns` turns have ended: each leaves an idle record last.
async function awaitTurnsEnded(env: DeskEnv, id: string, turns: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const session = await control<{ messages: Array<{ type: string }> } | null>(
          env.mocks.demo,
          "session",
          { id },
        );
        const messages = session?.messages ?? [];
        if (messages.at(-1)?.type !== "idle") return 0;
        return messages.filter((message) => message.type === "idle").length;
      },
      { timeout: 20_000 },
    )
    .toBe(turns);
}

test.describe("reasoning in the transcript", () => {
  test("a finished block of reasoning shows its first hundred words and expands", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = await ownConversation(env, "ses_reason01");
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "reasoning", text: WORDS.join(" "), chunkSize: 30, delayMs: 5 },
        { type: "tool", name: "read", durationMs: 200 },
        { type: "text", text: "Done." },
      ],
    });
    await sendDraft(page, "Think first");
    await expect(page.getByText("Done.")).toBeVisible({ timeout: 20_000 });

    const block = reasoningBlocks(page);
    await expect(block).toHaveCount(1);
    const text = block.locator("[data-reasoning-text]");
    await expect(text).toHaveText(exactly(`${FIRST_HUNDRED} …`));

    // The block sits where the reasoning ran: before the tool call it led to.
    const toolRow = page.locator("[data-status]").first();
    const [blockBox, toolBox] = await Promise.all([block.boundingBox(), toolRow.boundingBox()]);
    expect(blockBox).not.toBeNull();
    expect(toolBox).not.toBeNull();
    expect(blockBox?.y ?? 0).toBeLessThan(toolBox?.y ?? 0);

    await page.getByRole("button", { name: "Show all" }).click();
    await expect(text).toHaveText(exactly(WORDS.join(" ")));
    await page.getByRole("button", { name: "Show less" }).click();
    await expect(text).toHaveText(exactly(`${FIRST_HUNDRED} …`));
  });

  test("a block of reasoning with at most a hundred words has no link", async ({ page }) => {
    const env = await deskEnv();
    const seed = await ownConversation(env, "ses_reason02");
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "reasoning", text: WORDS.slice(0, 60).join(" "), chunkSize: 30, delayMs: 5 },
        { type: "text", text: "Short plan." },
      ],
    });
    await sendDraft(page, "Think briefly");
    await expect(page.getByText("Short plan.")).toBeVisible({ timeout: 20_000 });

    await expect(reasoningBlocks(page)).toHaveCount(1);
    await expect(page.locator("[data-reasoning-text]")).toHaveText(
      exactly(WORDS.slice(0, 60).join(" ")),
    );
    await expect(page.getByRole("button", { name: /^Show (all|less)$/ })).toHaveCount(0);
  });
});

test.describe("the thinking line", () => {
  test("a turn that has shown nothing yet says Thinking with a running time", async ({ page }) => {
    const env = await deskEnv();
    const seed = await ownConversation(env, "ses_pthink01");
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "wait", ms: 2500 },
        { type: "text", text: "Done waiting." },
      ],
    });
    await sendDraft(page, "Wait first");

    await expect(thinkingLine(page)).toHaveText(RUNNING_TIME);
    const first = (await thinkingLine(page).textContent()) ?? "";
    await expect
      .poll(async () => (await thinkingLine(page).textContent()) ?? "", { timeout: 5000 })
      .not.toBe(first);

    await expect(page.getByText("Done waiting.")).toBeVisible({ timeout: 20_000 });
    await expect(thinkingLine(page)).toHaveCount(0);
  });

  test("the line stays away while a tool call runs and returns once it ended", async ({ page }) => {
    const env = await deskEnv();
    const seed = await ownConversation(env, "ses_pthink02");
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "tool", name: "read", durationMs: 400 },
        { type: "wait", ms: 2500 },
        { type: "text", text: "After the pause." },
      ],
    });
    await sendDraft(page, "Read first");

    const toolRow = page.locator("[data-status]").first();
    await expect(toolRow).toHaveAttribute("data-status", "running");
    await expect(thinkingLine(page)).toHaveCount(0);

    await expect(toolRow).toHaveAttribute("data-status", "completed");
    await expect(thinkingLine(page)).toHaveText(RUNNING_TIME);

    await expect(page.getByText("After the pause.")).toBeVisible({ timeout: 20_000 });
    await expect(thinkingLine(page)).toHaveCount(0);
  });

  // The seconds the line shows, as a number.
  const secondsOf = (text: string): number =>
    Number(/\d+\.\ds/.exec(text)?.[0].slice(0, -1) ?? Number.NaN);

  // A pause long enough to reload in. Three seconds into it a count that
  // started over at the reload would read about one second.
  async function reloadDuringPause(page: Page, id: string, prompt: string): Promise<void> {
    const env = await deskEnv();
    const seed = await ownConversation(env, id);
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "wait", ms: 15_000 },
        { type: "text", text: "After the long pause." },
      ],
    });
    await sendDraft(page, prompt);
    await expect(thinkingLine(page)).toHaveText(RUNNING_TIME);
    await page.waitForTimeout(3_000);

    await page.reload();
    await expect(thinkingLine(page)).toHaveText(RUNNING_TIME);
    const afterReload = secondsOf((await thinkingLine(page).textContent()) ?? "");
    expect(afterReload, "the line's seconds right after the reload").toBeGreaterThanOrEqual(2.5);

    await expect(page.getByText("After the long pause.")).toBeVisible({ timeout: 20_000 });
    await expect(thinkingLine(page)).toHaveCount(0);
  }

  test("after a reload during a pause that follows a prompt the line is back and counts from the prompt", async ({
    page,
  }) => {
    await reloadDuringPause(page, "ses_pthink03", "Wait, I will reload");
  });

  test("after a reload during a pause that follows a tool call the line is back and counts from the call's end", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = await ownConversation(env, "ses_pthink04");
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "tool", name: "read", durationMs: 400 },
        { type: "wait", ms: 15_000 },
        { type: "text", text: "After the long pause." },
      ],
    });
    await sendDraft(page, "Read, then wait");
    const toolRow = page.locator("[data-status]").first();
    await expect(toolRow).toHaveAttribute("data-status", "completed");
    await expect(thinkingLine(page)).toHaveText(RUNNING_TIME);
    await page.waitForTimeout(3_000);

    await page.reload();
    await expect(toolRow).toHaveAttribute("data-status", "completed");
    await expect(thinkingLine(page)).toHaveText(RUNNING_TIME);
    const afterReload = secondsOf((await thinkingLine(page).textContent()) ?? "");
    expect(afterReload, "the line's seconds right after the reload").toBeGreaterThanOrEqual(2.5);

    await expect(page.getByText("After the long pause.")).toBeVisible({ timeout: 20_000 });
    await expect(thinkingLine(page)).toHaveCount(0);
  });
});

test.describe("the Status panel", () => {
  test("shows the first and the last activity of the conversation", async ({ page }) => {
    const env = await deskEnv();
    const seed = await ownConversation(env, "ses_ptimes01");
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    const turns: Array<[string, string]> = [
      ["First question", "First answer."],
      ["Second question", "Second answer."],
    ];
    for (const [question, answer] of turns) {
      await control(env.mocks.demo, "script", {
        sessionId: seed.id,
        steps: [{ type: "text", text: answer }],
      });
      await sendDraft(page, question);
      await expect(page.getByText(answer)).toBeVisible({ timeout: 20_000 });
      // The record's last activity is final only once the turn has ended.
      await awaitTurnsEnded(env, seed.id, answer === "First answer." ? 1 : 2);
    }

    const response = await apiGet(
      env,
      env.tokens.demo,
      `projects/${encodeURIComponent(seed.project)}/conversations/${seed.id}`,
    );
    const record = (await response.json()) as { createdAt: number; updatedAt: number };
    expect(record.updatedAt).toBeGreaterThan(record.createdAt);

    await page.getByRole("tab", { name: "Status" }).click();
    // The page formats in its own time zone, which is the test runner's.
    const format = (milliseconds: number): string =>
      new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(milliseconds);
    const row = (label: string) => page.locator('[class*="statusItem"]').filter({ hasText: label });
    await expect(row("First activity")).toContainText(format(record.createdAt));
    await expect(row("Last activity")).toContainText(format(record.updatedAt));
  });
});
