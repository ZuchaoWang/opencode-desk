import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  clearStatusAutomations,
  createGitProject,
  deskEnv,
  divergeBranches,
  seedStatusAutomations,
  statusGit,
} from "./fixtures";
import { control, expect, login, openConversation, test } from "./helpers";

test.use({ timezoneId: "UTC" });

test("Status lists only this project's automations after the conversation sections", async ({
  page,
}) => {
  const env = await deskEnv();
  const seed = env.conversations.glucose;
  await seedStatusAutomations(env);
  try {
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await page.getByRole("tab", { name: "Status" }).click();
    const panel = page.getByRole("tabpanel");
    await expect(panel.getByRole("heading")).toHaveText([
      "Activity",
      "Git repository",
      "Primary agent",
      "Automations · 4",
    ]);
    const row = (name: string) => panel.getByRole("button", { name: new RegExp(name) });
    const morning = row("Morning review");
    await expect(morning).toHaveAttribute("aria-expanded", "false");
    await expect(morning).toContainText("Active");
    await expect(morning).toContainText("Every day at 09:00 (Europe/Berlin)");
    await expect(morning).toContainText("Next run: 4 Dec 2026, 09:00 (Europe/Berlin)");
    await expect(row("Reminder")).toContainText("Paused");
    await expect(row("Reminder")).toContainText("Every 5 minutes");
    await expect(row("Archive")).toContainText("Done");
    await expect(row("Archive")).toContainText("Once, on 3 Dec 2026, 09:00");
    await expect(row("Meeting notes")).toContainText("When calendar sends meeting.started");
    await expect(panel).not.toContainText("Another project's task");
    await morning.click();
    await expect(morning).toHaveAttribute("aria-expanded", "true");
    for (const text of [
      "Last run: 3 Dec 2026, 09:00 (Europe/Berlin) · Fired",
      "2 runs · Sends a prompt",
      "Expires: 31 Dec 2026, 09:00",
      "Created: 1 Dec 2026, 09:00",
      "Updated: 2 Dec 2026, 09:00",
    ])
      await expect(panel).toContainText(text);
    const link = panel.getByRole("link", { name: seed.title });
    await expect(link).toHaveAttribute(
      "href",
      `#/projects/${encodeURIComponent(seed.project)}/chats/${seed.id}`,
    );
    await row("Reminder").click();
    await expect(panel).toContainText("Never run");
    await expect(panel).toContainText("Runs a shell command");
    await row("Archive").click();
    await expect(panel).toContainText("1 run · Runs code");
    await expect(panel).not.toContainText("Private");
    await expect(panel.getByRole("button")).toHaveCount(4);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/chats/${seed.id}$`));
  } finally {
    await clearStatusAutomations(env);
  }
});

test("Status keeps the five sections in order when the conversation has a subagent", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = "status-order";
  const directory = await createGitProject(env, project);
  const id = "ses_statusorder01";
  await control(env.mocks.demo, "seed", { id, directory, title: "Order check" });
  await control(env.mocks.demo, "seed", {
    id: "ses_statusordersub01",
    directory,
    title: "Order check subagent",
    parentID: id,
  });
  await login(page, env);
  await openConversation(page, env, project, id);
  await page.getByRole("tab", { name: "Status" }).click();
  await expect(page.getByRole("tabpanel").getByRole("heading")).toHaveText([
    "Activity",
    "Git repository",
    "Primary agent",
    "Subagents · 1",
    "Automations · 0",
  ]);
});

test("Status explains when the server does not support automations", async ({ page }) => {
  const env = await deskEnv();
  await control(env.mocks.demo, "setAutomationsSupported", { supported: false });
  try {
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/default/new-chat`);
    await page.getByRole("tab", { name: "Status" }).click();
    await expect(page.getByRole("tabpanel")).toContainText(
      "Automations are not available on this server",
    );
  } finally {
    await control(env.mocks.demo, "setAutomationsSupported", { supported: true });
  }
});

test("New Chat shows Git and automations without activity and distinguishes a missing upstream", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = "status-local";
  const directory = await createGitProject(env, project);
  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${project}/new-chat`);
  await page.getByRole("tab", { name: "Status" }).click();
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("heading")).toHaveText([
    "Git repository",
    "Primary agent",
    "Automations · 0",
  ]);
  await expect(panel).toContainText("No automations");
  await expect(panel).toContainText("No remote repository");
  await page.getByRole("tab", { name: "Files" }).click();
  statusGit(directory, "remote", "add", "origin", "https://example.com/research.git");
  await page.getByRole("tab", { name: "Status" }).click();
  await expect(panel).toContainText("No upstream branch");
});

test("Git shows the sanitized remote, diverging history and changes after a burst of file events", async ({
  page,
}) => {
  const env = await deskEnv();
  const project = "status-remote";
  const directory = await createGitProject(env, project);
  const hash = divergeBranches(env, directory);
  await writeFile(join(directory, "survey.csv"), "answer\n");
  await login(page, env);
  await page.goto(`${env.baseUrl}#/projects/${project}/new-chat`);
  await expect(page.getByText("Connected").first()).toBeVisible();
  const response = page.waitForResponse(`**/projects/${project}/git`);
  await page.getByRole("tab", { name: "Status" }).click();
  const body = await (await response).text();
  expect(body).not.toContain("s3cret");
  const panel = page.getByRole("tabpanel");
  const remote = panel.getByRole("link", { name: "example.com/nemo/research" });
  await expect(remote).toHaveAttribute("href", "https://example.com/nemo/research");
  await expect(remote).toHaveAttribute("rel", "noopener noreferrer");
  await expect(remote).toHaveAttribute("target", "_blank");
  for (const text of [
    "origin",
    "main → origin/main",
    "1 ahead · 1 behind origin/main",
    "As of the last fetch",
    "1 uncommitted change",
    "1 new",
    "Summarize survey results",
    hash.slice(0, 7),
  ])
    await expect(panel).toContainText(text);
  await expect(panel).not.toContainText("s3cret");
  let reads = 0;
  page.on("request", (request) => {
    if (request.url().endsWith(`/${project}/git`)) reads++;
  });
  for (const name of ["notes.md", "summary.txt", "report.csv"]) {
    const file = join(directory, name);
    await writeFile(file, "results");
    await control(env.mocks.demo, "touchFile", { directory, file, event: "add" });
  }
  await expect(panel).toContainText("4 uncommitted changes", { timeout: 5000 });
  expect(reads).toBe(1);
});
