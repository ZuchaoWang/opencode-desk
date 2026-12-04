import type { Route } from "@playwright/test";
import { deskEnv } from "./fixtures";
import {
  CONSOLE_RESOURCE,
  composer,
  expect,
  fileRow,
  login,
  openConversation,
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
