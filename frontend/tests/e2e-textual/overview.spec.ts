import { deskEnv } from "./fixtures";
import { expect, login, test } from "./helpers";

test.describe("the project overview", () => {
  test("lists the conversations of the project", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
    // The content heading shares its text with the header's crumb heading.
    await expect(page.locator('h1[class*="name"]')).toHaveText("Diabetes research");
    // Scoped to the list: the sidebar's expanded project holds chat links too.
    const list = page.locator('[class*="list"]');
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(8);
    await expect(page.getByText("8 conversations")).toBeVisible();
    await expect(
      page.getByRole("link", { name: new RegExp(env.conversations.glucose.title) }),
    ).toBeVisible();
  });

  test("a running conversation says Running in the list", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
    const row = page
      .locator('[class*="list"] a[href*="/chats/"]', {
        hasText: env.conversations.running.title,
      })
      .locator("xpath=..");
    await expect(row).toContainText("Running");
  });

  test("the search filters the list", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
    const search = page.getByLabel("Search conversations");
    const list = page.locator('[class*="list"]');
    // A term that matches exactly one title ("Glucose log review"; the seeded
    // long title also contains "glucose", so the term must not match it).
    await search.fill("log review");
    const rows = list.locator('a[href*="/chats/"]');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(env.conversations.glucose.title);
    await search.fill("nothing-matches-this");
    await expect(page.getByText("No matching conversations.")).toBeVisible();
    await search.fill("");
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(8);
  });
});
