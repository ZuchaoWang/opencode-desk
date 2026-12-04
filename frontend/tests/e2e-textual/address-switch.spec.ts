import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Route } from "@playwright/test";
import { deskEnv } from "./fixtures";
import {
  CONSOLE_RESOURCE,
  composer,
  expect,
  fileRow,
  login,
  openConversation,
  openFile,
  test,
} from "./helpers";

// The pages' rule for a switch: a view bound to the entity its address names
// shows only that entity's data. The switch must behave like a direct visit —
// the loading state while the new entity's request runs, its data or its
// failure after — never the entity just left, whose cached answer the query
// hooks would otherwise carry over while the address already names the next
// one.

const REPLY = "Mock reply from the scripted turn.";

/**
 * Holds only the first request the pattern matches; later ones pass through,
 * so a refetch fired after the release never hangs the page.
 */
function holdFirst(route: Route, held: Route[]): void {
  if (held.length === 0) held.push(route);
  else void route.continue();
}

test.describe("a switch between conversations", () => {
  // Chromium logs the failed or held request the tests provoke.
  test.use({ allowedConsole: [CONSOLE_RESOURCE] });

  test("while another conversation loads, the conversation just left shows no messages", async ({
    page,
  }) => {
    const env = await deskEnv();
    const left = env.conversations.glucose;
    const next = env.conversations.stopTarget;
    await login(page, env);
    await openConversation(page, env, left.project, left.id);
    await expect(page.getByText(REPLY).first()).toBeVisible();

    // The next conversation's snapshot is held where it is: the page must
    // wait for it the way a direct visit does.
    const held: Route[] = [];
    const snapshotPath = `/api/projects/${encodeURIComponent(left.project)}/conversations/${next.id}`;
    await page.route(
      (candidate) => candidate.pathname === snapshotPath && candidate.search === "",
      (route) => holdFirst(route, held),
    );

    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: next.title, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${next.id}$`));

    // Nothing of the conversation just left under the new address: the header
    // carries no title, the transcript holds no message, and the composer is
    // not there before the load, as on a direct visit.
    await expect(page.locator("header h1")).not.toHaveText(left.title);
    await expect(page.getByText(REPLY)).toHaveCount(0);
    await expect(composer(page)).toHaveCount(0);

    for (const route of held) await route.continue();
    await expect(page.locator("header h1")).toHaveText(next.title);
    await expect(page.getByText(REPLY)).toHaveCount(0);
    await expect(composer(page)).toBeVisible();
  });

  test("when another conversation's load fails, the page shows the failure, not the conversation just left", async ({
    page,
  }) => {
    const env = await deskEnv();
    const left = env.conversations.glucose;
    const next = env.conversations.stopTarget;
    await login(page, env);
    await openConversation(page, env, left.project, left.id);
    await expect(page.getByText(REPLY).first()).toBeVisible();

    const snapshotPath = `/api/projects/${encodeURIComponent(left.project)}/conversations/${next.id}`;
    await page.route(
      (candidate) => candidate.pathname === snapshotPath && candidate.search === "",
      (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "internal", message: "snapshot failed on purpose" }),
        }),
    );

    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: next.title, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${next.id}$`));

    // What a direct visit shows: the load-failed sentence with its retry,
    // no composer, and no message of the conversation just left.
    await expect(page.locator("header h1")).not.toHaveText(left.title);
    await expect(page.getByText("This conversation could not be loaded.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByText(REPLY)).toHaveCount(0);
    await expect(composer(page)).toHaveCount(0);
  });
});

test.describe("a switch between projects' files", () => {
  // Chromium logs the failed or held request the tests provoke.
  test.use({ allowedConsole: [CONSOLE_RESOURCE] });

  test("while another project's files load, the project just left shows no file rows", async ({
    page,
  }) => {
    const env = await deskEnv();
    const left = env.projects.statistics;
    const next = env.projects.diabetes;
    await login(page, env);
    await page.goto(
      `${env.baseUrl}#/projects/${encodeURIComponent(left)}/chats/${env.conversations.survey.id}/files`,
    );
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, env.files.csv)).toBeVisible();

    // The next project's listing is held where it is: the tree must wait for
    // it the way a direct visit does.
    const held: Route[] = [];
    const listPath = `/api/projects/${encodeURIComponent(next)}/files`;
    await page.route(
      (candidate) => candidate.pathname === listPath && candidate.search === "?path=",
      (route) => holdFirst(route, held),
    );

    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const nextRow = sidebar.locator('[class*="projectRow"]', { hasText: next });
    await nextRow.getByRole("button", { name: "Expand project" }).click();
    await sidebar
      .getByRole("link", { name: env.conversations.stopTarget.title, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`chats/${env.conversations.stopTarget.id}$`));

    // The header names the new conversation; the tree shows the new project's
    // wait, not the project just left's rows.
    await expect(page.locator("header h1")).not.toHaveText(env.conversations.survey.title);
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
    await expect(fileRow(page, env.files.csv)).toHaveCount(0);
    await expect(fileRow(page, env.files.markdown)).toHaveCount(0);

    for (const route of held) await route.continue();
    // The next project's own answer: its directory is empty.
    await expect(page.getByText("No files in this project yet.")).toBeVisible();
    await expect(fileRow(page, env.files.csv)).toHaveCount(0);
  });

  // The Files browser is keyed by the project on every route that holds it,
  // the New chat page included: the address can move between two projects'
  // New chat pages while the panel stays mounted.

  test("while another project's files load on the New chat page, the project just left shows no file rows", async ({
    page,
  }) => {
    const env = await deskEnv();
    const left = env.projects.statistics;
    const next = env.projects.diabetes;
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(left)}/new-chat`);
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, env.files.csv)).toBeVisible();

    // Hold every listing request of the next project — however many the
    // switch's invalidation fires — so the tree can only wait, the way it
    // does on a direct visit.
    const held: Route[] = [];
    const listPath = `/api/projects/${encodeURIComponent(next)}/files`;
    await page.route(
      (candidate) => candidate.pathname === listPath && candidate.search === "?path=",
      (route) => {
        held.push(route);
      },
    );

    // The address moves to the other project's New chat page.
    await page.evaluate(
      (hash) => {
        location.hash = hash;
      },
      `#/projects/${encodeURIComponent(next)}/new-chat`,
    );
    await expect(page.locator("header h1")).toHaveText("New conversation");
    await expect(fileRow(page, env.files.csv)).toHaveCount(0);
    await expect(fileRow(page, env.files.markdown)).toHaveCount(0);
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();

    for (const route of held) await route.continue();
    // The next project's own answer: its directory is empty.
    await expect(page.getByText("No files in this project yet.")).toBeVisible();
    await expect(fileRow(page, env.files.csv)).toHaveCount(0);
  });

  test("when another project's file listing fails, the tree shows the failure, not the project just left", async ({
    page,
  }) => {
    const env = await deskEnv();
    const left = env.projects.statistics;
    const next = env.projects.diabetes;
    await login(page, env);
    await page.goto(
      `${env.baseUrl}#/projects/${encodeURIComponent(left)}/chats/${env.conversations.survey.id}/files`,
    );
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, env.files.csv)).toBeVisible();

    const listPath = `/api/projects/${encodeURIComponent(next)}/files`;
    await page.route(
      (candidate) => candidate.pathname === listPath && candidate.search === "?path=",
      (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "internal", message: "listing failed on purpose" }),
        }),
    );

    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const nextRow = sidebar.locator('[class*="projectRow"]', { hasText: next });
    await nextRow.getByRole("button", { name: "Expand project" }).click();
    await sidebar
      .getByRole("link", { name: env.conversations.stopTarget.title, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`chats/${env.conversations.stopTarget.id}$`));

    // What a direct visit shows: the listing's error sentence, no rows of the
    // project just left.
    await expect(page.getByText("listing failed on purpose")).toBeVisible();
    await expect(fileRow(page, env.files.csv)).toHaveCount(0);
    await expect(fileRow(page, env.files.markdown)).toHaveCount(0);
  });
});

// The New chat page's open preview is stored with the page it was opened on
// and counts only there, for that visit: an arrival at any New chat page —
// from the sidebar, or through the browser's history — shows the project's
// file tree, never a file of the page just left.
test.describe("a New chat page's stored preview", () => {
  test("a preview opened on one project's New chat page is not open on the next New chat page", async ({
    page,
  }) => {
    const env = await deskEnv();
    const left = "Nc preview L";
    const right = "Nc preview R";
    for (const [project, text] of [
      [left, "The notes of the left project."],
      [right, "The notes of the right project."],
    ] as const) {
      const created = await page.request.post(`${env.baseUrl}api/projects`, {
        headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
        data: { name: project },
      });
      if (!created.ok() && created.status() !== 409) {
        throw new Error(`creating ${project} failed: ${created.status()}`);
      }
      await writeFile(join(env.dirOf("demo", project), "notes.md"), `${text}\n`, "utf8");
    }

    const box = page.locator('[class*="previewBox"]');
    const hashOf = (project: string): string =>
      `#/projects/${encodeURIComponent(project)}/new-chat`;

    await login(page, env);
    await page.goto(`${env.baseUrl}${hashOf(left)}`);
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, "notes.md")).toBeVisible();
    await openFile(page, "notes.md");
    await expect(box).toBeVisible();
    await expect(box.locator('[class*="previewBody"]')).toContainText(
      "The notes of the left project.",
    );

    // Through the sidebar and the other project's New chat link: its own tree,
    // and no preview of the project just left.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: right, exact: true }).click();
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page.locator("header h1")).toHaveText("New conversation");
    await expect(fileRow(page, "notes.md")).toBeVisible();
    await expect(box).toHaveCount(0);

    // Through the browser's history, the same both ways: no arrival at a New
    // chat page finds a preview waiting, and a preview opened there stays.
    await page.evaluate((hash) => {
      location.hash = hash;
    }, hashOf(left));
    await expect(fileRow(page, "notes.md")).toBeVisible();
    await expect(box).toHaveCount(0);
    await page.evaluate((hash) => {
      location.hash = hash;
    }, hashOf(right));
    await expect(fileRow(page, "notes.md")).toBeVisible();
    await expect(box).toHaveCount(0);

    await openFile(page, "notes.md");
    await expect(box).toBeVisible();
    await expect(box.locator('[class*="previewBody"]')).toContainText(
      "The notes of the right project.",
    );
  });
});
