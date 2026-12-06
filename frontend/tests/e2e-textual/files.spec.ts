import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { deskEnv } from "./fixtures";
import {
  CONSOLE_RESOURCE,
  expect,
  fileRow,
  login,
  openConversation,
  renameViaApi,
  test,
} from "./helpers";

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

  test("a row shows the size in the unit that matches the file", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    // 12 KiB, as the mockup's row shows it. A label one unit too high would
    // read "12 MB", a size a user on mobile data would not download.
    await page
      .locator('input[type="file"]')
      .setInputFiles([
        { name: "twelve-kb.txt", mimeType: "text/plain", buffer: Buffer.alloc(12 * 1024, "a") },
      ]);
    await expect(fileRow(page, "twelve-kb.txt")).toContainText("12 KB");
  });

  test("the new-folder dialog takes focus, Escape creates nothing, and Create gives focus back", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const trigger = page.getByRole("button", { name: "New folder" });
    const dialog = page.getByRole("dialog");
    await trigger.click();
    await expect(dialog).toBeVisible();
    // The keyboard lands in the dialog: the name input takes focus on open.
    await expect(dialog.getByLabel("Folder name")).toBeFocused();

    // Escape closes the dialog without creating anything, and focus comes
    // back to the button that opened it.
    await dialog.getByLabel("Folder name").fill("drafts");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByText("drafts", { exact: true })).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // A real creation closes the dialog and gives focus back the same way.
    await trigger.click();
    await dialog.getByLabel("Folder name").fill("records");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("records", { exact: true })).toBeVisible();
    await expect(trigger).toBeFocused();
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

test.describe("upload atomicity", () => {
  // The over-limit part answers 413 on purpose; the browser logs the request.
  test.use({ allowedConsole: [CONSOLE_RESOURCE] });

  test("a two-file upload that fails on one file leaves neither behind", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');

    // The second file is past the suite's small upload limit. The request
    // fails as a whole, so the first file must not appear either.
    await input.setInputFiles([
      { name: "atomic-ok.txt", mimeType: "text/plain", buffer: Buffer.from("a".repeat(4096)) },
      {
        name: "atomic-big.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("b".repeat(32 * 1024)),
      },
    ]);
    await expect(page.getByText("this file is larger than the upload limit")).toBeVisible();

    // A later successful upload refetches the listing from the server, so the
    // absence below is the server's answer and needs no page reload.
    await input.setInputFiles([
      { name: "atomic-marker.txt", mimeType: "text/plain", buffer: Buffer.from("marker\n") },
    ]);
    await expect(fileRow(page, "atomic-marker.txt")).toBeVisible();
    await expect(fileRow(page, "atomic-ok.txt")).toHaveCount(0);
    await expect(fileRow(page, "atomic-big.txt")).toHaveCount(0);

    // Both names, each now under the limit, land together in one request.
    await input.setInputFiles([
      { name: "atomic-ok.txt", mimeType: "text/plain", buffer: Buffer.from("ok\n") },
      { name: "atomic-big.txt", mimeType: "text/plain", buffer: Buffer.from("big now fits\n") },
    ]);
    await expect(fileRow(page, "atomic-ok.txt")).toBeVisible();
    await expect(fileRow(page, "atomic-big.txt")).toBeVisible();
  });

  test("an upload whose first file is past the limit answers and lands nothing", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');

    // The over-limit part comes first, so the rest of the request is read
    // after the failure. The answer must still arrive, and nothing may land.
    await input.setInputFiles([
      {
        name: "atomic-first-big.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("b".repeat(32 * 1024)),
      },
      { name: "atomic-later.txt", mimeType: "text/plain", buffer: Buffer.from("later\n") },
    ]);
    await expect(page.getByText("this file is larger than the upload limit")).toBeVisible();

    await input.setInputFiles([
      { name: "atomic-after.txt", mimeType: "text/plain", buffer: Buffer.from("after\n") },
    ]);
    await expect(fileRow(page, "atomic-after.txt")).toBeVisible();
    await expect(fileRow(page, "atomic-first-big.txt")).toHaveCount(0);
    await expect(fileRow(page, "atomic-later.txt")).toHaveCount(0);
  });
});

test.describe("compact rows", () => {
  // A project of this spec's own, so no fixture project's file set is touched:
  // the rows are written into its workspace before any page reads the listing.
  test("file rows are compact: one row is at most 30 px high", async ({ page }) => {
    const env = await deskEnv();
    const project = "Row compactness";
    const created = await page.request.post(`${env.baseUrl}api/projects`, {
      headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
      data: { name: project },
    });
    if (!created.ok() && created.status() !== 409) {
      throw new Error(`creating the project failed: ${created.status()}`);
    }
    const dir = env.dirOf("demo", project);
    const names = Array.from(
      { length: 30 },
      (_, index) => `row-file-${String(index + 1).padStart(2, "0")}.txt`,
    );
    // A name longer than the panel: the row stays one line and its height
    // does not grow.
    names.push(
      "a-file-name-long-enough-to-be-cut-off-with-an-ellipsis-long-before-the-row-could-wrap.txt",
    );
    await Promise.all(names.map((name) => writeFile(join(dir, name), "Small contents.\n", "utf8")));

    await login(page, env);
    // The New chat page's panel holds the file browser, as in the kind spec.
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/new-chat`);
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, "row-file-01.txt")).toBeVisible();

    const rows = page.locator('[class*="rowMain"]');
    const boxes = (await Promise.all((await rows.all()).map((row) => row.boundingBox()))).map(
      (box) => {
        if (box === null) throw new Error("a row had no bounding box");
        return box;
      },
    );
    expect(boxes).toHaveLength(31);
    for (const box of boxes) {
      expect(box.height).toBeLessThanOrEqual(30);
    }
    const total = boxes.slice(0, 20).reduce((sum, box) => sum + box.height, 0);
    expect(total).toBeLessThanOrEqual(640); // 20 rows in 32 px each, gaps included
  });
});
