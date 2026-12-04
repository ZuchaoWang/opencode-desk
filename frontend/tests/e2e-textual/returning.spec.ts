import type { Page, Route } from "@playwright/test";
import { deskEnv } from "./fixtures";
import { composer, control, expect, login, openConversation, sendDraft, test } from "./helpers";

// What a conversation shows when the user comes back to it: the rules for
// drafts (R1), for a first send's navigation (R2), for re-reading a
// conversation on each open (R3), and for clearing only the sent text (R4).
// The covers-same-rules mobile specs live under mobile/returning.spec.ts.

const WORDS = Array.from({ length: 120 }, (_, index) => `w${String(index + 1).padStart(3, "0")}`);
const SCRIPT_TEXT = WORDS.join(" ");

/**
 * The text of the page's last agent reply, whitespace normalized — one
 * single read, so nothing auto-waits for the reply to heal. The reply's
 * markdown block only: the node also carries the avatar and the sender line.
 */
async function replyText(page: Page): Promise<string> {
  return page
    .locator('[class*="agentMessage"]')
    .last()
    .locator('[class*="markdown"]')
    .last()
    .evaluate((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim());
}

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

test.describe("when the user comes back to a conversation", () => {
  // R1 — a draft belongs where it was typed.

  test("an unsent message stays in its conversation when the user switches away and back", async ({
    page,
  }) => {
    const env = await deskEnv();
    const a = env.conversations.glucose;
    const b = env.conversations.toolrun;
    const draft = "A draft that stays with its conversation";
    await login(page, env);
    await openConversation(page, env, a.project, a.id);
    await composer(page).fill(draft);

    // Another conversation opens empty and with its own transcript.
    await openConversation(page, env, b.project, b.id);
    await expect(page.getByRole("heading", { name: b.title })).toBeVisible();
    await expect(composer(page)).toHaveValue("");
    await expect(page.getByText(`Start ${a.id}.`)).toHaveCount(0);

    // Back on A the draft is in A's composer, with A's transcript.
    await openConversation(page, env, a.project, a.id);
    await expect(page.getByRole("heading", { name: a.title })).toBeVisible();
    await expect(composer(page)).toHaveValue(draft);
    await expect(page.getByText(`Start ${a.id}.`).first()).toBeVisible();
  });

  test("a New chat draft stays on its project's page", async ({ page }) => {
    const env = await deskEnv();
    const draft = "A draft that stays on this New chat page";
    await login(page, env);
    await page.goto(
      `${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}/new-chat`,
    );
    await expect(page.getByRole("heading", { name: "New conversation" })).toBeVisible();
    await composer(page).fill(draft);

    // Another project's New chat page opens empty.
    await page.goto(
      `${env.baseUrl}#/projects/${encodeURIComponent(env.projects.statistics)}/new-chat`,
    );
    await expect(page.getByRole("heading", { name: "New conversation" })).toBeVisible();
    await expect(composer(page)).toHaveValue("");

    // Back on the first project's page the draft is there.
    await page.goto(
      `${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}/new-chat`,
    );
    await expect(composer(page)).toHaveValue(draft);
  });

  // R2 — a first send takes the user along only while they stay.

  test("a first send answered after the user left does not take them back", async ({ page }) => {
    const env = await deskEnv();
    const a = env.conversations.glucose;
    await login(page, env);
    await page.goto(`${env.baseUrl}#/projects/default/new-chat`);
    await expect(page.getByRole("heading", { name: "New conversation" })).toBeVisible();

    const held: Route[] = [];
    await page.route("**/api/projects/default/conversations", (route) =>
      holdFirstPost(route, held),
    );

    await sendDraft(page, "A message sent from a page the user then leaves");
    await expect.poll(() => held.length).toBe(1);

    // While the POST is held, the user opens conversation A.
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await sidebar.getByRole("link", { name: env.projects.diabetes }).click();
    await expect(page.locator('h1[class*="name"]')).toHaveText(env.projects.diabetes);
    await page.locator('[class*="list"] a[href*="/chats/"]', { hasText: a.title }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${a.id}$`));
    await expect(page.getByRole("heading", { name: a.title })).toBeVisible();

    // `default`'s listed conversations before the release, so the new one can
    // be told apart afterwards. The expanded list may answer from the page's
    // cache, so the read settles when two reads agree.
    const row = sidebar.locator('[class*="projectRow"]', { hasText: "default" });
    await row.getByRole("button", { name: "Expand project" }).click();
    const listedChats = sidebar.locator('a[href*="/projects/default/chats/"]');
    let before: string[] = [];
    await expect
      .poll(async () => {
        const hrefs = await listedChats.evaluateAll((links) =>
          links.map((link) => link.getAttribute("href") ?? ""),
        );
        const settled =
          hrefs.length === before.length && hrefs.every((href, index) => href === before[index]);
        before = hrefs;
        return settled;
      })
      .toBe(true);

    for (const route of held) await route.continue();

    // The send was accepted: the new conversation is listed.
    await expect
      .poll(async () => {
        const hrefs = await listedChats.evaluateAll((links) =>
          links.map((link) => link.getAttribute("href") ?? ""),
        );
        return hrefs.length === before.length + 1 && hrefs.some((href) => !before.includes(href));
      })
      .toBe(true);

    // The page the user is on stays A.
    await page.waitForTimeout(1000);
    await expect(page).toHaveURL(new RegExp(`chats/${a.id}$`));
    await expect(page.getByRole("heading", { name: a.title })).toBeVisible();
  });

  // R3 — a conversation is read again each time it is opened.

  test("a title given while a conversation is closed is in its header when it is opened", async ({
    page,
  }) => {
    const env = await deskEnv();
    const a = env.conversations.math;
    const b = env.conversations.toolrun;
    const renamed = "Renamed while closed iota";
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

    await openConversation(page, env, b.project, b.id);

    // The rename reaches the lists while the conversation is closed.
    await control(env.mocks.demo, "renameSession", { id: a.id, title: renamed });
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    const link = sidebar.locator('a[href*="/chats/"]', { hasText: renamed });
    await expect(link).toBeVisible();

    try {
      await link.click();
      await expect(page).toHaveURL(new RegExp(`chats/${a.id}$`));
      const heading = page.locator('h1[class*="heading"]');
      // The page has swapped to A before the sampling starts.
      await expect(heading).not.toHaveText(b.title);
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

  test("returning during a turn keeps the reply the page held", async ({ page }) => {
    test.setTimeout(90_000);
    const env = await deskEnv();
    const a = env.conversations.streamer;
    const b = env.conversations.toolrun;
    await login(page, env);
    await openConversation(page, env, a.project, a.id);

    // A reply streamed slowly enough that the turn outlives the visit to B.
    await control(env.mocks.demo, "script", {
      sessionId: a.id,
      steps: [{ type: "text", text: SCRIPT_TEXT, chunkSize: 10, delayMs: 250 }],
    });
    await sendDraft(page, "Start the long reply");
    await expect(page.locator('[class*="agentMessage"]').last()).toContainText("w020", {
      timeout: 20_000,
    });
    const before = await replyText(page);
    expect(before).toContain("w001");
    expect(before).toContain("w020");

    // B for two seconds, then back to A while the turn still runs.
    await openConversation(page, env, b.project, b.id);
    await page.waitForTimeout(2000);
    await openConversation(page, env, a.project, a.id);

    // Single reads every 200 ms: each begins with the text read before
    // leaving — no reading waits for the turn to heal the reply.
    const readings: string[] = [];
    for (let index = 0; index < 11; index += 1) {
      readings.push(await replyText(page));
      await page.waitForTimeout(200);
    }
    for (const [index, reading] of readings.entries()) {
      expect(reading.startsWith(before), `reading ${index} after returning`).toBe(true);
    }

    // The turn ends with the whole script on screen.
    await expect(page.locator('[class*="agentMessage"]').last()).toContainText(
      WORDS.at(-1) ?? "w120",
      { timeout: 40_000 },
    );
    const final = await replyText(page);
    expect(final.split(" ")).toEqual(WORDS);
  });

  // R — a read's answer does not cut back the reply the stream is writing.
  // The rule lives in the reducer, so one viewport pins it (the mobile spec
  // for this file covers the return rules it shares with the desktop page).

  test("a read's answer does not cut back the reply the stream is writing", async ({ page }) => {
    test.setTimeout(45_000);
    const env = await deskEnv();
    const a = env.conversations.streamer;
    const b = env.conversations.toolrun;
    await login(page, env);
    await openConversation(page, env, a.project, a.id);

    // A reply streamed slowly enough that the held read lands inside the turn
    // (ten characters every 250 ms — two words).
    const words = Array.from(
      { length: 240 },
      (_, index) => `s${String(index + 1).padStart(3, "0")}`,
    );
    await control(env.mocks.demo, "script", {
      sessionId: a.id,
      steps: [{ type: "text", text: words.join(" "), chunkSize: 10, delayMs: 250 }],
    });
    await sendDraft(page, "Start the reply the read must not cut");
    await expect(page.locator('[class*="agentMessage"]').last()).toContainText("s020", {
      timeout: 20_000,
    });

    // B for two seconds, then hold the page's read of A: the handler fetches
    // the server's answer at once and delivers it 1.5 s later, while the
    // stream keeps writing (twelve words arrive in that window).
    await openConversation(page, env, b.project, b.id);
    await page.waitForTimeout(2000);
    let delivered = false;
    const conversationRead = `**/api/projects/*/conversations/${a.id}`;
    await page.route(conversationRead, async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.fulfill({ response });
      delivered = true;
    });

    try {
      await openConversation(page, env, a.project, a.id);
      // The reply the stream built while the answer travelled. `before` must
      // reach into the words of the read's window: read where the page is
      // now, wait for four more words, and take the text then — all inside
      // the 1.5 s hold.
      const initial = await replyText(page);
      const reached = words.indexOf(initial.split(" ").at(-1) ?? "");
      expect(reached).toBeGreaterThan(0);
      const midWindow = words[reached + 4] ?? "s024";
      await expect(page.locator('[class*="agentMessage"]').last()).toContainText(midWindow, {
        timeout: 3_000,
      });
      const before = await replyText(page);
      expect(before).toContain(midWindow);

      await expect.poll(() => delivered).toBe(true);
      // Single reads from the delivery on: each begins with the text read
      // before it — the answer must not cut the words of its window.
      const readings: string[] = [];
      for (let index = 0; index < 21; index += 1) {
        readings.push(await replyText(page));
        await page.waitForTimeout(100);
      }
      for (const [index, reading] of readings.entries()) {
        expect(reading.startsWith(before), `reading ${index} after the delivery`).toBe(true);
      }
    } finally {
      await page.unroute(conversationRead);
    }

    // The turn ends with the whole script on screen.
    await expect(page.locator('[class*="agentMessage"]').last()).toContainText(
      words.at(-1) ?? "s240",
      { timeout: 30_000 },
    );
    const final = await replyText(page);
    expect(final.split(" ")).toEqual(words);
  });

  // R4 — only the text that was sent is removed.

  test("text typed while a send is on its way is kept", async ({ page }) => {
    const env = await deskEnv();
    const a = env.conversations.streamer;
    await login(page, env);
    await openConversation(page, env, a.project, a.id);

    const held: Route[] = [];
    await page.route(`**/api/projects/*/conversations/${a.id}/messages`, (route) =>
      holdFirstPost(route, held),
    );

    // The turn's reply is scripted to this test's own text: an unscripted
    // send would leave the mock's default reply in this shared seeded
    // conversation, and later specs look that text up by name.
    await control(env.mocks.demo, "script", {
      sessionId: a.id,
      steps: [{ type: "text", text: "Reply to the held send." }],
    });

    const sent = "the part that was sent";
    await composer(page).fill(sent);
    await composer(page).press("Enter");
    await expect.poll(() => held.length).toBe(1);

    // Typed while the send is held; the textarea stays editable.
    const later = " the part typed while it was on its way";
    await composer(page).press("End");
    await composer(page).pressSequentially(later);
    await expect(composer(page)).toHaveValue(sent + later);

    for (const route of held) await route.continue();

    // The turn ends; the composer holds the text typed after the send.
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
      timeout: 30_000,
    });
    await expect(composer(page)).toHaveValue(sent + later);
  });
});
