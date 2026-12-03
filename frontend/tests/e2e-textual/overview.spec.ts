import { type Page, type Locator } from "@playwright/test";
import { type DeskEnv, deskEnv } from "./fixtures";
import { apiGet, control, expect, login, sendDraft, test } from "./helpers";

/**
 * One conversation with a turn that has room to leave the page. The project is
 * created through the page; the first send opens the conversation, and the
 * watched turn is its scripted second send: the mock's control can only
 * script a session that already exists (its `script` answers "unknown
 * session" otherwise, and pre-creating the client's own session id makes the
 * first send's create fail), and a first send generates its session id in the
 * browser. Returns the conversation's id.
 */
async function openConversationWithLongTurn(
  page: Page,
  env: DeskEnv,
  projectName: string,
): Promise<string> {
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill(projectName);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(new RegExp(`#/projects/${encodeURIComponent(projectName)}$`));

  await page.getByRole("link", { name: "New chat" }).click();
  await expect(page.getByText("Connected").first()).toBeVisible();
  await sendDraft(page, "Start the log");
  const chatUrl = new RegExp(
    `#/projects/${encodeURIComponent(projectName)}/chats/(ses_[A-Za-z0-9]{8,64})$`,
  );
  await expect(page).toHaveURL(chatUrl);
  const chatId = page.url().match(chatUrl)?.[1] ?? "";
  await waitForIdle(env, projectName, chatId);

  // A turn with room: several seconds of tool work before the reply.
  await control(env.mocks.demo, "script", {
    sessionId: chatId,
    steps: [
      { type: "tool", name: "read", durationMs: 8_000 },
      { type: "text", text: "The slow pass finished." },
    ],
  });
  await sendDraft(page, "Run the slow pass");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  return chatId;
}

/** Polls the conversation through the API until its state is idle. */
async function waitForIdle(env: DeskEnv, projectName: string, chatId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await apiGet(
          env,
          env.tokens.demo,
          `projects/${encodeURIComponent(projectName)}/conversations/${chatId}`,
        );
        const body = (await response.json()) as { state?: string };
        return body.state;
      },
      // The scripted turn lasts longer than the suite's expect timeout.
      { timeout: 30_000 },
    )
    .toBe("idle");
}

/** The overview's one conversation link. */
function overviewLink(page: Page): Locator {
  return page.locator('[class*="list"] a[href*="/chats/"]');
}

test.describe("the project overview", () => {
  test("lists the conversations of the project", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
    // The content heading shares its text with the header's crumb heading.
    await expect(page.locator('h1[class*="name"]')).toHaveText("Diabetes research");
    // Scoped to the list: the sidebar's expanded project holds chat links too.
    const list = page.locator('[class*="list"]');
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(8);
    await expect(page.getByText("8 conversations")).toBeVisible();
    await expect(
      page.getByRole("link", { name: new RegExp(env.conversations.glucose.title) }),
    ).toBeVisible();
  });

  test("a running conversation says Running in the list", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
    const row = page
      .locator('[class*="list"] a[href*="/chats/"]', {
        hasText: env.conversations.running.title,
      })
      .locator("xpath=..");
    await expect(row).toContainText("Running");
  });

  test("the search filters the list", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
    const search = page.getByLabel("Search conversations");
    const list = page.locator('[class*="list"]');
    // A term that matches exactly one title ("Glucose log review"; the seeded
    // long title also contains "glucose", so the term must not match it).
    await search.fill("log review");
    const rows = list.locator('a[href*="/chats/"]');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(env.conversations.glucose.title);
    await search.fill("nothing-matches-this");
    await expect(page.getByText("No matching conversations.")).toBeVisible();
    await search.fill("");
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(8);
  });

  test("a conversation started from the overview is listed after its first turn", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const env = await deskEnv();
    await login(page, env);
    // A project of its own, so every count below is this conversation's alone.
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Harbor mapping");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(/#\/projects\/Harbor%20mapping$/);
    await expect(page.getByText("No conversations yet.")).toBeVisible();

    // The first send from New chat on its overview.
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page.getByText("Connected").first()).toBeVisible();
    await sendDraft(page, "Map the shoreline");
    await expect(page).toHaveURL(/#\/projects\/Harbor%20mapping\/chats\/ses_[A-Za-z0-9]{8,64}$/);
    await expect(page.getByText("Mock reply from the scripted turn.")).toBeVisible({
      timeout: 15_000,
    });
    // The turn has ended when the Stop control is gone.
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();

    // Clicking the project's name opens its overview, and the page holds the
    // conversation without a reload.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: "Harbor mapping" }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText("Harbor mapping");
    const row = sidebar.locator('[class*="projectRow"]', { hasText: "Harbor mapping" });
    await expect(row).toContainText("1");
    await expect(page.getByText("1 conversation")).toBeVisible();
    const list = page.locator('[class*="list"]');
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(1);

    // The sidebar's expanded project lists the conversation too. The project
    // of the open page renders expanded (the sidebar's rule for the active
    // project), so the toggle first closes it; the second click is the one
    // labelled "Expand project".
    await row.getByRole("button").click();
    await expect(row.getByRole("button")).toHaveAttribute("aria-expanded", "false");
    await row.getByRole("button", { name: "Expand project" }).click();
    await expect(sidebar.locator('a[href*="/chats/"]')).toHaveCount(1);
  });

  // The two tests below walk the finding's sequence: a turn is running, the
  // user is on a page away from the conversation's project when it ends, and
  // the project's lists must hold the turn's end without a reload. Each one
  // visits the project's overview once while the turn runs, because that is
  // the read a turn's end has to refresh — a list never fetched during the
  // turn holds nothing stale to catch.

  test("a turn that ends on Home still refreshes the project's lists", async ({ page }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    await login(page, env);
    const project = "Tide tables";
    const chatId = await openConversationWithLongTurn(page, env, project);

    // The overview reads the list while the turn runs.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const row = sidebar.locator('[class*="projectRow"]', { hasText: project });
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(overviewLink(page)).toHaveCount(1);
    await expect(overviewLink(page)).toContainText("Running");

    // Home while the turn runs; the turn ends there.
    await sidebar.getByRole("link", { name: "OpenCode Desk" }).click();
    await expect(page).toHaveURL(/#\/$/);
    await waitForIdle(env, project, chatId);

    // Back to the project: the count and the overview's list hold the turn's
    // end without a reload.
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(row).toContainText("1");
    await expect(overviewLink(page)).toHaveCount(1);
    await expect(overviewLink(page)).toContainText("Idle");
    await expect(overviewLink(page)).not.toContainText("Running");
  });

  test("a turn that ends on another project's overview still refreshes the project's lists", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    await login(page, env);
    const project = "Reef notes";
    const other = env.projects.statistics;
    const chatId = await openConversationWithLongTurn(page, env, project);

    // The project's overview reads the list while the turn runs.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const row = sidebar.locator('[class*="projectRow"]', { hasText: project });
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(overviewLink(page)).toHaveCount(1);
    await expect(overviewLink(page)).toContainText("Running");

    // Another project's overview while the turn runs; the turn ends there.
    await sidebar.getByRole("link", { name: other }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(other);
    await waitForIdle(env, project, chatId);

    // Back to the conversation's project: its list holds the turn's end.
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(row).toContainText("1");
    await expect(overviewLink(page)).toHaveCount(1);
    await expect(overviewLink(page)).toContainText("Idle");
    await expect(overviewLink(page)).not.toContainText("Running");
  });
});
