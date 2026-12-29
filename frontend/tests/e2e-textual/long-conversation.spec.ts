import { type ConversationSeed, deskEnv, seedLongConversation } from "./fixtures";
import {
  composer,
  control,
  expect,
  login,
  openConversation,
  sendDraft,
  sentPrompt,
  test,
} from "./helpers";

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

  test("typing a multiline draft keeps the newest message in view unless the reader scrolled up", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    const last = page.getByText("answer 120 of one hundred twenty", { exact: true });
    const scroll = page.locator('[class*="scroll"]').first();
    const newestFits = async (): Promise<boolean> => {
      const [scrollBox, messageBox] = await Promise.all([scroll.boundingBox(), last.boundingBox()]);
      if (scrollBox === null || messageBox === null) return false;
      return (
        messageBox.y >= scrollBox.y - 0.5 &&
        messageBox.y + messageBox.height <= scrollBox.y + scrollBox.height + 0.5
      );
    };
    await expect(last).toBeVisible();
    await expect.poll(newestFits).toBe(true);

    const before = await scroll.boundingBox();
    expect(before).not.toBeNull();
    const draft = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n");
    await composer(page).fill(draft);
    await expect(composer(page)).toHaveValue(draft);
    // The composer is at its eight-line maximum, so the scroll box got shorter.
    const after = await scroll.boundingBox();
    expect(after).not.toBeNull();
    expect(after?.height ?? 0).toBeLessThan(before?.height ?? 0);
    await expect.poll(newestFits).toBe(true);

    // With the reader scrolled up, a shrinking or growing composer must not
    // pull the view back to the bottom.
    await scroll.evaluate((element) => element.scrollTo({ top: 0 }));
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(0);
    await page.waitForTimeout(100);
    await composer(page).fill("short");
    await expect(composer(page)).toHaveValue("short");
    await composer(page).fill(`${draft}\nline 13`);
    await expect(composer(page)).toHaveValue(`${draft}\nline 13`);
    await page.waitForTimeout(200);
    expect(await scroll.evaluate((element) => element.scrollTop)).toBe(0);
    expect(await newestFits()).toBe(false);
  });
});
