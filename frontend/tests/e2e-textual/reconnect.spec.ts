import { deskEnv } from "./fixtures";
import { expect, login, openConversation, test } from "./helpers";

test.describe("reconnect by reload", () => {
  test("a completed conversation keeps its history and title", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.glucose;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await expect(page.getByText("Mock reply from the scripted turn.")).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(new RegExp(`chats/${seed.id}`));
    await expect(page.getByRole("heading", { name: seed.title })).toBeVisible();
    await expect(page.getByText("Mock reply from the scripted turn.")).toBeVisible();
    await expect(page.getByText("Connected").first()).toBeVisible();
  });

  test("a running conversation is still running after a reload", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.running;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: seed.title })).toBeVisible();
    // The seeded turn's user message and its running state survive the reload
    // (the turn is text-only, so its state shows as the Stop button and the
    // streaming reply area, not as a tool row).
    await expect(page.getByText(`Start ${seed.id}.`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(
      page.locator('[class*="runningRow"], [class*="agentMessage"]').last(),
    ).toBeVisible();
  });
});
