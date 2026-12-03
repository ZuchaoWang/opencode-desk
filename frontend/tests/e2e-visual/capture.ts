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

interface Capture {
  state: string;
  file: string;
  run: (page: Page, env: DeskEnv, mobile: boolean) => Promise<void>;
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
