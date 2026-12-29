// Seeding for the Markdown media specs: a project of its own with an image for
// replies, and a Markdown file in a subfolder of that project that references
// images in its own folder and in the parent folder.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { ConversationSeed, DeskEnv } from "./fixtures";
import { control } from "./helpers";

export const MARKDOWN_PROJECT = "Markdown media";

export const MARKDOWN_PREVIEW_FOLDER = "markdown-notes";
export const MARKDOWN_PREVIEW_FILE = "notes.md";

/** Creates the Markdown media project and (re)seeds its root picture. */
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
 * Writes a Markdown file into a subfolder of the Markdown media project that
 * references one image in its own folder and one in the parent folder. Returns
 * the file's project-relative path.
 */
export async function seedMarkdownPreviewFiles(env: DeskEnv): Promise<string> {
  const projectDir = await seedMarkdownMediaProject(env);
  const folderDir = join(projectDir, MARKDOWN_PREVIEW_FOLDER);
  await mkdir(folderDir, { recursive: true });
  const picture = await readFile(join(projectDir, "picture.png"));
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

// A solid-color RGB PNG, built here so a replacement image needs no binary
// fixture of its own.
export function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable: number[] = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buffer: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of buffer) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const at = row + 1 + x * 3;
      raw[at] = rgb[0];
      raw[at + 1] = rgb[1];
      raw[at + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
