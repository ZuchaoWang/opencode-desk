// The visual capture: walks the canonical states on both viewports and writes
// one PNG per state into test-output/e2e-visual/ with a manifest.json for
// review. Run by scripts/e2e-visual.sh against the same stack as the end-to-end
// suite; the dataset is the canonical one from the textual fixtures.
//
// Usage (env from the script): BASE_URL, E2E_MOCK_URLS, E2E_WORK_DIR, OUT_DIR.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type BrowserContext, chromium, type Page } from "@playwright/test";
import { type DeskEnv, deskEnv } from "../e2e-textual/fixtures";
import { control } from "../e2e-textual/helpers";

interface Capture {
  state: string;
  file: string;
  run: (page: Page, env: DeskEnv, mobile: boolean) => Promise<void>;
  // Runs after the screenshot: undoes what the capture changed in the dataset.
  after?: (page: Page, env: DeskEnv) => Promise<void>;
}

/** On mobile the files list lives behind the bottom navigation, not a side panel. */
async function openMobileFiles(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Conversation views" })
    .getByRole("link", { name: "Files" })
    .click();
}

async function login(page: Page, env: DeskEnv): Promise<void> {
  await page.goto(`${env.baseUrl}#/login`);
  // Mantine wraps the password input with a visibility toggle, so the role
  // query is the stable one.
  await page.getByRole("textbox", { name: "Username" }).fill(env.users.demo.username);
  await page.getByRole("textbox", { name: "Password" }).fill(env.users.demo.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL(`${env.baseUrl}#/`);
  await page.getByRole("complementary", { name: "Projects" }).waitFor();
}

async function openConversation(
  page: Page,
  env: DeskEnv,
  chatId: string,
  project: string,
): Promise<void> {
  await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/chats/${chatId}`);
  await page.getByText("Connected").first().waitFor({ timeout: 15_000 });
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() =>
    document.fonts.ready.then(() => new Promise((resolve) => setTimeout(resolve, 400))),
  );
}

/** The progress captures' own conversation; removed again after the last of them. */
async function progressConversation(env: DeskEnv): Promise<{ id: string; project: string }> {
  const seed = { id: "ses_progress1", project: env.projects.diabetes };
  const existing = await control<{ id: string } | null>(env.mocks.demo, "session", { id: seed.id });
  if (existing === null) {
    await control(env.mocks.demo, "seed", {
      id: seed.id,
      directory: env.dirOf("demo", seed.project),
      title: "What the survey supports",
    });
  }
  return seed;
}

/** Starts a turn through the Desk API, the way the textual fixtures do. */
async function promptViaApi(
  env: DeskEnv,
  seed: { id: string; project: string },
  text: string,
  clientMessageId: string,
): Promise<void> {
  const response = await fetch(
    `${env.baseUrl}api/projects/${encodeURIComponent(seed.project)}/conversations/${seed.id}/messages`,
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
      body: JSON.stringify({ text, clientMessageId }),
    },
  );
  if (!response.ok) throw new Error(`prompt for ${seed.id} failed: ${response.status}`);
}

/** Waits until `turns` turns of the conversation have ended in the mock. */
async function waitForTurnsEnded(env: DeskEnv, id: string, turns: number): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const session = await control<{ messages: Array<{ type: string }> } | null>(
      env.mocks.demo,
      "session",
      { id },
    );
    const messages = session?.messages ?? [];
    const ended = messages.filter((message) => message.type === "idle").length;
    if (messages.at(-1)?.type === "idle" && ended >= turns) return;
    if (Date.now() > deadline) throw new Error(`the turns of ${id} did not end`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// A reasoning block long enough to take a moment, so the row in the capture
// shows the name and a duration. Its text is not shown.
const REASONING_SHOWN =
  "The user wants to know what the survey data can support. Before writing a word I should look at the table itself: how many visits it holds, which columns are complete, and whether the units are stated anywhere. It lists site, visit, subject, arm, glucose, weight, blood pressure, steps and sleep for a few visits at two sites, with two subjects in the drug arm and one in the placebo arm. Counts that small cannot carry an inferential claim, however tidy the numbers look, so the honest answer describes the columns and names the two comparisons that a reader could check by eye. I will read the file first to confirm its shape, then write the description and say plainly which questions the data cannot answer: anything about adherence over time, and anything about differences between arms.";

const captures: Capture[] = [
  {
    state: "login",
    file: "01-login.png",
    run: async (page, env) => {
      await page.goto(`${env.baseUrl}#/login`);
      await page.getByRole("button", { name: "Log in" }).waitFor();
    },
  },
  {
    state: "home",
    file: "02-home.png",
    run: async (page, env) => {
      await login(page, env);
      await page.getByRole("link", { name: "Diabetes research" }).waitFor();
    },
  },
  {
    state: "project-overview",
    file: "03-project-overview.png",
    run: async (page, env) => {
      await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(env.projects.diabetes)}`);
      // The content heading, not the header's copy of the same name.
      await page.locator('h1[class*="name"]').waitFor();
      await page.locator('[class*="list"] a[href*="/chats/"]').first().waitFor();
    },
  },
  {
    state: "conversation-reply",
    file: "04-conversation-reply.png",
    run: async (page, env) => {
      await openConversation(
        page,
        env,
        env.conversations.glucose.id,
        env.conversations.glucose.project,
      );
      await page.getByText("Mock reply from the scripted turn.").waitFor();
    },
  },
  {
    state: "conversation-tools",
    file: "05-conversation-tools.png",
    run: async (page, env) => {
      await openConversation(
        page,
        env,
        env.conversations.toolrun.id,
        env.conversations.toolrun.project,
      );
      await page.getByText("Tools finished.").waitFor();
    },
  },
  {
    state: "conversation-running",
    file: "06-conversation-running.png",
    run: async (page, env) => {
      await openConversation(
        page,
        env,
        env.conversations.running.id,
        env.conversations.running.project,
      );
      await page.getByRole("button", { name: "Stop" }).waitFor();
    },
  },
  {
    state: "conversation-question",
    file: "07-conversation-question.png",
    run: async (page, env) => {
      await openConversation(
        page,
        env,
        env.conversations.question.id,
        env.conversations.question.project,
      );
      await page.getByRole("button", { name: "Send answer" }).waitFor();
    },
  },
  {
    state: "files",
    file: "08-files.png",
    run: async (page, env, mobile) => {
      await openConversation(
        page,
        env,
        env.conversations.survey.id,
        env.conversations.survey.project,
      );
      if (mobile) await openMobileFiles(page);
      await page.getByText(env.files.csv).waitFor();
    },
  },
  {
    state: "preview-markdown",
    file: "09-preview-markdown.png",
    run: async (page, env, mobile) => {
      await openConversation(
        page,
        env,
        env.conversations.survey.id,
        env.conversations.survey.project,
      );
      if (mobile) await openMobileFiles(page);
      await page.getByText(env.files.markdown).click();
      await page.getByRole("heading", { name: "Field notes" }).waitFor();
    },
  },
  {
    state: "preview-csv",
    file: "10-preview-csv.png",
    run: async (page, env, mobile) => {
      await openConversation(
        page,
        env,
        env.conversations.survey.id,
        env.conversations.survey.project,
      );
      if (mobile) await openMobileFiles(page);
      await page.getByText(env.files.csv).click();
      await page.getByText("subj-01").first().waitFor();
    },
  },
  {
    state: "preview-pdf",
    file: "16-preview-pdf.png",
    run: async (page, env, mobile) => {
      await openConversation(
        page,
        env,
        env.conversations.survey.id,
        env.conversations.survey.project,
      );
      if (mobile) await openMobileFiles(page);
      await page.getByText(env.files.pdf).click();
      await page.getByRole("img", { name: env.files.pdf, exact: true }).waitFor({
        timeout: 20_000,
      });
      await page.getByText("Page 1 of 3").waitFor();
    },
  },
  {
    state: "conversation-math",
    file: "12-conversation-math.png",
    run: async (page, env) => {
      await openConversation(page, env, env.conversations.math.id, env.conversations.math.project);
      // The rendered math, not the LaTeX source: the fraction, the root and
      // the matrix are legible shapes in the screenshot.
      await page.locator(".katex").first().waitFor();
    },
  },
  {
    state: "settings",
    file: "11-settings.png",
    run: async (page, env, mobile) => {
      if (mobile) {
        // The conversation views hide the sidebar; Home shows it.
        await page.goto(`${env.baseUrl}#/`);
        await page.getByRole("link", { name: "Settings" }).click();
      } else {
        await page.goto(`${env.baseUrl}#/settings`);
      }
      // The content title (the header crumb carries the same word).
      await page.locator('h1[class*="title"]').waitFor();
    },
  },
  // The three progress captures share one conversation and run in this order.
  {
    state: "conversation-thinking",
    file: "13-conversation-thinking.png",
    run: async (page, env) => {
      const seed = await progressConversation(env);
      await openConversation(page, env, seed.id, seed.project);
      // A turn that shows nothing of its own for a while.
      await control(env.mocks.demo, "script", {
        sessionId: seed.id,
        steps: [
          { type: "wait", ms: 2500 },
          {
            type: "text",
            text: "The table is small; I will describe it before I compare anything.",
          },
        ],
      });
      await promptViaApi(env, seed, "What can the survey data support?", "msg_progress1");
      await page.locator("[data-thinking]").waitFor({ timeout: 15_000 });
    },
  },
  {
    state: "conversation-reasoning",
    file: "14-conversation-reasoning.png",
    run: async (page, env) => {
      // The page is still on the conversation; let the first turn end there.
      await page
        .getByText("The table is small; I will describe it before I compare anything.")
        .waitFor({ timeout: 20_000 });
      const seed = { id: "ses_progress1", project: env.projects.diabetes };
      await control(env.mocks.demo, "script", {
        sessionId: seed.id,
        steps: [
          { type: "reasoning", text: REASONING_SHOWN, chunkSize: 24, delayMs: 2 },
          { type: "tool", name: "read", durationMs: 200 },
          { type: "tool", name: "bash", durationMs: 200 },
          {
            type: "text",
            text: "The table holds four visits at two sites. It can support a description of the columns and the two by-eye comparisons below; it cannot support a claim about adherence over time or about differences between arms.",
          },
        ],
      });
      await promptViaApi(env, seed, "Go ahead.", "msg_progress2");
      await waitForTurnsEnded(env, seed.id, 2);
      await page
        .getByText("The table holds four visits at two sites.")
        .waitFor({ timeout: 20_000 });
    },
  },
  {
    state: "status",
    file: "15-status.png",
    run: async (page, _env, mobile) => {
      if (mobile) {
        await page
          .getByRole("navigation", { name: "Conversation views" })
          .getByRole("link", { name: "Status" })
          .click();
      } else {
        await page.getByRole("tab", { name: "Status" }).click();
      }
      await page.getByText("First activity").waitFor();
      await page.getByText("No automations").waitFor();
      await page.getByRole("tabpanel").getByText("Loading…").waitFor({ state: "hidden" });
    },
    // The dataset is canonical again for the next viewport.
    after: async (_page, env) => {
      await control(env.mocks.demo, "deleteSession", { id: "ses_progress1" });
    },
  },
];

async function captureViewport(
  env: DeskEnv,
  outDir: string,
  name: string,
  viewport: { width: number; height: number },
): Promise<unknown[]> {
  const context: BrowserContext = await chromium
    .launch()
    .then((browser) => browser.newContext({ viewport, deviceScaleFactor: 1 }));
  const manifest: unknown[] = [];
  try {
    const page = await context.newPage();
    const mobile = name === "mobile";
    for (const capture of captures) {
      await capture.run(page, env, mobile);
      await settle(page);
      const file = `${name}-${capture.file}`;
      await page.screenshot({ path: join(outDir, file), fullPage: false });
      manifest.push({ state: capture.state, viewport: name, file });
      if (capture.after !== undefined) await capture.after(page, env);
    }
  } finally {
    await context.close();
  }
  return manifest;
}

const rawBase = process.env.BASE_URL;
const workDir = process.env.E2E_WORK_DIR;
const mocks = process.env.E2E_MOCK_URLS;
const outDir = process.env.OUT_DIR;
if (rawBase === undefined || workDir === undefined || mocks === undefined || outDir === undefined) {
  throw new Error("capture needs BASE_URL, E2E_MOCK_URLS, E2E_WORK_DIR and OUT_DIR");
}
const baseUrl = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;

await mkdir(outDir, { recursive: true });
// The canonical dataset is seeded the same way the textual suite seeds it.
const env = await deskEnv();

const desktop = await captureViewport(env, outDir, "desktop", { width: 1280, height: 800 });
const mobile = await captureViewport(env, outDir, "mobile", { width: 390, height: 844 });

await writeFile(
  join(outDir, "manifest.json"),
  `${JSON.stringify({ baseUrl, captures: [...desktop, ...mobile] }, null, 2)}\n`,
  "utf8",
);
console.log(`captured ${desktop.length + mobile.length} screenshots into ${outDir}`);
