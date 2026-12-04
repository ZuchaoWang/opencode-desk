import type { Page } from "@playwright/test";
import { deskEnv } from "./fixtures";
import { control, expect, login, openConversation, sendDraft, test } from "./helpers";

// Fix 11 — a page opened while a reply streams shows the reply whole while the
// turn runs, and every finished step shows as it happens on the page that
// opened in the middle. The reply is scripted long enough that the turn
// outlives the text, so the Stop control marks the window the assertions run
// in; the conversation read is held back on the second page in two of the
// tests, the delay of a slow link.

// 60 words, streamed 6 characters every 120 ms — about six seconds of text.
const WORDS = Array.from({ length: 60 }, (_, index) => `f${String(index + 1).padStart(3, "0")}`);
const SCRIPT_TEXT = WORDS.join(" ");

/**
 * The text of the page's last agent reply, whitespace normalized — one single
 * read, so nothing auto-waits for the reply to heal.
 */
async function replyText(page: Page): Promise<string> {
  return page
    .locator('[class*="agentMessage"]')
    .last()
    .locator('[class*="markdown"]')
    .last()
    .evaluate((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim());
}

/** A second page whose conversation read answers 1.5 s after the server did. */
async function pageWithHeldRead(page: Page, chatId: string): Promise<Page> {
  const second = await page.context().newPage();
  const conversationRead = `**/api/projects/*/conversations/${chatId}`;
  await second.route(conversationRead, async (route) => {
    const response = await route.fetch().catch(() => null);
    if (response === null) return;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    // The page may be gone by the time the hold ends; that must not fail
    // the test — the answer simply reaches nobody.
    await route.fulfill({ response }).catch(() => {});
  });
  return second;
}

test.describe("a page opened while a turn runs", () => {
  test("shows the streaming reply whole while the turn runs", async ({ page }) => {
    test.setTimeout(120_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadA;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // A reply of at least six seconds, then a tool step of four: the turn
    // outlives the text, so Stop stays visible while the assertions run.
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: SCRIPT_TEXT, chunkSize: 6, delayMs: 120 },
        { type: "tool", name: "read", durationMs: 4_000 },
      ],
    });
    await sendDraft(page, "Start the reply the new page must show whole");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // A second page opens two seconds into the text.
    await page.waitForTimeout(2000);
    const second = await page.context().newPage();
    await openConversation(second, env, seed.project, seed.id);

    // While the reply still streams, what is on screen is one contiguous
    // text: when the 45th word shows, the reply is exactly its first words —
    // none of the words streamed before the page opened are missing.
    await expect(second.locator('[class*="agentMessage"]').last()).toContainText("f045", {
      timeout: 30_000,
    });
    const midStream = await replyText(second);
    const midWords = midStream.split(" ");
    expect(midStream.length, "the reply shows").toBeGreaterThan(0);
    expect(midWords[0], "the reply starts at its first word").toBe("f001");
    // A contiguous prefix of the scripted text, possibly cut mid-word by the
    // streaming chunk size: nothing from the middle is missing.
    expect(SCRIPT_TEXT.startsWith(midStream), "no word of the middle is missing").toBe(true);

    // While the Stop control is still shown, the reply's text equals the whole
    // scripted text, and it stays whole while the turn keeps running.
    await expect(second.locator('[class*="agentMessage"]').last()).toContainText(
      WORDS.at(-1) ?? "f060",
      { timeout: 30_000 },
    );
    const whole = await replyText(second);
    expect(whole.split(" ")).toEqual(WORDS);
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    for (let index = 0; index < 5; index += 1) {
      expect((await replyText(second)).split(" ")).toEqual(WORDS);
      await second.waitForTimeout(250);
    }

    // The tool row shows as running and then completes, in the same turn.
    await expect(second.locator('[data-status="running"]').first()).toBeVisible({
      timeout: 10_000,
    });
    await expect(second.locator('[data-status="completed"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
      timeout: 20_000,
    });
    await second.close();
  });

  test("shows it whole with the conversation read held back 1.5 seconds", async ({ page }) => {
    test.setTimeout(120_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadB;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: SCRIPT_TEXT, chunkSize: 6, delayMs: 120 },
        { type: "tool", name: "read", durationMs: 4_000 },
      ],
    });
    await sendDraft(page, "Start the reply the slow link must show whole");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // The second page opens two seconds into the text; its read answers 1.5 s
    // after the server did — the delay of a slow link.
    await page.waitForTimeout(2000);
    const second = await pageWithHeldRead(page, seed.id);
    await openConversation(second, env, seed.project, seed.id);

    // While the reply still streams, what is on screen is one contiguous
    // text: when the 45th word shows, none of the words of the middle — the
    // ones the stream wrote while the answer travelled — are missing.
    await expect(second.locator('[class*="agentMessage"]').last()).toContainText("f045", {
      timeout: 30_000,
    });
    const midStream = await replyText(second);
    const midWords = midStream.split(" ");
    expect(midStream.length, "the reply shows").toBeGreaterThan(0);
    expect(midWords[0], "the reply starts at its first word").toBe("f001");
    // A contiguous prefix of the scripted text, possibly cut mid-word by the
    // streaming chunk size: nothing from the middle is missing.
    expect(SCRIPT_TEXT.startsWith(midStream), "no word of the middle is missing").toBe(true);

    // While the Stop control is still shown, the reply's text equals the whole
    // scripted text, and it stays whole while the turn keeps running.
    await expect(second.locator('[class*="agentMessage"]').last()).toContainText(
      WORDS.at(-1) ?? "f060",
      { timeout: 30_000 },
    );
    const whole = await replyText(second);
    expect(whole.split(" ")).toEqual(WORDS);
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    for (let index = 0; index < 5; index += 1) {
      expect((await replyText(second)).split(" ")).toEqual(WORDS);
      await second.waitForTimeout(250);
    }
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
      timeout: 20_000,
    });
    await second.close();
  });

  test("shows a tool call's row while the tool still runs", async ({ page }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadC;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // A text of about six seconds and then a tool of six: the second page
    // opens during the text, its read is fetched while no tool part exists in
    // the stored record, and the answer is delivered only after the tool
    // visibly started on the sending page — the row the page must show while
    // the tool still runs is the one the stream carried, not the answer's.
    const firstWords = WORDS.slice(0, 56).join(" ");
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "text", text: firstWords, chunkSize: 6, delayMs: 105 },
        { type: "tool", name: "read", durationMs: 6_000 },
      ],
    });
    await sendDraft(page, "Start the turn the new page must show the tool in");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    const toolStarted = page
      .locator('[data-status="running"]')
      .first()
      .waitFor({ state: "visible", timeout: 20_000 })
      .catch(() => {});

    const second = await page.context().newPage();
    const conversationRead = `**/api/projects/*/conversations/${seed.id}`;
    await second.route(conversationRead, async (route) => {
      const response = await route.fetch().catch(() => null);
      if (response === null) return;
      await toolStarted;
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The page may be gone by the time the gate opens; that must not fail
      // the test — the answer simply reaches nobody.
      await route.fulfill({ response }).catch(() => {});
    });
    await openConversation(second, env, seed.project, seed.id);

    // The row is visible with a running status before the tool ends, then it
    // completes and the turn ends with the reply on screen.
    await expect(second.locator('[data-status="running"]').first()).toBeVisible({
      timeout: 8_000,
    });
    await expect(second.locator('[data-status="completed"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(second.locator('[class*="agentMessage"]').last()).toContainText(
      WORDS[55] ?? "f056",
      { timeout: 10_000 },
    );
    await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
      timeout: 20_000,
    });
    await second.close();
  });
});
