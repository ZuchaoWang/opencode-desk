import { deskEnv } from "./fixtures";
import {
  MARKDOWN_PREVIEW_FILE,
  MARKDOWN_PREVIEW_FOLDER,
  MARKDOWN_PROJECT,
  seedMarkdownPreviewFiles,
  solidPng,
} from "./fixtures-markdown";
import { expect, fileRow, login, openFile, test } from "./helpers";

function projectFileUrl(baseUrl: string, environmentPath: string): string {
  const encoded = environmentPath.split("/").map(encodeURIComponent).join("/");
  return `${baseUrl}#/projects/${encodeURIComponent(MARKDOWN_PROJECT)}/files/${encoded}`;
}

test("a Markdown preview shows images in its own folder and the parent folder", async ({
  page,
}) => {
  const env = await deskEnv();
  const path = await seedMarkdownPreviewFiles(env);
  await login(page, env);
  await page.goto(projectFileUrl(env.baseUrl, path));

  const preview = page.locator('[class*="previewMarkdown"]');
  await expect(preview.getByRole("heading", { name: "Markdown notes" })).toBeVisible();
  for (const alt of ["Own folder", "Parent folder"]) {
    const image = preview.locator(`img[alt="${alt}"]`);
    await expect(image).toBeVisible();
    await expect
      .poll(async () => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  }
});

test("a replaced project image shows the new bytes after reopening the Markdown preview", async ({
  page,
}) => {
  const env = await deskEnv();
  const path = await seedMarkdownPreviewFiles(env);
  await login(page, env);
  await page.goto(projectFileUrl(env.baseUrl, path));

  const preview = page.locator('[class*="previewMarkdown"]');
  const parentImage = preview.locator('img[alt="Parent folder"]');
  await expect(parentImage).toBeVisible();
  await expect
    .poll(async () => parentImage.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  const originalWidth = await parentImage.evaluate(
    (element) => (element as HTMLImageElement).naturalWidth,
  );

  await page.getByRole("button", { name: "Back to files" }).click();
  await expect(fileRow(page, MARKDOWN_PREVIEW_FOLDER)).toBeVisible();

  const uploaded = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().includes("/files/upload"),
  );
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles([
    {
      name: "picture.png",
      mimeType: "image/png",
      buffer: solidPng(40, 20, [200, 40, 40]),
    },
  ]);
  expect((await uploaded).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Upload", exact: true })).toBeEnabled();

  await fileRow(page, MARKDOWN_PREVIEW_FOLDER).locator('[class*="rowMain"]').click();
  await openFile(page, MARKDOWN_PREVIEW_FILE);

  const reopened = page.locator('[class*="previewMarkdown"]');
  await expect(reopened.getByRole("heading", { name: "Markdown notes" })).toBeVisible();
  const replaced = reopened.locator('img[alt="Parent folder"]');
  await expect(replaced).toBeVisible();
  await expect
    .poll(async () => replaced.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBe(40);
  expect(originalWidth).not.toBe(40);
  // The image in the note's own folder was not replaced.
  await expect
    .poll(async () =>
      reopened
        .locator('img[alt="Own folder"]')
        .evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBe(originalWidth);
});
