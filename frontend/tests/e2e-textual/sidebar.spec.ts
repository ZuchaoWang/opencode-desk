import { deskEnv } from "./fixtures";
import { expect, login, test } from "./helpers";

test.describe("the sidebar", () => {
  test("lists the projects with their conversation counts", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    const sidebar = page.getByRole("complementary", { name: "Projects" });

    // `default` comes first as the permanent project, then alphabetical.
    await expect(sidebar.getByRole("link", { name: "default" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Diabetes research" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "statistics" })).toBeVisible();

    const diabetesRow = sidebar
      .getByRole("link", { name: "Diabetes research" })
      .locator("xpath=..");
    await expect(diabetesRow).toContainText("16");
    const statsRow = sidebar.getByRole("link", { name: "statistics" }).locator("xpath=..");
    await expect(statsRow).toContainText("1");
  });

  test("a project shows five conversations and a Show more link", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    // Locate the expand button through its project row: after expanding, the
    // button's accessible name flips to "Collapse project", so a bare
    // "Expand project" locator would re-resolve to another row.
    const row = sidebar.locator('[class*="projectRow"]', { hasText: "Diabetes research" });
    const expand = row.getByRole("button");
    await expand.click();
    await expect(expand).toHaveAttribute("aria-expanded", "true");

    const conversationLinks = sidebar.locator('a[href*="/chats/"]');
    await expect(conversationLinks).toHaveCount(5);
    await expect(sidebar.getByRole("link", { name: "Show more · 11" })).toBeVisible();
    await expect(
      sidebar.getByRole("link", { name: env.conversations.streamer.title }),
    ).toBeVisible();

    // Collapse hides the conversations again.
    await expand.click();
    await expect(conversationLinks).toHaveCount(0);
  });

  test("Show more opens the project overview", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const row = sidebar.locator('[class*="projectRow"]', { hasText: "Diabetes research" });
    await row.getByRole("button").click();
    await sidebar.getByRole("link", { name: "Show more · 11" }).click();
    await expect(page).toHaveURL(
      new RegExp(`#/projects/${encodeURIComponent(env.projects.diabetes)}$`),
    );
    // The content heading (not the header's copy of the same name).
    await expect(page.locator('h1[class*="name"]')).toHaveText("Diabetes research");
    await expect(page.getByText("16 conversations")).toBeVisible();
  });
});
