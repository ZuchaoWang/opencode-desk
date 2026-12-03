import type { Page } from "@playwright/test";
import { deskEnv } from "./fixtures";
import { expect, fileRow, login, openConversation, renameViaApi, test } from "./helpers";

test.describe("the file browser", () => {
  // The rename test mutates readme.txt, which other specs read by name: its
  // undo runs in the afterEach even when the test failed midway.
  let undo: ((page: Page) => Promise<void>) | null = null;

  test.afterEach(async ({ page }) => {
    const restore = undo;
    undo = null;
    if (restore !== null) await restore(page);
  });

  test.beforeEach(async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  });

  test("hides the .git repository entry", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    // The files view's project label; the sidebar renders the same class.
    await expect(
      page.locator('[class*="projectName"]', { hasText: "statistics" }).first(),
    ).toHaveText("statistics");
    await expect(page.getByText(".git", { exact: true })).toHaveCount(0);
    await expect(fileRow(page, "table.csv")).toBeVisible();
  });

  test("a real upload lands the file and the same file can be picked again", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');

    await input.setInputFiles([
      { name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("first copy\n") },
    ]);
    await expect(fileRow(page, "uploaded.txt")).toBeVisible();

    // Picking the same file name again overwrites in place; no error, one row.
    await input.setInputFiles([
      { name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("second copy\n") },
    ]);
    await expect(fileRow(page, "uploaded.txt")).toHaveCount(1);
  });

  test("a new folder is created and Escape closes the dialog", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    await page.getByRole("button", { name: "New folder" }).click();
    const dialog = page.getByRole("dialog");
    const nameInput = dialog.getByLabel("Folder name");
    await expect(dialog).toBeVisible();

    await nameInput.fill("records");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(page.getByText("records", { exact: true })).toBeVisible();

    // Escape closes the dialog without creating anything.
    await page.getByRole("button", { name: "New folder" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("rename moves the row through its dialog", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = fileRow(page, env.files.text);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog");
    // If anything below fails, the afterEach renames the fixture back.
    undo = (page) => renameViaApi(env, page, env.projects.statistics, "intro.txt", env.files.text);
    await dialog.getByLabel("New name").fill("intro.txt");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(fileRow(page, "intro.txt")).toBeVisible();
    await expect(fileRow(page, env.files.text)).toHaveCount(0);
    // Other specs read this fixture file by name, so the rename is undone.
    const renamed = fileRow(page, "intro.txt");
    await renamed.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const restore = page.getByRole("dialog");
    await restore.getByLabel("New name").fill(env.files.text);
    await restore.getByRole("button", { name: "Rename" }).click();
    await expect(fileRow(page, env.files.text)).toBeVisible();
    undo = null;
  });

  test("the rename dialog takes focus and Escape changes nothing", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = fileRow(page, env.files.text);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // The keyboard lands in the dialog: the name input takes focus on open.
    await expect(dialog.getByLabel("New name")).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // Nothing changed: the fixture kept its name.
    await expect(fileRow(page, env.files.text)).toBeVisible();
    await expect(page.getByText("intro.txt", { exact: true })).toHaveCount(0);
    // Focus came back to the row's menu trigger, so the page stays usable.
    await expect(row.getByRole("button", { name: "Actions" })).toBeFocused();
  });

  test("the row menu's Copy path gives feedback and fills the clipboard", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = fileRow(page, env.files.csv);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Copy relative path" }).click();
    await expect(page.getByText("Copied.")).toBeVisible();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(env.files.csv);
  });

  test("the delete confirmation takes focus and Escape keeps the file", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');
    await input.setInputFiles([
      { name: "keepme.txt", mimeType: "text/plain", buffer: Buffer.from("keep me\n") },
    ]);
    await expect(fileRow(page, "keepme.txt")).toBeVisible();

    const row = fileRow(page, "keepme.txt");
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Delete keepme.txt?");
    // The dialog owns the keyboard while it is open, and it starts on the
    // safe action: a stray Enter cannot delete.
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // Nothing was deleted.
    await expect(fileRow(page, "keepme.txt")).toBeVisible();
    // Focus came back to the row's menu trigger, so the page stays usable.
    await expect(row.getByRole("button", { name: "Actions" })).toBeFocused();
  });

  test("delete removes the row through its confirmation dialog", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    // The spec deletes a file of its own, so no shared fixture is touched and
    // a failure here cannot cascade into the next spec.
    const input = page.locator('input[type="file"]');
    await input.setInputFiles([
      { name: "deleteme.txt", mimeType: "text/plain", buffer: Buffer.from("delete me\n") },
    ]);
    await expect(fileRow(page, "deleteme.txt")).toBeVisible();

    const row = fileRow(page, "deleteme.txt");
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Delete deleteme.txt?");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(fileRow(page, "deleteme.txt")).toHaveCount(0);
  });
});
