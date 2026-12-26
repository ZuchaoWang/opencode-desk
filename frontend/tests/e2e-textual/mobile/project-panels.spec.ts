import { deskEnv } from "../fixtures";
import { expect, fileRow, login, test } from "../helpers";

test("the project page's bottom navigation switches Overview, Files and Status", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = env.projects.statistics;
  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}`);

  const nav = page.getByRole("navigation", { name: "Project views" });
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Files" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Status" })).toBeVisible();
  await expect(page.getByLabel("Search conversations")).toBeVisible();
  await expect(page.locator("#side-panel-body")).toBeHidden();

  await nav.getByRole("link", { name: "Files" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${encodeURIComponent(project)}/files$`));
  await expect(fileRow(page, env.files.text)).toBeVisible();
  await expect(page.getByLabel("Search conversations")).toBeHidden();
  await expect(nav.getByRole("link", { name: "Files" })).toHaveAttribute("aria-current", "page");

  await nav.getByRole("link", { name: "Status" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${encodeURIComponent(project)}/status$`));
  await expect(page.getByRole("heading", { name: "Folder" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Status" })).toHaveAttribute("aria-current", "page");

  await nav.getByRole("link", { name: "Overview" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${encodeURIComponent(project)}$`));
  await expect(page.getByLabel("Search conversations")).toBeVisible();
  await expect(page.locator("#side-panel-body")).toBeHidden();
});

test("a New Chat panel left open does not blank another page", async ({ page }) => {
  const env = await deskEnv();
  const seed = env.conversations.survey;
  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(seed.project)}/new-chat`);

  const nav = page.getByRole("navigation", { name: "Conversation views" });
  await nav.getByRole("button", { name: "Files" }).click();
  await expect(page.locator("#side-panel-body")).toBeVisible();

  await page.getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/#\/$/);
  await page
    .getByRole("complementary", { name: "Projects" })
    .getByRole("link", { name: seed.project })
    .click();
  await expect(page).toHaveURL(new RegExp(`#/projects/${encodeURIComponent(seed.project)}$`));
  // The conversation list is shown: the stale New Chat panel no longer hides it.
  await expect(page.getByLabel("Search conversations")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Conversations" })).toBeVisible();
});
