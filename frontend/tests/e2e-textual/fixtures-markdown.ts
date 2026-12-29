// Seeding for the Markdown media specs: a project of its own with an image for
// replies, and a Markdown file in a statistics subfolder that references images
// in its own folder and in the parent folder.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationSeed, DeskEnv } from "./fixtures";
import { control } from "./helpers";

export const MARKDOWN_PROJECT = "Markdown media";

export const MARKDOWN_PREVIEW_FOLDER = "markdown-notes";
export const MARKDOWN_PREVIEW_FILE = "notes.md";

/** Creates the Markdown media project and puts the statistics picture in it. */
export async function seedMarkdownMediaProject(env: DeskEnv): Promise<string> {
  const response = await fetch(`${env.baseUrl}api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
    body: JSON.stringify({ name: MARKDOWN_PROJECT }),
  });
  if (!response.ok && response.status !== 409) {
    throw new Error(`creating project ${MARKDOWN_PROJECT} failed: ${response.status}`);
  }
  const directory = env.dirOf("demo", MARKDOWN_PROJECT);
  await mkdir(directory, { recursive: true });
  const picture = await readFile(join(env.dirOf("demo", env.projects.statistics), env.files.image));
  await writeFile(join(directory, "picture.png"), picture);
  return directory;
}

/**
 * Seeds a conversation in the Markdown media project whose stored history holds
 * one user prompt and one assistant reply with the given Markdown. Idempotent.
 */
export async function seedMarkdownConversation(
  env: DeskEnv,
  id: string,
  title: string,
  reply: string,
): Promise<ConversationSeed> {
  const seed: ConversationSeed = { id, title, project: MARKDOWN_PROJECT };
  const existing = await control<{ id: string } | null>(env.mocks.demo, "session", { id });
  if (existing !== null) return seed;
  await control(env.mocks.demo, "seed", {
    id,
    directory: env.dirOf("demo", MARKDOWN_PROJECT),
    title,
  });
  const suffix = id.replace(/^ses_/, "");
  const created = Date.now() - 60_000;
  await control(env.mocks.demo, "seedMessages", {
    sessionId: id,
    messages: [
      { id: `msg_${suffix}1`, type: "user", time: { created }, text: "Show the drawing." },
      {
        id: `msg_${suffix}2`,
        type: "assistant",
        time: { created: created + 1_000, completed: created + 2_000 },
        content: [{ type: "text", text: reply }],
        finish: "stop",
      },
    ],
  });
  return seed;
}

/**
 * Writes a Markdown file into a subfolder of the statistics project that
 * references one image in its own folder and one in the parent folder. Returns
 * the file's project-relative path.
 */
export async function seedMarkdownPreviewFiles(env: DeskEnv): Promise<string> {
  const statisticsDir = env.dirOf("demo", env.projects.statistics);
  const folderDir = join(statisticsDir, MARKDOWN_PREVIEW_FOLDER);
  await mkdir(folderDir, { recursive: true });
  const picture = await readFile(join(statisticsDir, env.files.image));
  await writeFile(join(folderDir, "local.png"), picture);
  const markdown = [
    "# Markdown notes",
    "",
    "A note with two images.",
    "",
    "![Own folder](local.png)",
    "",
    "![Parent folder](../picture.png)",
    "",
  ].join("\n");
  await writeFile(join(folderDir, MARKDOWN_PREVIEW_FILE), markdown, "utf8");
  return `${MARKDOWN_PREVIEW_FOLDER}/${MARKDOWN_PREVIEW_FILE}`;
}
