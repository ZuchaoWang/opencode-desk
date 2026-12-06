// Shared test surface for the end-to-end specs: the canonical dataset, the
// mock control plane, and small page helpers. Nothing here reaches into the
// page's implementation; every helper drives the interface the way a user
// would.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import type { DeskEnv, DeskUser } from "./fixtures";

export { expect };

/**
 * The file tree's row for exactly this entry: the row-name span must match
 * the whole name, so `report.pdf` never also matches a `final-report.pdf`
 * row. A substring locator is how one spec's failed rename cascaded into the
 * next spec's strict-mode violation.
 */
export function fileRow(page: Page, name: string): Locator {
  const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return page
    .locator('[class*="row"]:not([class*="rowMain"])')
    .filter({ has: page.locator('[class*="rowName"]', { hasText: pattern }) });
}

/** Opens a file's preview the way a user does: the row's main button. */
export async function openFile(page: Page, name: string): Promise<void> {
  await fileRow(page, name).locator('[class*="rowMain"]').click();
}

/** Where the PDF's page buttons sit, for a check that a user can press them
 *  where they are: the Next button against the viewport and against the
 *  bottom navigation of the mobile layout (above its top; on desktop, above
 *  the viewport's end), whether the element at the button's centre is the
 *  button, how far the panel's body can still scroll, and the preview's own
 *  scroll area. */
export async function pagerPosition(page: Page): Promise<{
  nextTop: number;
  nextBottom: number;
  limit: number;
  hit: boolean;
  outerScroll: number;
  previewVisible: number;
  previewContent: number;
}> {
  return page.evaluate(() => {
    const next = document.querySelector('button[aria-label="Next page"]');
    const box = next?.getBoundingClientRect();
    // The bottom navigation's element is in the DOM on desktop too, without
    // a box: only a shown one limits.
    const navigation = [...document.querySelectorAll('nav[aria-label="Conversation views"]')]
      .map((element) => element.getBoundingClientRect())
      .find((rect) => rect.height > 0);
    const panel = document.getElementById("side-panel-body");
    const preview = document.querySelector('[class*="previewBody"]');
    return {
      nextTop: box?.top ?? -1,
      nextBottom: box?.bottom ?? -1,
      limit: navigation?.top ?? window.innerHeight,
      hit:
        next !== null &&
        box !== undefined &&
        next.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
      outerScroll: panel ? panel.scrollHeight - panel.clientHeight : -1,
      previewVisible: preview?.clientHeight ?? -1,
      previewContent: preview?.scrollHeight ?? -1,
    };
  });
}

/** Whether the page buttons can be pressed where they are: wholly in view,
 *  above the bottom navigation, hit at their centre, and shown by the
 *  panel's body without scrolling it. */
export function pagerReachable(position: Awaited<ReturnType<typeof pagerPosition>>): boolean {
  return (
    position.nextTop >= 0 &&
    position.nextBottom <= position.limit + 0.5 &&
    position.hit &&
    position.outerScroll <= 1
  );
}

/** Rename through the API — the restore path when a spec mutated a fixture. */
export async function renameViaApi(
  env: DeskEnv,
  page: Page,
  project: string,
  path: string,
  name: string,
): Promise<void> {
  const response = await page.request.post(
    `${env.baseUrl}api/projects/${encodeURIComponent(project)}/files/rename`,
    {
      headers: { authorization: `Bearer ${env.tokens.demo}` },
      data: { path, name },
    },
  );
  if (!response.ok())
    throw new Error(`renaming ${path} back to ${name} failed: ${response.status()}`);
}

/** Upload bytes through the API — the restore path when a spec deleted a fixture. */
export async function uploadViaApi(
  env: DeskEnv,
  page: Page,
  project: string,
  name: string,
  bytes: Buffer,
): Promise<void> {
  const response = await page.request.post(
    `${env.baseUrl}api/projects/${encodeURIComponent(project)}/files/upload?path=`,
    {
      headers: { authorization: `Bearer ${env.tokens.demo}` },
      multipart: { files: { name, mimeType: "application/octet-stream", buffer: bytes } },
    },
  );
  if (!response.ok()) throw new Error(`re-uploading ${name} failed: ${response.status()}`);
}

/** The seeded bytes of a fixture file, saved before a spec mutates it. */
export async function fixtureBytes(env: DeskEnv, project: string, name: string): Promise<Buffer> {
  return readFile(join(env.dirOf("demo", project), name));
}

// The two console-error sources the application itself can produce, each
// allowed only by a spec that provokes it, only by its exact prefix:
// - the conversation hook logs every failed send/stop/form reply for a
//   developer (the interface shows a catalog sentence instead);
// - Chromium logs a failed network request ("Failed to load resource: …").
export const CONSOLE_REQUEST_FAILED = "desk: conversation request failed";
export const CONSOLE_RESOURCE = "Failed to load resource";

type TestOptions = {
  /** Console-error prefixes the test accepts, because it provoked them. */
  allowedConsole: string[];
};

export const test = base.extend<TestOptions>({
  allowedConsole: [] as string[],
  page: async ({ page, allowedConsole }, use, _testInfo) => {
    const errors: string[] = [];
    const onConsole = (message: { type(): string; text(): string }): void => {
      if (message.type() === "error") errors.push(message.text());
    };
    const onPageError = (error: Error): void => {
      errors.push(`pageerror: ${error.message}`);
    };
    page.on("console", onConsole);
    page.on("pageerror", onPageError);
    await use(page);
    const allowed: string[] = allowedConsole;
    const unexpected = errors.filter((line) => !allowed.some((prefix) => line.startsWith(prefix)));
    expect(unexpected, "console/page errors the test did not provoke").toEqual([]);
  },
});

/** One POST to the mock's loopback control plane; returns the handler result. */
export async function control<T>(mockUrl: string, method: string, args: unknown = {}): Promise<T> {
  const response = await fetch(`${mockUrl}/__control/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = (await response.json()) as { result?: T; error?: string };
  if (body.error !== undefined) throw new Error(`control ${method} failed: ${body.error}`);
  return body.result as T;
}

/** The bearer token for one configured user, from the login endpoint. */
export async function apiLogin(env: { baseUrl: string }, user: DeskUser): Promise<string> {
  const response = await fetch(`${env.baseUrl}api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: user.username, password: user.password }),
  });
  if (!response.ok) throw new Error(`login as ${user.username} failed: ${response.status}`);
  const body = (await response.json()) as { token: string };
  return body.token;
}

/** A GET with the bearer token, parsed as JSON. */
export async function apiGet<_T>(
  env: { baseUrl: string },
  token: string,
  path: string,
): Promise<globalThis.Response> {
  return fetch(`${env.baseUrl}api/${path.replace(/^\/+/, "")}`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

/** Signs in through the form and waits for Home. */
/** Logs in through the interface and waits for Home on any viewport. */
export async function login(
  page: Page,
  env: DeskEnv,
  user: DeskUser = env.users.demo,
): Promise<void> {
  await page.goto(`${env.baseUrl}#/login`);
  await page.getByRole("textbox", { name: "Username" }).fill(user.username);
  await page.getByRole("textbox", { name: "Password" }).fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL(`${env.baseUrl}#/`);
  // Home's headline is hidden on the mobile viewport; the project list is the
  // one thing every signed-in Home shows.
  await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Projects" }).getByRole("link", { name: "default" }),
  ).toBeVisible();
}

/** Opens a conversation directly and waits for the live badge to settle. */
export async function openConversation(
  page: Page,
  env: DeskEnv,
  projectId: string,
  chatId: string,
): Promise<void> {
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(projectId)}/chats/${chatId}`);
  await expect(page.getByText("Connected").first()).toBeVisible();
}

/** The composer's textarea. */
export function composer(page: Page): ReturnType<Page["getByLabel"]> {
  return page.getByLabel("Message", { exact: true });
}

/** Types a draft into the composer and presses Enter. The draft stays in the
 *  composer until the server has accepted the message, so a test that looks
 *  for the sent text looks with `sentPrompt`, not on the whole page. */
export async function sendDraft(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/**
 * A prompt the user sent, where the transcript shows it. A search of the whole
 * page for the text matches the composer as well while it still holds the
 * draft: on a loaded host that was a strict-mode violation in the
 * long-conversation spec, and with the composer alone it passed without the
 * transcript showing the prompt.
 */
export function sentPrompt(page: Page, text: string): Locator {
  const pattern = new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return page.locator('[class*="userMessage"]').filter({ hasText: pattern });
}
