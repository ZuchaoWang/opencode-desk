import { deskEnv } from "./fixtures";
import { CONSOLE_RESOURCE, expect, login, openConversation, test } from "./helpers";

test.describe("the file preview", () => {
  test.beforeEach(async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
  });

  test("a text file renders as text", async ({ page }) => {
    const env = await deskEnv();
    await page.getByText(env.files.text).click();
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
  });

  // The hostile file's remote image is allowed by the sanitizer but blocked
  // by the preview's sandbox CSP ("Loading the image …"); the test provokes
  // that console line on purpose.
  test.use({ allowedConsole: [CONSOLE_RESOURCE, "Loading the image"] });

  test("a markdown file renders formatted and inert", async ({ page }) => {
    const env = await deskEnv();
    // Track cross-origin loads while the hostile file previews. Responses are
    // counted, not requests: the sandbox CSP stops a blocked image before any
    // network traffic, but the browser still emits the request event for it.
    const remoteResponses: string[] = [];
    page.on("response", (response) => {
      if (response.url().includes("example.invalid")) remoteResponses.push(response.url());
    });
    void CONSOLE_RESOURCE;
    await page.getByText(env.files.markdown).click();
    const preview = page.locator('[class*="previewMarkdown"]');
    await expect(preview.getByRole("heading", { name: "Field notes" })).toBeVisible();
    await expect(preview.locator("strong", { hasText: "bold" })).toBeVisible();
    // The hostile content never became live markup: no scripts, no frames,
    // no event handlers, no javascript:/data: links.
    await expect(preview.locator("script")).toHaveCount(0);
    await expect(preview.locator("iframe")).toHaveCount(0);
    await expect(preview.locator("[onclick], [onerror], [onload]")).toHaveCount(0);
    await expect(preview.locator('a[href^="javascript:"]')).toHaveCount(0);
    await expect(preview.locator('a[href^="data:"]')).toHaveCount(0);
    // The sanitizer allows http(s) image markup, and the preview's sandbox
    // CSP ("img-src 'self' data: blob:") blocks every remote load, so nothing
    // outside the app is ever fetched.
    await expect(preview.locator('img[src*="example.invalid"]')).toHaveCount(1);
    expect(remoteResponses).toEqual([]);
  });

  test("a csv renders as a table that scrolls inside its panel", async ({ page }) => {
    const env = await deskEnv();
    await page.getByText(env.files.csv).click();
    const table = page.locator("table");
    await expect(table.getByText("subj-01").first()).toBeVisible();
    const body = page.locator('[class*="previewBody"]');
    await expect(body).toBeVisible();
    const scroll = await body.evaluate((element) => ({
      wide: element.scrollWidth > element.clientWidth,
      overflowX: getComputedStyle(element).overflowX,
    }));
    // The panel is ~320 px; twelve columns are wider, so the table scrolls there.
    expect(scroll.overflowX).toBe("auto");
    expect(scroll.wide).toBe(true);
    await body.evaluate((element) => element.scrollTo({ left: 400 }));
    await expect
      .poll(() => body.evaluate((element) => element.scrollLeft), { timeout: 3_000 })
      .toBeGreaterThan(0);
  });

  test("a multi-page pdf renders and its page navigation works", async ({ page }) => {
    const env = await deskEnv();
    await page.getByText(env.files.pdf).click();
    await expect(page.getByRole("img", { name: env.files.pdf })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Page 1 of 3")).toBeVisible();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 3 of 3")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
    await page.getByRole("button", { name: "Previous page" }).click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
  });

  test("images render: an svg and a raster png", async ({ page }) => {
    const env = await deskEnv();
    await page.getByText(env.files.svg).click();
    await expect(page.locator('[class*="previewImage"]')).toBeVisible();
    await page.getByText(env.files.image).click();
    const image = page.locator('[class*="previewImage"]');
    await expect(image).toHaveCount(1);
    await expect
      .poll(
        async () =>
          (
            await image.evaluate((element: Element) => ({
              width: (element as HTMLImageElement).naturalWidth,
              complete: (element as HTMLImageElement).complete,
            }))
          )?.width,
      )
      .toBe(96);
  });

  test("a download keeps its name and Copy path gives feedback", async ({ page }) => {
    const env = await deskEnv();
    await page.getByText(env.files.pdf).click();
    await expect(page.getByRole("button", { name: "Download" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy path" })).toBeVisible();

    await page.getByRole("button", { name: "Copy path" }).click();
    await expect(page.getByText("Copied.")).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(env.files.pdf);
  });

  test("renaming the file whose preview is open closes the preview", async ({ page }) => {
    const env = await deskEnv();
    await page.getByText(env.files.pdf).click();
    await expect(page.getByRole("img", { name: env.files.pdf })).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/files\/report\.pdf$/);

    const row = page.locator('[class*="row"]', { hasText: env.files.pdf });
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("New name").fill("final-report.pdf");
    await dialog.getByRole("button", { name: "Rename" }).click();

    // The preview follows the rename in the URL and re-renders: the old
    // path's bytes never show, under the old name or the new one.
    await expect(page).toHaveURL(
      new RegExp(`chats/${env.conversations.survey.id}/files/final-report\\.pdf$`),
    );
    await expect(page.getByRole("img", { name: env.files.pdf })).toHaveCount(0);
    await expect(page.getByRole("img", { name: "final-report.pdf" })).toBeVisible({
      timeout: 20_000,
    });
    // Other specs read this fixture file by name, so the rename is undone;
    // the preview follows it back.
    const renamed = page.locator('[class*="row"]', { hasText: "final-report.pdf" });
    await renamed.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const restore = page.getByRole("dialog");
    await restore.getByLabel("New name").fill(env.files.pdf);
    await restore.getByRole("button", { name: "Rename" }).click();
    await expect(page).toHaveURL(/files\/report\.pdf$/);
    await expect(page.getByRole("img", { name: env.files.pdf })).toBeVisible();
  });
  test("deleting the file whose preview is open closes the preview", async ({ page }) => {
    const env = await deskEnv();
    await page.getByText(env.files.pdf).click();
    await expect(page.getByRole("img", { name: env.files.pdf })).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/files\/report\.pdf$/);

    const row = page.locator('[class*="row"]', { hasText: env.files.pdf });
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();

    // Back on the plain files route, the preview is gone, and no stale bytes.
    await expect(page).toHaveURL(new RegExp(`chats/${env.conversations.survey.id}/files$`));
    await expect(page.getByText(env.files.pdf)).toHaveCount(0);
    await expect(page.getByRole("img", { name: env.files.pdf })).toHaveCount(0);
  });
});
