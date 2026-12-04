import type { Page } from "@playwright/test";
import { deskEnv } from "./fixtures";
import { control, expect, login, openConversation, sendDraft, test } from "./helpers";

// Round 2 of the fix loop — the sixth acceptance call's finding: a page whose
// copy's request was slow or lost still showed the reply from its middle,
// because the hold between the stored running answer and the copy ended by
// time. The hold now ends on evidence only — the event that ends it is the
// copy's assistant `message.updated` — and a copy that fails is asked for
// again. Each test runs in a conversation of its own, so a leftover turn
// cannot absorb another test's prompt, and asserts while the Stop control is
// still shown.

// 60 words, streamed 6 characters every 120 ms — about six seconds of text —
// then a tool of six seconds, so Stop marks the whole window the assertions
// run in.
const WORDS = Array.from({ length: 60 }, (_, index) => `c${String(index + 1).padStart(3, "0")}`);
const SCRIPT_TEXT = WORDS.join(" ");

/** One reading of the page's last agent reply, whitespace normalized. */
async function replyText(page: Page): Promise<string> {
  return page
    .locator('[class*="agentMessage"]')
    .last()
    .locator('[class*="markdown"]')
    .last()
    .evaluate((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim());
}

/** Logs the first page in, scripts the reply, sends the prompt, waits for Stop. */
async function startScriptedTurn(
  page: Page,
  seed: { id: string; project: string },
  purpose: string,
) {
  const env = await deskEnv();
  await login(page, env);
  await openConversation(page, env, seed.project, seed.id);
  await control(env.mocks.demo, "script", {
    sessionId: seed.id,
    steps: [
      { type: "text", text: SCRIPT_TEXT, chunkSize: 6, delayMs: 120 },
      { type: "tool", name: "read", durationMs: 6_000 },
    ],
  });
  await sendDraft(page, purpose);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
}

/**
 * Reads the second page's reply every 75 ms until the tool's running row
 * appears — the window from the page's open to the tool running. Whenever a
 * reading is empty, the Stop control must be shown. On a page whose stream
 * connected normally the first readings are empty — the stored answer under
 * Stop — so `requireEmptyReading` pins that window; a page whose stream opens
 * late has its empty window before Connected, where the page cannot be read,
 * so it only checks the conditional.
 */
async function pollReply(second: Page, requireEmptyReading = true): Promise<string[]> {
  const readings: string[] = [];
  let emptySeen = false;
  const deadline = Date.now() + 30_000;
  for (;;) {
    const reading = await replyText(second);
    readings.push(reading);
    if (reading === "") {
      emptySeen = true;
      await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    }
    if (
      await second
        .locator('[data-status="running"]')
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      break;
    }
    if (Date.now() > deadline) break;
    await second.waitForTimeout(75);
  }
  if (requireEmptyReading) {
    expect(emptySeen, "the reply was empty while the turn ran").toBe(true);
  }
  return readings;
}

/** Every nonempty reading must be a contiguous prefix of the scripted reply. */
function expectAllPrefixes(readings: string[]): void {
  for (const reading of readings) {
    if (reading !== "") {
      expect(
        SCRIPT_TEXT.startsWith(reading),
        `a middle fragment, not a prefix: "${reading.slice(0, 40)}"`,
      ).toBe(true);
    }
  }
}

/** The whole paragraph, the tool row through its states, and the turn's end. */
async function expectWholeReplyAndTool(second: Page): Promise<void> {
  // The copy's assistant `message.updated` is what ends the hold: from it the
  // reply is whole, and the tool's row runs while the turn still does.
  await expect(second.locator('[class*="agentMessage"]').last()).toContainText(
    WORDS.at(-1) ?? "c060",
    { timeout: 20_000 },
  );
  await expect(second.locator('[data-status="running"]').first()).toBeVisible({ timeout: 10_000 });
  await expect(second.locator('[data-status="completed"]').first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(second.getByRole("button", { name: "Stop", exact: true })).toBeHidden({
    timeout: 20_000,
  });
}

test.describe("the copy on a page that held no record", () => {
  test("a slow copy's request: every reading while Stop shows is a prefix", async ({ page }) => {
    test.setTimeout(120_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadCopySlow;
    await startScriptedTurn(page, seed, "Stream the reply the slow-copy page must show whole");

    // The second page opens two seconds into the reply; its copy's request is
    // held four seconds — twice the old cap — then let through. The hold on
    // this page ends only on evidence — the copy's assistant `message.updated`
    // — never by time, so the stored answer stays under Stop until the copy
    // lands, and every reading before it is a prefix.
    await page.waitForTimeout(2000);
    const second = await page.context().newPage();
    let syncReleased = false;
    await second.route(`**/api/projects/*/conversations/${seed.id}/sync`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      syncReleased = true;
      await route.continue();
    });
    await openConversation(second, env, seed.project, seed.id);

    const readings = await pollReply(second);
    expectAllPrefixes(readings);

    // The held request's own 4 s can outlast the poll, which ends at the
    // tool row; the release is waited for, not assumed.
    await expect.poll(() => syncReleased, { timeout: 10_000, intervals: [250] }).toBe(true);
    await expectWholeReplyAndTool(second);
    await second.close();
  });

  test("a lost first copy request: the page asks again, and every reading is a prefix", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadCopyLost;
    await startScriptedTurn(page, seed, "Stream the reply the retrying page must show whole");

    await page.waitForTimeout(2000);
    const second = await page.context().newPage();
    let syncRequests = 0;
    await second.route(`**/api/projects/*/conversations/${seed.id}/sync`, async (route) => {
      syncRequests += 1;
      if (syncRequests === 1) return route.abort();
      await route.continue();
    });
    await openConversation(second, env, seed.project, seed.id);

    const readings = await pollReply(second);
    expectAllPrefixes(readings);

    // The hold ends only on evidence — the copy's assistant
    // `message.updated` — so the stored answer stays under Stop until the
    // retry's copy lands. The lost request was not the last one: the page
    // asked again.
    expect(syncRequests).toBeGreaterThan(1);
    await expectWholeReplyAndTool(second);
    await second.close();
  });

  test("the copy is asked for once the stream opens, however late the read landed", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const env = await deskEnv();
    const seed = env.conversations.firstLoadCopyGate;
    await startScriptedTurn(page, seed, "Stream the reply the late-stream page must show whole");

    await page.waitForTimeout(2000);
    const second = await page.context().newPage();
    let eventsReleasedAt = 0;
    let readLanded = false;
    let wakeReadLanded: (() => void) | null = null;
    const readLandedPromise = new Promise<void>((resolve) => {
      wakeReadLanded = resolve;
    });
    const syncTimes: number[] = [];
    // The stream opens more than the old cap late and releases only after the
    // read's answer has landed: while it is held the page is not connected,
    // and the request for the copy must wait for the connection.
    await second.route("**/api/events", async (route) => {
      await Promise.all([new Promise((resolve) => setTimeout(resolve, 4200)), readLandedPromise]);
      eventsReleasedAt = Date.now();
      await route.continue();
    });
    await second.route(`**/api/projects/*/conversations/${seed.id}`, async (route) => {
      if (readLanded) {
        // Later reads — the refetches a reconnect's status event and a turn's
        // end trigger — never answer: the copy must be asked for by the page
        // itself once its stream is connected, not carried in by a new read.
        await new Promise(() => {});
      }
      const response = await route.fetch();
      await route.fulfill({ response });
      if (!readLanded) {
        readLanded = true;
        wakeReadLanded?.();
      }
    });
    await second.route(`**/api/projects/*/conversations/${seed.id}/sync`, async (route) => {
      syncTimes.push(Date.now());
      await route.continue();
    });
    await openConversation(second, env, seed.project, seed.id);

    // The stream opens more than the old cap late, so the stored answer sits
    // under Stop before the page can be read; from Connected on, every
    // reading must still be a prefix until the copy lands, whose assistant
    // `message.updated` is the event that ends the hold.
    const readings = await pollReply(second, false);
    expectAllPrefixes(readings);

    // The first request went out before the stream was registered (the hub
    // sends nothing then), so the page asked again once the stream was
    // connected: at least one request after the release.
    expect(
      syncTimes.some((sentAt) => sentAt >= eventsReleasedAt),
      "the copy was never requested after the stream was connected",
    ).toBe(true);
    await expectWholeReplyAndTool(second);
    await second.close();
  });
});
