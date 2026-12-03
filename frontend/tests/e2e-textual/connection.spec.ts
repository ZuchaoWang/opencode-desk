import { deskEnv } from "./fixtures";
import { expect, login, openConversation, test } from "./helpers";

test.describe("the live event stream", () => {
  test("the badge goes through its reconnecting state and back while offline", async ({ page }) => {
    test.setTimeout(60_000);
    const env = await deskEnv();
    const seed = env.conversations.glucose;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await expect(page.getByText("Connected")).toBeVisible();

    // An established stream does not notice an offline network by itself; the
    // app listens to the browser's offline/online events, so the badge flips
    // at once and the stream reopens when the network returns.
    await page.context().setOffline(true);
    await expect(page.getByText("Reconnecting…")).toBeVisible({ timeout: 10_000 });

    await page.context().setOffline(false);
    await expect(page.getByText("Connected")).toBeVisible({ timeout: 15_000 });
    // The reconnected stream refreshes the open conversation.
    await expect(page.getByText("Mock reply from the scripted turn.")).toBeVisible();
  });

  test("the server's heartbeat keeps an idle stream open past 75 seconds", async ({ page }) => {
    // The 80-second hold plus the setup must fit with a wide margin: at least
    // the hold plus 60 seconds (the brief's floor), rounded up.
    test.setTimeout(200_000);
    const env = await deskEnv();
    const seed = env.conversations.glucose;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await expect(page.getByText("Connected")).toBeVisible();

    // No interaction for 80 s. The stall guard disconnects after 75 s of
    // silence; the 25 s heartbeat must keep the connection alive, so exactly
    // one stream request is ever made and the badge stays Connected
    // throughout — sampled continuously, so the test fails the moment the
    // badge leaves Connected instead of at the end.
    let streams = 0;
    page.on("request", (request) => {
      if (request.url().includes("/api/events")) streams += 1;
    });
    const deadline = Date.now() + 80_000;
    while (Date.now() < deadline) {
      await expect(page.getByText("Connected")).toBeVisible({ timeout: 4_000 });
      await page.waitForTimeout(2_000);
    }
    expect(streams).toBe(0);
  });
});
