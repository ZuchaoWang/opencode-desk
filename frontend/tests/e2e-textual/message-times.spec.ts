// The time each message carries: above a user bubble and above a pending
// bubble, beside the OpenCode label on a reply, and none at all on a reply
// whose createdAt is 0 (the placeholder the stream creates before its
// snapshot).
import type { Locator } from "@playwright/test";
import { type DeskEnv, deskEnv } from "./fixtures";
import {
  removeTranscriptSession,
  seedTranscriptMessages,
  seedTranscriptSession,
  type TranscriptSeed,
} from "./fixtures-transcript";
import {
  apiGet,
  control,
  expect,
  login,
  openConversation,
  sendDraft,
  sentPrompt,
  test,
} from "./helpers";

interface ConversationRecord {
  messages: Array<{ role: string; text?: string; createdAt: number }>;
  pending: Array<{ text: string; createdAt: number }>;
}

async function recordOf(env: DeskEnv, seed: TranscriptSeed): Promise<ConversationRecord> {
  const response = await apiGet(
    env,
    env.tokens.demo,
    `projects/${encodeURIComponent(seed.project)}/conversations/${seed.id}`,
  );
  if (!response.ok) throw new Error(`reading ${seed.id} failed: ${response.status}`);
  return (await response.json()) as ConversationRecord;
}

// The page formats in its own time zone, which is the test runner's.
const dateTimeOptions: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
};

const format = (milliseconds: number): string =>
  new Intl.DateTimeFormat("en-GB", dateTimeOptions).format(milliseconds);

const formatZh = (milliseconds: number): string =>
  new Intl.DateTimeFormat("zh-CN", dateTimeOptions).format(milliseconds);

// The element just before `locator`: the time line must be a sibling before a
// bubble, never inside it.
async function timeBefore(locator: Locator): Promise<{ tag: string; text: string } | null> {
  return locator.evaluate((element) => {
    const previous = element.previousElementSibling;
    if (previous === null) return null;
    return { tag: previous.tagName, text: previous.textContent ?? "" };
  });
}

let own: string | null = null;

test.afterEach(async () => {
  const id = own;
  own = null;
  if (id === null) return;
  const env = await deskEnv();
  await removeTranscriptSession(env, id);
});

test.describe("message times", () => {
  test("the time sits above a user bubble and beside OpenCode on a reply", async ({ page }) => {
    const env = await deskEnv();
    const seed = await seedTranscriptSession(env, "ses_times001", "Message times");
    own = seed.id;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [{ type: "text", text: "Reply with its own time." }],
    });
    const prompt = "When was this sent?";
    await sendDraft(page, prompt);
    await expect(page.getByText("Reply with its own time.")).toBeVisible({ timeout: 20_000 });

    // The record holds the stored times the page shows.
    let record: ConversationRecord | undefined;
    await expect
      .poll(
        async () => {
          record = await recordOf(env, seed);
          return record.messages.some((message) => message.role === "assistant");
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    const user = record?.messages.find(
      (message) => message.role === "user" && message.text === prompt,
    );
    const assistant = record?.messages.find((message) => message.role === "assistant");
    expect(user, "the stored user message").toBeDefined();
    expect(assistant, "the stored reply").toBeDefined();
    expect(assistant?.createdAt ?? 0).toBeGreaterThan(0);

    // The bubble's text is still its own; the time is the sibling before it.
    const bubble = sentPrompt(page, prompt);
    await expect(bubble).toHaveText(prompt);
    expect(await timeBefore(bubble)).toEqual({
      tag: "TIME",
      text: format(user?.createdAt ?? 0),
    });

    const reply = page
      .locator('[class*="agentMessage"]')
      .filter({ hasText: "Reply with its own time." });
    const who = reply.locator('[class*="who"]').first();
    // The label stays in its own element; the time is beside it.
    await expect(who.getByText("OpenCode", { exact: true })).toHaveCount(1);
    await expect(who.locator("time")).toHaveText(format(assistant?.createdAt ?? 0));
  });

  test("a pending message shows its time above the bubble", async ({ page }) => {
    const env = await deskEnv();
    const seed = await seedTranscriptSession(env, "ses_times002", "Pending time");
    own = seed.id;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [
        { type: "tool", name: "read", durationMs: 5_000 },
        { type: "text", text: "The steered reply." },
      ],
    });
    await sendDraft(page, "First question");
    await expect(page.locator('[data-status="running"]').first()).toBeVisible({
      timeout: 20_000,
    });

    const pendingText = "Second message, waiting";
    await sendDraft(page, pendingText);
    const pending = page.locator('[class*="userMessage"][data-pending]');
    await expect(pending).toBeVisible();
    await expect(pending).toHaveText(pendingText);

    let pendingCreated: number | undefined;
    await expect
      .poll(
        async () => {
          const record = await recordOf(env, seed);
          pendingCreated = record.pending.find((item) => item.text === pendingText)?.createdAt;
          return pendingCreated ?? 0;
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);

    expect(await timeBefore(pending)).toEqual({
      tag: "TIME",
      text: format(pendingCreated ?? 0),
    });
  });

  test("a reply whose createdAt is 0 shows no time", async ({ page }) => {
    const env = await deskEnv();
    const seed = await seedTranscriptSession(env, "ses_times003", "Timeless reply");
    own = seed.id;
    const created = Date.now() - 60_000;
    await seedTranscriptMessages(env, seed.id, [
      { id: "msg_tzero001", type: "user", time: { created }, text: "Question with a time" },
      {
        id: "msg_tzero002",
        type: "assistant",
        time: { created: 0, completed: 1 },
        content: [{ type: "text", text: "Reply without a time." }],
        finish: "stop",
      },
      {
        id: "msg_tzero003",
        type: "idle",
        time: { created: created + 100 },
        outcome: "succeeded",
      },
    ]);
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    const reply = page
      .locator('[class*="agentMessage"]')
      .filter({ hasText: "Reply without a time." });
    await expect(reply).toBeVisible();
    await expect(reply.locator("time")).toHaveCount(0);
    await expect(reply.locator('[class*="who"]')).toHaveText("OpenCode");

    const bubble = sentPrompt(page, "Question with a time");
    await expect(bubble).toHaveText("Question with a time");
    expect(await timeBefore(bubble)).toEqual({ tag: "TIME", text: format(created) });
  });

  test("the time renders in the Chinese format after switching the interface to Chinese", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = await seedTranscriptSession(env, "ses_times004", "Chinese time");
    own = seed.id;
    const created = Date.now() - 120_000;
    await seedTranscriptMessages(env, seed.id, [
      { id: "msg_tzh00001", type: "user", time: { created }, text: "Question in Chinese time" },
      {
        id: "msg_tzh00002",
        type: "assistant",
        time: { created: created + 1_000, completed: created + 2_000 },
        content: [{ type: "text", text: "Reply in Chinese time." }],
        finish: "stop",
      },
      {
        id: "msg_tzh00003",
        type: "idle",
        time: { created: created + 3_000 },
        outcome: "succeeded",
      },
    ]);
    await login(page, env);
    await page.goto(`${env.baseUrl}#/settings`);
    await page.getByRole("combobox", { name: "Language" }).click();
    await page.getByRole("option", { name: "简体中文" }).click();
    await expect(page.locator('h1[class*="title"]')).toHaveText("设置");
    await page.goto(
      `${env.baseUrl}#/projects/${encodeURIComponent(seed.project)}/chats/${seed.id}`,
    );
    await expect(page.getByText("已连接").first()).toBeVisible();

    const bubble = sentPrompt(page, "Question in Chinese time");
    await expect(bubble).toHaveText("Question in Chinese time");
    const zhUser = formatZh(created);
    expect(zhUser).toMatch(/^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/);
    expect(await timeBefore(bubble)).toEqual({ tag: "TIME", text: zhUser });

    const reply = page
      .locator('[class*="agentMessage"]')
      .filter({ hasText: "Reply in Chinese time." });
    await expect(reply.locator('[class*="who"] time')).toHaveText(formatZh(created + 1_000));
  });

  test("a turn notice carries no time", async ({ page }) => {
    const env = await deskEnv();
    const seed = await seedTranscriptSession(env, "ses_times005", "Failed turn notice");
    own = seed.id;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await control(env.mocks.demo, "script", {
      sessionId: seed.id,
      steps: [{ type: "end", outcome: "failed", error: "rate limit reached" }],
    });
    await sendDraft(page, "Fail this turn");

    const notice = page.locator('[class*="turnNotice"]');
    await expect(notice).toHaveCount(1, { timeout: 15_000 });
    await expect(notice).toContainText("Turn failed");
    await expect(notice.locator("time")).toHaveCount(0);
    const before = await timeBefore(notice);
    expect(before?.tag).not.toBe("TIME");
  });
});
