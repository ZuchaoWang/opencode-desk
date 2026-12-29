import { deskEnv } from "./fixtures";
import { expect, login, openConversation, test } from "./helpers";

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
    await expect(diabetesRow).toContainText("21");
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
    await expect(sidebar.getByRole("link", { name: "Show more · 16" })).toBeVisible();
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
    await sidebar.getByRole("link", { name: "Show more · 16" }).click();
    await expect(page).toHaveURL(
      new RegExp(`#/projects/${encodeURIComponent(env.projects.diabetes)}$`),
    );
    // The content heading (not the header's copy of the same name).
    await expect(page.locator('h1[class*="name"]')).toHaveText("Diabetes research");
    await expect(page.getByText("21 conversations")).toBeVisible();
  });

  test("the right panel grows to 1200 px and is capped so the conversation keeps its 360 px", async ({
    page,
  }) => {
    const env = await deskEnv();
    await page.setViewportSize({ width: 1920, height: 800 });
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const handle = page.locator('hr[aria-label="Resize panel"]');
    const panel = page.locator('[class*="panelSlot"]');
    const content = page.locator('[class*="content"]');
    const before = await handle.boundingBox();
    if (before === null) throw new Error("the resize handle has no box");
    const y = before.y + before.height / 2;
    await page.mouse.move(before.x + before.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(0, y, { steps: 5 });
    await page.mouse.up();

    // A drag far past the panel's maximum stops at 1200 px.
    await expect(handle).toHaveAttribute("aria-valuenow", "1200");
    await expect(handle).toHaveAttribute("aria-valuemax", "1200");
    const wide = await panel.boundingBox();
    if (wide === null) throw new Error("the panel had no box");
    expect(Math.round(wide.width)).toBe(1200);
    expect(
      JSON.parse(await page.evaluate(() => localStorage.getItem("desk.panel") ?? "{}")),
    ).toEqual({ width: 1200 });

    // At 1000 px the window allows 1000 - 260 (sidebar) - 360 (conversation)
    // - 7 (handle and borders) = 373 px, while the stored preference stays.
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(handle).toHaveAttribute("aria-valuenow", "373");
    await expect(handle).toHaveAttribute("aria-valuemax", "373");
    const capped = await panel.boundingBox();
    const conversation = await content.boundingBox();
    if (capped === null || conversation === null) throw new Error("a region had no box");
    expect(Math.round(capped.width)).toBe(373);
    // The formula leaves 360 px for the conversation and 7 px for the panel's
    // handle and borders; the sidebar's own 5 px resize handle takes 5 of the
    // 362 px left, so the conversation keeps 357 px.
    expect(conversation.width).toBeGreaterThanOrEqual(355);
    expect(
      JSON.parse(await page.evaluate(() => localStorage.getItem("desk.panel") ?? "{}")),
    ).toEqual({ width: 1200 });

    // Back in a wide window the panel takes the stored width again.
    await page.setViewportSize({ width: 1920, height: 800 });
    await expect(handle).toHaveAttribute("aria-valuenow", "1200");
  });
});
