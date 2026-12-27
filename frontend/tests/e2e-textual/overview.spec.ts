import { mkdir, rename, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page, Route } from "@playwright/test";
import { type DeskEnv, deskEnv } from "./fixtures";
import {
  apiGet,
  CONSOLE_RESOURCE,
  composer,
  control,
  expect,
  login,
  sendDraft,
  test,
} from "./helpers";

/**
 * One conversation with a turn that ends only when the test stops it. The
 * project is created through the page; the first send opens the conversation,
 * and the watched turn is its second send: the mock's control can only script
 * or hang a session that already exists (its answers are "unknown session"
 * otherwise, and pre-creating the client's own session id makes the first
 * send's create fail), and a first send generates its session id in the
 * browser. The watched turn hangs (`setBehavior` "hang"), so its length is
 * the caller's; the caller ends it through the Stop route. Returns the
 * conversation's id.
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

  // The read of the watched turn must land in a fresh cache entry: a list
  // answer from the first turn lives five seconds past its fill on the
  // backend, so the second send waits that lifetime out before it starts.
  // Without this wait, expiry — not the defect — could decide the outcome.
  await new Promise((resolve) => setTimeout(resolve, 5_500));

  // A turn with room: it runs until the caller stops it.
  await control(env.mocks.demo, "setBehavior", { sessionId: chatId, behavior: "hang" });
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

/** Stops the running turn through the same route the Stop button takes. */
async function stopViaApi(
  env: DeskEnv,
  project: string,
  chatId: string,
  page: Page,
): Promise<void> {
  const response = await page.request.post(
    `${env.baseUrl}api/projects/${encodeURIComponent(project)}/conversations/${chatId}/stop`,
    { headers: { authorization: `Bearer ${env.tokens.demo}` } },
  );
  if (!response.ok()) throw new Error(`stopping ${chatId} failed: ${response.status()}`);
}

/**
 * Creates a project through the page and starts its one conversation with a
 * first send whose turn ends on its own. Leaves the browser on the project's
 * overview with the conversation's row awaited, and returns the chat id.
 */
async function createProjectWithConversation(page: Page, project: string): Promise<string> {
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill(project);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(new RegExp(`#/projects/${encodeURIComponent(project)}$`));

  await page.getByRole("link", { name: "New chat" }).click();
  await expect(page.getByText("Connected").first()).toBeVisible();
  await sendDraft(page, "Start the log");
  const chatUrl = new RegExp(
    `#/projects/${encodeURIComponent(project)}/chats/(ses_[A-Za-z0-9]{8,64})$`,
  );
  await expect(page).toHaveURL(chatUrl);
  const chatId = page.url().match(chatUrl)?.[1] ?? "";
  await expect(page.getByText("Mock reply from the scripted turn.")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();

  const sidebar = page.getByRole("complementary", { name: "Projects" });
  await sidebar.getByRole("link", { name: project }).click();
  await expect(page.locator('h1[class*="name"]')).toHaveText(project);
  await expect(page.locator('[class*="list"] a[href*="/chats/"]')).toHaveCount(1);
  return chatId;
}

/**
 * Holds only the first request a route pattern matches; later ones pass
 * through, so a refetch fired after the release never hangs the page.
 */
function holdFirst(route: Route, held: Route[]): void {
  if (held.length === 0) held.push(route);
  else void route.continue();
}

test.describe("the project overview", () => {
  test("archiving and restoring refresh both lists without closing an open chat", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    const project = "Archive checks";
    const id = await createProjectWithConversation(page, project);
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const link = sidebar.locator(`a[href$="/chats/${id}"]`);
    await expect(link).toBeVisible();
    await control(env.mocks.demo, "archiveSession", { id });
    await expect(link).toHaveCount(0);
    await expect(page.getByText("No conversations yet.")).toBeVisible();
    await control(env.mocks.demo, "unarchiveSession", { id });
    await expect(link).toBeVisible();
    await expect(page.getByText("1 conversation")).toBeVisible();
    await overviewLink(page).click();
    const reply = page.getByText("Mock reply from the scripted turn.");
    await expect(reply).toBeVisible();
    await control(env.mocks.demo, "archiveSession", { id });
    await expect(link).toHaveCount(0);
    await expect(reply).toBeVisible();
    await page.reload();
    await expect(reply).toBeVisible();
    await expect(link).toHaveCount(0);
  });

  test("lists the conversations of the project", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
    // The content heading shares its text with the header's crumb heading.
    await expect(page.locator('h1[class*="name"]')).toHaveText("Diabetes research");
    // Scoped to the list: the sidebar's expanded project holds chat links too.
    const list = page.locator('[class*="list"]');
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(21);
    await expect(page.getByText("21 conversations")).toBeVisible();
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
    await expect(list.locator('a[href*="/chats/"]')).toHaveCount(21);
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
  // visits the project's overview once while the turn runs — that read is
  // what fills the backend's list cache with the running state, and it is
  // the read a turn's end has to refresh.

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

    // Home while the turn runs; it is stopped from there, through the same
    // route the Stop button takes.
    await sidebar.getByRole("link", { name: "OpenCode Desk" }).click();
    await expect(page).toHaveURL(/#\/$/);
    await stopViaApi(env, project, chatId, page);
    // An interrupted turn ends idle: the row shows the state, not the outcome.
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

    // Another project's overview while the turn runs; the turn is stopped
    // from there.
    await sidebar.getByRole("link", { name: other }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(other);
    await stopViaApi(env, project, chatId, page);
    await waitForIdle(env, project, chatId);

    // Back to the conversation's project: its list holds the turn's end.
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(row).toContainText("1");
    await expect(overviewLink(page)).toHaveCount(1);
    await expect(overviewLink(page)).toContainText("Idle");
    await expect(overviewLink(page)).not.toContainText("Running");
  });

  // The finding the other way round: the page holds a list answer from
  // before the send (a send on an existing conversation invalidates nothing
  // in the browser), so a turn that starts while the user is away must still
  // reach the overview when it is shown.

  test("the overview shows a listed conversation as Running while its new turn runs", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    await login(page, env);
    const project = "Kelp survey";
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill(project);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(new RegExp(`#/projects/${encodeURIComponent(project)}$`));
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page.getByText("Connected").first()).toBeVisible();
    await sendDraft(page, "Chart the kelp");
    const chatUrl = new RegExp(
      `#/projects/${encodeURIComponent(project)}/chats/(ses_[A-Za-z0-9]{8,64})$`,
    );
    await expect(page).toHaveURL(chatUrl);
    const chatId = page.url().match(chatUrl)?.[1] ?? "";
    // The first turn ends on its own.
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();

    // The overview holds the ended state.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(overviewLink(page)).toContainText("Idle");

    // Back into the conversation; the next turn hangs until stopped.
    await overviewLink(page).click();
    await expect(composer(page)).toBeVisible();
    await control(env.mocks.demo, "setBehavior", { sessionId: chatId, behavior: "hang" });
    await sendDraft(page, "Run the long pass");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // On the overview again, while the turn still runs: the row must say
    // Running — the answer the page cached before the send is stale now.
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(overviewLink(page)).toContainText("Running");
  });

  // The real server names a conversation during its turn; the mock stands in
  // with its rename control. The watched turn is scripted long enough that
  // the overview is read into the backend's cache mid-turn (the read whose
  // answer must not outlive the turn) and the turn still ends within the
  // cache's five seconds of that read.

  test("a title the server gives during a turn reaches the project's lists", async ({ page }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    await login(page, env);
    const project = "Tern counts";
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill(project);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(new RegExp(`#/projects/${encodeURIComponent(project)}$`));
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page.getByText("Connected").first()).toBeVisible();
    await sendDraft(page, "Count the terns");
    const chatUrl = new RegExp(
      `#/projects/${encodeURIComponent(project)}/chats/(ses_[A-Za-z0-9]{8,64})$`,
    );
    await expect(page).toHaveURL(chatUrl);
    const chatId = page.url().match(chatUrl)?.[1] ?? "";
    await waitForIdle(env, project, chatId);

    await control(env.mocks.demo, "script", {
      sessionId: chatId,
      steps: [
        { type: "tool", name: "read", durationMs: 4_000 },
        { type: "text", text: "Counted." },
      ],
    });
    await sendDraft(page, "Run the count");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // The overview reads the list while the turn runs.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(overviewLink(page)).toContainText("Running");

    // Back into the conversation; the server names it while the turn runs.
    await overviewLink(page).click();
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await control(env.mocks.demo, "renameSession", { id: chatId, title: "Seven eights table" });
    await waitForIdle(env, project, chatId);

    // The new title must be in both lists without a reload: the sidebar's
    // expanded list (the overview renders its project expanded) and the
    // overview's row.
    await sidebar.getByRole("link", { name: project }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(project);
    await expect(sidebar.locator('a[href*="/chats/"]')).toHaveCount(1);
    await expect(sidebar.locator('a[href*="/chats/"]')).toContainText("Seven eights table");
    await expect(overviewLink(page)).toHaveCount(1);
    await expect(overviewLink(page)).toContainText("Seven eights table");
    await expect(overviewLink(page)).toContainText("Idle");
    await expect(overviewLink(page)).not.toContainText("New conversation");
  });

  // The fifth acceptance call's finding: switching from another project's
  // overview to one whose entry cannot be opened left the previous project's
  // row on the page, under `default`'s name and address, while both of
  // `default`'s requests answered 404.

  test.describe("the overview of a project whose entry cannot be opened", () => {
    // The test provokes the two 404s; Chromium logs each of them.
    test.use({ allowedConsole: [CONSOLE_RESOURCE] });

    test("shows no conversation of the project just left", async ({ page }) => {
      test.setTimeout(90_000);
      const env = await deskEnv();
      await login(page, env);
      const project = "Lantern bay";
      const chatId = await createProjectWithConversation(page, project);

      // The count the listing holds for `default` — earlier specs of the
      // suite may have left a conversation in it. The page must show this
      // listing's count, never the project just left's.
      const sidebar = page.getByRole("complementary", { name: "Projects" });
      const defaultRow = sidebar.locator('[class*="projectRow"]', { hasText: "default" });
      const listedCount = (
        (await defaultRow.locator('[class*="count"]').textContent()) ?? ""
      ).trim();

      // `default`'s entry cannot be opened: its directory is replaced by a link
      // to an empty directory outside the workspace, restored in the finally.
      const workspace = join(env.workDir, "home/user-01/workspace");
      await mkdir(join(env.workDir, "empty-target"), { recursive: true });
      await rename(join(workspace, "default"), join(env.workDir, "default.real"));
      let linked = false;
      try {
        await symlink(join(env.workDir, "empty-target"), join(workspace, "default"));
        linked = true;

        const detail = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/projects/default",
        );
        const convs = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/projects/default/conversations",
        );
        await sidebar.getByRole("link", { name: "default", exact: true }).click();
        expect((await detail).status()).toBe(404);
        expect((await convs).status()).toBe(404);

        // What a direct visit shows: the heading, the listing's count, the
        // empty list (the list request failed, so the page shows the sentence
        // a direct visit shows), and no row of the project just left — none
        // of it appearing later either.
        await expect(page.locator('h1[class*="name"]')).toHaveText("default");
        await expect(page.getByText(`${listedCount} conversations`, { exact: true })).toBeVisible();
        await expect(page.getByText("No conversations yet.", { exact: true })).toBeVisible();
        const stale = page.locator(`a[href*="/projects/default/chats/${chatId}"]`);
        await expect(stale).toHaveCount(0);
        await page.waitForTimeout(6_000);
        await expect(stale).toHaveCount(0);
        await expect(page.locator('[class*="list"] a[href*="/chats/"]')).toHaveCount(0);
      } finally {
        if (linked) await unlink(join(workspace, "default"));
        await rename(join(env.workDir, "default.real"), join(workspace, "default"));
      }
    });
  });

  test("while another project's overview loads, the project just left shows no rows", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    await login(page, env);
    const project = "Reef marks";
    await createProjectWithConversation(page, project);

    // The count the listing holds for `default` — earlier specs of the suite
    // may have left a conversation in it. The page must show this listing's
    // count while the requests are held, never the project just left's.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const defaultRow = sidebar.locator('[class*="projectRow"]', { hasText: "default" });
    const listedCount = ((await defaultRow.locator('[class*="count"]').textContent()) ?? "").trim();

    // Hold both of `default`'s answers where they are: one held request per
    // endpoint, later matches (a refetch) pass through.
    const heldDetail: Route[] = [];
    const heldList: Route[] = [];
    await page.route("**/api/projects/default", (route) => holdFirst(route, heldDetail));
    await page.route("**/api/projects/default/conversations", (route) =>
      holdFirst(route, heldList),
    );
    await sidebar.getByRole("link", { name: "default", exact: true }).click();

    // While the requests are held, the page shows `default`'s own wait: the
    // listing's count, and no row of the project just left.
    await expect(page.locator('h1[class*="name"]')).toHaveText("default");
    await expect(page.getByText(`${listedCount} conversations`, { exact: true })).toBeVisible();
    await expect(page.locator('[class*="list"] a[href*="/chats/"]')).toHaveCount(0);

    for (const route of [...heldDetail, ...heldList]) await route.continue();
    // Released: the list holds `default`'s own answer — rows of its own or
    // the empty sentence — and never a row of the project just left.
    await expect(
      page
        .locator('[class*="list"] a[href*="/chats/"]')
        .or(page.getByText("No conversations yet.", { exact: true })),
    ).toBeVisible();
    await expect(
      page.locator('[class*="list"] a[href*="/chats/"]:not([href*="/projects/default/chats/"])'),
    ).toHaveCount(0);
  });
});
