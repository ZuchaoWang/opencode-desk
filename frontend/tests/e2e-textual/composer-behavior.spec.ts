import { deskEnv } from "./fixtures";
import { composer, control, expect, login, openConversation, sendDraft, test } from "./helpers";

test.describe("composer and transcript behavior", () => {
  test("Enter during an IME composition neither sends nor reloads", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.streamer;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await expect(page.getByText("How can I help?")).toBeVisible();

    await composer(page).click();
    const session = await page.context().newCDPSession(page);
    // Begin a composition the way an IME does; headless Chromium does not end
    // it on Enter, which is exactly the case the composer must guard.
    await session.send("Input.imeSetComposition", {
      text: "nihao",
      selectionStart: 5,
      selectionEnd: 5,
    });
    await page.keyboard.press("Enter");

    // No send, no navigation, no page reload: the composition text and the URL
    // are unchanged, and no message was created.
    // The composition text stays; headless Chromium may add the Enter's
    // newline into the textarea while it never ends the composition.
    await expect(composer(page)).toHaveValue(/^nihao\n?$/);
    await expect(page).toHaveURL(new RegExp(`chats/${seed.id}$`));
    await expect(page.locator('[class*="userMessage"]')).toHaveCount(0);
    await session.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  });

  test("the composer stops growing at eight lines and then scrolls", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.streamer;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    const measure = (): Promise<{
      height: number;
      lineHeight: number;
      overflowY: string;
    }> =>
      composer(page).evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
        overflowY: getComputedStyle(element).overflowY,
      }));

    await composer(page).fill("one line");
    const one = await measure();
    expect(one.overflowY).toBe("hidden");

    const twelveLines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n");
    await composer(page).fill(twelveLines);
    const twelve = await measure();
    expect(twelve.lineHeight).toBeGreaterThan(0);
    expect(twelve.height).toBeLessThanOrEqual(one.lineHeight * 8 + 2);
    expect(twelve.overflowY).toBe("auto");
  });

  test("the transcript follows new content only while the reader is at the bottom", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = env.conversations.streamer;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // A long, slow reply so the stream is live while the test reads.
    const filler = "Detail sentence about the measurement protocol. ".repeat(60);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [{ type: "text", text: filler, chunkSize: 24, delayMs: 40 }],
    });

    await sendDraft(page, "Tell me everything");
    const scroll = page.locator('[class*="scroll"]').first();
    await expect(page.getByText(filler.slice(0, 40))).toBeVisible({ timeout: 20_000 });

    // Reading an earlier part pins the view: content grows underneath while
    // the view stays at the top.
    await scroll.evaluate((element) => element.scrollTo({ top: 0 }));
    await expect
      .poll(() => scroll.evaluate((element) => element.scrollTop), { timeout: 4_000 })
      .toBe(0);

    // Back at the bottom, the view follows the stream until the turn ends.
    await scroll.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    await expect
      .poll(
        () =>
          scroll.evaluate(
            (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        { timeout: 15_000 },
      )
      .toBeLessThan(8);
  });
});
