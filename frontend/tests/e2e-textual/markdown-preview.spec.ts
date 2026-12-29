import { deskEnv } from "./fixtures";
import { seedMarkdownPreviewFiles } from "./fixtures-markdown";
import { expect, login, test } from "./helpers";

test("a Markdown preview shows images in its own folder and the parent folder", async ({
  page,
}) => {
  const env = await deskEnv();
  const path = await seedMarkdownPreviewFiles(env);
  await login(page, env);
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  await page.goto(
    `${env.baseUrl}#/projects/${encodeURIComponent(env.projects.statistics)}/chats/${encodeURIComponent(env.conversations.survey.id)}/files/${encoded}`,
  );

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
