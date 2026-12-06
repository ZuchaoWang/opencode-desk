import { deskEnv } from "../fixtures";
import {
  expect,
  fileRow,
  login,
  openConversation,
  openFile,
  pagerPosition,
  pagerReachable,
  test,
} from "../helpers";

// The mobile project's specs: the 390×844 viewport swaps the side panel for
// the bottom navigation, and the header carries the back action.
test.describe("mobile", () => {
  test("Home shows the sidebar with the projects", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await expect(sidebar).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Diabetes research" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "New project" })).toBeVisible();
  });

  test("the bottom navigation switches Chat, Files, and Status", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    await expect(nav).toBeVisible();

    await nav.getByRole("link", { name: "Files" }).click();
    await expect(page).toHaveURL(/\/files$/);
    await expect(
      page.locator('[class*="projectName"]', { hasText: "statistics" }).first(),
    ).toHaveText("statistics");
    await expect(page.getByLabel("Message", { exact: true })).toBeHidden();

    await nav.getByRole("link", { name: "Status" }).click();
    await expect(page).toHaveURL(/\/status$/);
    await expect(page.getByRole("heading", { name: "Primary agent" })).toBeVisible();

    await nav.getByRole("link", { name: "Chat" }).click();
    await expect(page).not.toHaveURL(/\/(files|status)$/);
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  });

  test("a preview replaces the body and Back returns to Files", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    await nav.getByRole("link", { name: "Files" }).click();

    await openFile(page, env.files.text);
    await expect(page).toHaveURL(new RegExp(`files/${env.files.text}$`));
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    // The tree is out of the way while the preview replaces the body.
    await expect(fileRow(page, env.files.csv)).toBeHidden();

    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${seed.id}/files$`));
    await expect(fileRow(page, env.files.csv)).toBeVisible();
  });

  test("on New Chat the panel's body is marked only while Files shows a preview", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    // The mark lets the body hand its height down, which only the Files view
    // uses. A preview of New Chat lives in the page's own state, and a tap on
    // the bottom bar closes it, so Status is never shown under the mark.
    await page.goto(`${env.baseUrl}#/projects/${seed.project}/new-chat`);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    const body = page.locator("#side-panel-body");
    await nav.getByRole("button", { name: "Files" }).click();
    await expect(body).not.toHaveAttribute("data-preview-open");

    await openFile(page, env.files.text);
    await expect(body).toHaveAttribute("data-preview-open", "true");
    await nav.getByRole("button", { name: "Status" }).click();
    await expect(page.getByRole("heading", { name: "Primary agent" })).toBeVisible();
    await expect(body).not.toHaveAttribute("data-preview-open");
  });

  test("the PDF pager is visible without scrolling and Back stays reachable", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    await nav.getByRole("link", { name: "Files" }).click();

    await openFile(page, env.files.pdf);
    await expect(page.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });
    const body = page.locator('[class*="previewBody"]');
    const next = page.getByRole("button", { name: "Next page" });
    const [b, n] = await Promise.all([body.boundingBox(), next.boundingBox()]);
    if (b === null || n === null) throw new Error("a region had no box");
    expect(n.y).toBeGreaterThanOrEqual(b.y - 1);
    expect(n.y + n.height).toBeLessThanOrEqual(b.y + b.height + 1);

    await next.click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${seed.id}/files$`));
    await expect(fileRow(page, env.files.csv)).toBeVisible();
  });

  test("in landscape the PDF page buttons can be pressed without scrolling the panel", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await page.setViewportSize({ width: 667, height: 375 });
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await page
      .getByRole("navigation", { name: "Conversation views" })
      .getByRole("link", { name: "Files" })
      .click();

    await openFile(page, env.files.pdf);
    await expect(page.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[class*="previewCanvas"]')).toBeVisible({ timeout: 20_000 });
    // A page is taller than the preview's area, so the preview scrolls and
    // the buttons have to hold their place at its bottom, above the
    // navigation.
    const opened = await pagerPosition(page);
    expect(opened.previewContent).toBeGreaterThan(opened.previewVisible);
    expect(opened.previewVisible, JSON.stringify(opened)).toBeGreaterThanOrEqual(120);
    expect(pagerReachable(opened), JSON.stringify(opened)).toBe(true);
    await page.locator('[class*="previewBody"]').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const scrolled = await pagerPosition(page);
    expect(pagerReachable(scrolled), JSON.stringify(scrolled)).toBe(true);

    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
  });

  test("the header's back action returns Home", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    // The header's back action is an icon link (Mantine ActionIcon as a Link).
    await page.getByRole("link", { name: "Home" }).click();
    await expect(page).toHaveURL(/#\/$/);
    // Home's headline is hidden on the mobile viewport; the project list shows.
    await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "Projects" }).getByRole("link", { name: "default" }),
    ).toBeVisible();
  });
});
