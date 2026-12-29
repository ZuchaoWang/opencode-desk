import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { type DeskEnv, deskEnv } from "./fixtures";
import { CONSOLE_RESOURCE, expect, fileRow, login, test } from "./helpers";

test.use({ allowedConsole: [CONSOLE_RESOURCE] });

async function newProject(page: Page, env: DeskEnv, name: string): Promise<string> {
  const created = await page.request.post(`${env.baseUrl}api/projects`, {
    headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
    data: { name },
  });
  if (!created.ok() && created.status() !== 409) {
    throw new Error(`creating the project failed: ${created.status()}`);
  }
  return env.dirOf("demo", name);
}

test("Upload here puts the chosen file in a nested folder and the Upload button stays at the root", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = "Nested upload";
  const dir = await newProject(page, env, project);
  await mkdir(join(dir, "reports", "2026"), { recursive: true });
  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/new-chat`);
  await expect(page.getByText("Connected").first()).toBeVisible();
  await expect(fileRow(page, "reports")).toBeVisible();
  await fileRow(page, "reports").locator('[class*="rowMain"]').click();
  await expect(fileRow(page, "2026")).toBeVisible();
  await fileRow(page, "2026").locator('[class*="rowMain"]').click();
  await expect(page.getByText("This folder is empty.")).toBeVisible();

  // A folder's menu offers Upload here before Rename and Delete.
  await fileRow(page, "2026").getByRole("button", { name: "Actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Upload here", "Rename", "Delete"]);
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload here" }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles([
    { name: "nested.txt", mimeType: "text/plain", buffer: Buffer.from("nested\n") },
  ]);
  await expect(fileRow(page, "nested.txt")).toBeVisible();
  expect(await readFile(join(dir, "reports", "2026", "nested.txt"), "utf8")).toBe("nested\n");
  // Nothing landed at the project root.
  let atRoot = true;
  try {
    await readFile(join(dir, "nested.txt"), "utf8");
  } catch {
    atRoot = false;
  }
  expect(atRoot).toBe(false);

  // The top Upload button still writes to the project root.
  const rootChooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  const rootChooser = await rootChooserPromise;
  await rootChooser.setFiles([
    { name: "root.txt", mimeType: "text/plain", buffer: Buffer.from("root\n") },
  ]);
  await expect(fileRow(page, "root.txt")).toBeVisible();
  expect(await readFile(join(dir, "root.txt"), "utf8")).toBe("root\n");
});

test("Upload here waits while an upload runs and reports a failure in the view's line", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = "Slow upload";
  const dir = await newProject(page, env, project);
  await mkdir(join(dir, "target"), { recursive: true });
  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/new-chat`);
  await expect(page.getByText("Connected").first()).toBeVisible();
  await expect(fileRow(page, "target")).toBeVisible();
  await fileRow(page, "target").locator('[class*="rowMain"]').click();
  await expect(page.getByText("This folder is empty.")).toBeVisible();

  const uploadMatcher = (url: URL) => url.pathname.endsWith("/files/upload");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(uploadMatcher, async (route) => {
    await held;
    await route.continue();
  });

  await fileRow(page, "target").getByRole("button", { name: "Actions" }).click();
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload here" }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles([
    { name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("slow\n") },
  ]);
  await expect(page.getByRole("button", { name: "Uploading…", exact: true })).toBeDisabled();

  // The folder's menu is still reachable while the upload runs, and its
  // Upload here waits for the running one.
  await fileRow(page, "target").getByRole("button", { name: "Actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Upload here" })).toBeDisabled();
  await page.keyboard.press("Escape");

  release();
  await expect(fileRow(page, "slow.txt")).toBeVisible();
  expect(await readFile(join(dir, "target", "slow.txt"), "utf8")).toBe("slow\n");
  await expect(page.getByRole("button", { name: "Uploading…", exact: true })).toHaveCount(0);
  await page.unroute(uploadMatcher);

  // A failure from Upload here shows in the view's error line and lands no row.
  await page.route(uploadMatcher, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "internal", message: "the disk is full" }),
    }),
  );
  await fileRow(page, "target").getByRole("button", { name: "Actions" }).click();
  const failingChooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload here" }).click();
  const failing = await failingChooser;
  await failing.setFiles([
    { name: "fail.txt", mimeType: "text/plain", buffer: Buffer.from("fail\n") },
  ]);
  await expect(page.getByText("the disk is full")).toBeVisible();
  await expect(fileRow(page, "fail.txt")).toHaveCount(0);
  await page.unroute(uploadMatcher);
});
