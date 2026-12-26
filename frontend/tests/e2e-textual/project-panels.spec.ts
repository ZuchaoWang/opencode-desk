import { statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createGitProject, deskEnv } from "./fixtures";
import { expect, fileRow, login, openConversation, openFile, test } from "./helpers";

// The date helper formats in the process's time zone; the browser under test
// is pinned to UTC, so the test process formats in UTC as well.
process.env.TZ = "UTC";

test.use({ timezoneId: "UTC" });

test("the project page shows its Files panel and opens a file there", async ({ page }) => {
  const env = await deskEnv();
  const project = "project panels";
  const directory = await createGitProject(env, project);
  const fileName = "meeting notes.txt";
  await writeFile(join(directory, fileName), "Project preview body\n", "utf8");

  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}`);
  const panel = page.getByRole("complementary", { name: "Project views" });
  await expect(panel.getByRole("tab", { name: "Files" })).toBeVisible();
  await expect(panel.getByRole("tab", { name: "Status" })).toBeVisible();
  await expect(panel.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
  await expect(fileRow(page, fileName)).toBeVisible();

  await openFile(page, fileName);
  await expect(page).toHaveURL(
    `${env.baseUrl}#/projects/${encodeURIComponent(project)}/files/${encodeURIComponent(fileName)}`,
  );
  await expect(panel.getByText("Project preview body")).toBeVisible();

  // The split layout keeps the tree beside the preview and offers no Back
  // button; a short window uses the replace layout, where Back returns here.
  await page.setViewportSize({ width: 1280, height: 540 });
  await page.getByRole("button", { name: "Back to files" }).click();
  await expect(page).toHaveURL(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/files`);
  await expect(fileRow(page, fileName)).toBeVisible();
});

test("the project Status shows the folder's times, Git and automations without agents", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = "project status";
  const directory = await createGitProject(env, project);
  await writeFile(join(directory, "notes.md"), "Notes\n", "utf8");
  const info = statSync(directory, { bigint: true });
  const createdAt = Number(info.birthtimeNs / 1000000n);
  const { formatDateTime } = await import("../../src/utils/date-time");
  const expectedCreated = formatDateTime(createdAt, "en");

  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}`);
  const panel = page.getByRole("complementary", { name: "Project views" });
  await panel.getByRole("tab", { name: "Status" }).click();
  await expect(page).toHaveURL(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/status`);

  const status = page.getByRole("tabpanel");
  await expect(status.getByRole("heading")).toHaveText([
    "Folder",
    "Git repository",
    "Automations · 0",
  ]);
  const value = (label: string) =>
    status
      .locator('[class*="statusItem"]')
      .filter({ has: page.getByText(label, { exact: true }) })
      .locator('[class*="statusTime"]');
  await expect(value("Created")).toHaveText(expectedCreated);
  const updated = (await value("Updated").textContent()) ?? "";
  expect(updated).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/);
  expect(Date.parse(`${updated} UTC`)).toBeGreaterThanOrEqual(Date.parse(`${expectedCreated} UTC`));
  for (const label of ["Activity", "Primary agent", "Subagents"]) {
    await expect(status.getByText(label)).toHaveCount(0);
  }
});

test("a direct visit to the project's status opens the panel, and it collapses and expands", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = env.projects.statistics;
  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/status`);
  const panel = page.getByRole("complementary", { name: "Project views" });
  await expect(panel.getByRole("tab", { name: "Status" })).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByRole("heading", { name: "Folder" })).toBeVisible();

  await panel.getByRole("button", { name: "Collapse panel" }).click();
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "Expand panel" }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("tab", { name: "Status" })).toHaveAttribute("aria-selected", "true");
});

test("a conversation's Status does not read the project's folder times", async ({ page }) => {
  const env = await deskEnv();
  const seed = env.conversations.glucose;
  let reads = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/times")) reads++;
  });

  await login(page, env);
  await openConversation(page, env, seed.project, seed.id);
  const gitRead = page.waitForResponse((response) =>
    response.url().endsWith(`/projects/${encodeURIComponent(seed.project)}/git`),
  );
  await page.getByRole("tab", { name: "Status" }).click();
  await gitRead;
  await expect(page.getByRole("tabpanel").getByRole("heading")).toHaveText([
    "Activity",
    "Git repository",
    "Primary agent",
    "Automations · 0",
  ]);
  expect(reads).toBe(0);
});
