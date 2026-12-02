import { deskEnv } from "./fixtures";
import { expect, login, openConversation, test } from "./helpers";

test.describe("stopping a running turn", () => {
  test("shows the interrupted notice and the Status panel returns to Idle", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.stopTarget;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // The seeded turn hangs until it is stopped.
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(page.getByText("Turn interrupted")).toHaveCount(0);

    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByText("Turn interrupted")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();

    // The Status panel reflects the end of the turn.
    await page.goto(
      `${env.baseUrl}#/projects/${encodeURIComponent(seed.project)}/chats/${seed.id}/status`,
    );
    await expect(page.getByRole("heading", { name: "Primary agent" })).toBeVisible();
    await expect(page.getByText("Idle", { exact: true })).toBeVisible();
  });
});
