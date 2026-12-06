import { type ConversationSeed, deskEnv, seedLongConversation } from "./fixtures";
import { control, expect, login, openConversation, sendDraft, sentPrompt, test } from "./helpers";

// A conversation whose stored history is longer than one page of the pinned
// OpenCode server (50 messages): Desk reads every page, so the conversation
// opens whole after a reload, and a page opened mid-turn carries the new
// prompt and the running tool row.

test.describe("a long conversation", () => {
  let seed: ConversationSeed;

  test.beforeAll(async () => {
    const env = await deskEnv();
    seed = await seedLongConversation(env);
  });

  test("a conversation with more messages than one page opens whole and stays whole after a reload", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    const first = "question 1 of one hundred twenty";
    const last = "answer 120 of one hundred twenty";
    await expect(page.getByText(first)).toBeVisible();
    await expect(page.getByText(last)).toBeVisible();

    await page.reload();
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(page.getByText(first)).toBeVisible();
    await expect(page.getByText(last)).toBeVisible();
  });

  test("a page opened mid-turn on a long conversation gets the new prompt and the running tool row", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // Unique in the conversation, so that a repeated run (repeat-each) does
    // not find the prompt and the tool row of the run before it.
    const repeat = test.info().repeatEachIndex;
    const prompt =
      repeat === 0
        ? "Does the tool row survive the reload?"
        : `Does it survive the reload, run ${repeat}?`;
    const tool = repeat === 0 ? "read" : `read-run-${repeat}`;

    // A turn whose tool runs long enough to survive a reload.
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: "Working on it now." },
        { type: "tool", name: tool, durationMs: 6_000 },
      ],
    });
    await sendDraft(page, prompt);
    await expect(sentPrompt(page, prompt)).toBeVisible();

    // One second in, the tool is the turn's present state; the reload reads
    // the conversation whole, prompt and running row included.
    await page.waitForTimeout(1_000);
    await page.reload();
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(sentPrompt(page, prompt)).toBeVisible();
    const runningRow = page.locator('[data-status="running"]').filter({
      hasText: tool,
    });
    await expect(runningRow).toBeVisible();
    // The row is the running state of the same tool: it completes.
    await expect(page.locator('[data-status="completed"]').filter({ hasText: tool })).toBeVisible({
      timeout: 15_000,
    });
  });
});
