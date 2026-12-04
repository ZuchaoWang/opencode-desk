import type { Route } from "@playwright/test";
import { deskEnv } from "../fixtures";
import {
  apiGet,
  composer,
  control,
  expect,
  login,
  openConversation,
  sendDraft,
  test,
} from "../helpers";

// The return rules on the 390×844 viewport: drafts survive Home and the Files
// tab (R1), a first send in flight leaves the user on Home (R2), and a title
// given while a conversation is closed is in its header (R3).

/**
 * Holds only the first POST a route pattern matches; later requests pass
 * through, so a request fired after the release never hangs the page.
 */
function holdFirstPost(route: Route, held: Route[]): void {
  if (route.request().method() !== "POST") {
    void route.continue();
    return;
  }
  if (held.length === 0) held.push(route);
  else void route.continue();
}

test.describe("when the user comes back on mobile", () => {
  // R1 — a draft belongs where it was typed.

  test("an unsent message stays in its conversation across Home and back", async ({ page }) => {
    const env = await deskEnv();
    const a = env.conversations.streamer;
    const draft = "A mobile draft kept across Home";
    await login(page, env);
    await openConversation(page, env, a.project, a.id);
    await composer(page).fill(draft);

    await page.getByRole("link", { name: "Home" }).click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();

    // Back through the project's overview row.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: a.project }).click();
    await page.locator('[class*="list"] a[href*="/chats/"]', { hasText: a.title }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${a.id}$`));
    await expect(composer(page)).toHaveValue(draft);
  });

  test("an unsent message stays in its conversation across the Files tab and back", async ({
    page,
  }) => {
    const env = await deskEnv();
    const a = env.conversations.streamer;
    const draft = "A mobile draft kept across a tab switch";
    await login(page, env);
    await openConversation(page, env, a.project, a.id);
    await composer(page).fill(draft);

    const nav = page.getByRole("navigation", { name: "Conversation views" });
    await nav.getByRole("link", { name: "Files" }).click();
    await expect(page).toHaveURL(/\/files$/);

    await nav.getByRole("link", { name: "Chat" }).click();
    await expect(composer(page)).toHaveValue(draft);
  });

  // R2 — a first send takes the user along only while they stay.

  test("a first send answered after the user went Home leaves the page on Home", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/default/new-chat`);
    await expect(page.getByRole("heading", { name: "New conversation" })).toBeVisible();

    // `default`'s conversation count before the send.
    const listedBefore = await apiGet(env, env.tokens.demo, "projects/default/conversations");
    const beforeBody = (await listedBefore.json()) as { conversations?: unknown[] };
    const before = beforeBody.conversations?.length ?? 0;

    const held: Route[] = [];
    await page.route("**/api/projects/default/conversations", (route) =>
      holdFirstPost(route, held),
    );

    await sendDraft(page, "A message sent from a page left behind on mobile");
    await expect.poll(() => held.length).toBe(1);

    await page.getByRole("link", { name: "Home" }).click();
    await expect(page).toHaveURL(/#\/$/);

    for (const route of held) await route.continue();

    // The send was accepted while the user was on Home: the conversation is
    // listed now.
    await expect
      .poll(
        async () => {
          const response = await apiGet(env, env.tokens.demo, "projects/default/conversations");
          const body = (await response.json()) as { conversations?: unknown[] };
          return body.conversations?.length ?? 0;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(before);

    // The page stays Home.
    await page.waitForTimeout(1000);
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
  });

  // R3 — a conversation is read again each time it is opened.

  test("a title given while a conversation is closed is in its header", async ({ page }) => {
    const env = await deskEnv();
    const a = env.conversations.math;
    const renamed = "Renamed while closed kappa";
    await login(page, env);
    // A opened once, so the page holds an answer for it.
    await openConversation(page, env, a.project, a.id);

    // The stream's first event for a conversation primes the header's summary
    // store, and that first event is treated as a turn end: it would refresh
    // the page's cached answer. Naming A while it is open delivers that first
    // event here, deterministically, so the rename below while A is closed is
    // judged as a pure title change and the page keeps the answer it held —
    // exactly the situation this rule is about.
    const preluded = "A renamed while open";
    await control(env.mocks.demo, "renameSession", { id: a.id, title: preluded });
    await expect(page.getByRole("heading", { name: preluded })).toBeVisible({ timeout: 15_000 });

    // Home while the conversation is closed; the title changes there.
    await page.getByRole("link", { name: "Home" }).click();
    await expect(page).toHaveURL(/#\/$/);
    await control(env.mocks.demo, "renameSession", { id: a.id, title: renamed });

    try {
      const sidebar = page.getByRole("complementary", { name: "Projects" });
      await sidebar.getByRole("link", { name: a.project }).click();
      const row = page.locator('[class*="list"] a[href*="/chats/"]', { hasText: renamed });
      await expect(row).toBeVisible();
      await row.click();
      await expect(page).toHaveURL(new RegExp(`chats/${a.id}$`));
      const heading = page.locator('h1[class*="heading"]');
      // The page has swapped to A before the sampling starts: the header no
      // longer shows the project page's title.
      await expect(heading).not.toHaveText(a.project);
      // Single reads over the first three seconds: the header carries the new
      // title from the first moment and never falls back to the one the page
      // held before the rename.
      const samples: string[] = [];
      for (let index = 0; index < 16; index += 1) {
        samples.push((await heading.textContent()) ?? "");
        await page.waitForTimeout(200);
      }
      for (const [index, sample] of samples.entries()) {
        expect(sample, `header sample ${index}`).toBe(renamed);
      }
    } finally {
      await control(env.mocks.demo, "renameSession", { id: a.id, title: a.title });
    }
  });
});
