import { deskEnv } from "./fixtures";
import { expect, login, sendDraft, test } from "./helpers";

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

  test("a conversation started from the overview is listed after its first turn", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const env = await deskEnv();
    await login(page, env);
    // A project of its own, so every count below is this conversation's alone.
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Harbor mapping");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(/#\/projects\/Harbor%20mapping$/);
    await expect(page.getByText("No conversations yet.")).toBeVisible();

    // The first send from New chat on its overview.
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page.getByText("Connected").first()).toBeVisible();
    await sendDraft(page, "Map the shoreline");
    await expect(page).toHaveURL(/#\/projects\/Harbor%20mapping\/chats\/ses_[A-Za-z0-9]{8,64}$/);
    await expect(page.getByText("Mock reply from the scripted turn.")).toBeVisible({
      timeout: 15_000,
    });
    // The turn has ended when the Stop control is gone.
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();

    // Clicking the project's name opens its overview, and the page holds the
    // conversation without a reload.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: "Harbor mapping" }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText("Harbor mapping");
    const row = sidebar.locator('[class*="projectRow"]', { hasText: "Harbor mapping" });
    await expect(row).toContainText("1");
    await expect(page.getByText("1 conversation")).toBeVisible();
    const list = page.locator('[class*="list"]');
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(1);

    // The sidebar's expanded project lists the conversation too. The project
    // of the open page renders expanded (the sidebar's rule for the active
    // project), so the toggle first closes it; the second click is the one
    // labelled "Expand project".
    await row.getByRole("button").click();
    await expect(row.getByRole("button")).toHaveAttribute("aria-expanded", "false");
    await row.getByRole("button", { name: "Expand project" }).click();
    await expect(sidebar.locator('a[href*="/chats/"]')).toHaveCount(1);
  });
});
