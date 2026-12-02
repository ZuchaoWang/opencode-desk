import { deskEnv } from "./fixtures";
import { expect, login, openConversation, test } from "./helpers";

test.describe("the file browser", () => {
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
    await expect(page.getByText(".git")).toHaveCount(0);
    await expect(page.getByText("table.csv")).toBeVisible();
  });

  test("a real upload lands the file and the same file can be picked again", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');

    await input.setInputFiles([
      { name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("first copy\n") },
    ]);
    await expect(page.getByText("uploaded.txt")).toBeVisible();

    // Picking the same file name again overwrites in place; no error, one row.
    await input.setInputFiles([
      { name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("second copy\n") },
    ]);
    await expect(page.getByText("uploaded.txt")).toBeVisible();
    await expect(page.locator("button", { hasText: "uploaded.txt" })).toHaveCount(1);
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
    await expect(page.getByText("records")).toBeVisible();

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

    const row = page.locator('[class*="row"]', { hasText: env.files.text });
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("New name").fill("intro.txt");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(page.getByText("intro.txt")).toBeVisible();
    await expect(page.getByText("readme.txt")).toHaveCount(0);
    // Other specs read this fixture file by name, so the rename is undone.
    const renamed = page.locator('[class*="row"]', { hasText: "intro.txt" });
    await renamed.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const restore = page.getByRole("dialog");
    await restore.getByLabel("New name").fill(env.files.text);
    await restore.getByRole("button", { name: "Rename" }).click();
    await expect(page.getByText(env.files.text)).toBeVisible();
  });

  test("the row menu's Copy path gives feedback and fills the clipboard", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = page.locator('[class*="row"]', { hasText: env.files.csv });
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Copy relative path" }).click();
    await expect(page.getByText("Copied.")).toBeVisible();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(env.files.csv);
  });

  test("delete removes the row through its confirmation dialog", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = page.locator('[class*="row"]', { hasText: "uploaded.txt" });
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Delete uploaded.txt?");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText("uploaded.txt")).toHaveCount(0);
  });
});
