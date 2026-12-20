// The canonical dataset every spec reads from: two users with separate
// OpenCode servers, three projects for demo with seeded conversations (one
// running, one with a pending question), and a statistics project with files
// to preview. Ids are fixed and contract-compliant; specs never invent one and
// never read an id back from the page.

import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { apiGet, apiLogin, control, expect } from "./helpers";

export interface DeskUser {
  username: string;
  password: string;
  id: string;
}

export interface ConversationSeed {
  id: string;
  title: string;
  project: string;
}

export interface DeskEnv {
  baseUrl: string;
  workDir: string;
  mocks: { demo: string; other: string };
  users: { demo: DeskUser; other: DeskUser };
  projects: { default: string; diabetes: string; statistics: string };
  conversations: {
    glucose: ConversationSeed;
    toolrun: ConversationSeed;
    math: ConversationSeed;
    longTitle: ConversationSeed;
    running: ConversationSeed;
    stopTarget: ConversationSeed;
    question: ConversationSeed;
    streamer: ConversationSeed;
    survey: ConversationSeed;
    // The first-load spec's own three conversations: each test turns one of
    // them, so a stopped or failed test's leftover turn can never receive the
    // next test's steered prompt.
    firstLoadA: ConversationSeed;
    firstLoadB: ConversationSeed;
    firstLoadC: ConversationSeed;
    firstLoadFormSend: ConversationSeed;
    firstLoadFormMid: ConversationSeed;
    firstLoadFormOpen: ConversationSeed;
    firstLoadSubSend: ConversationSeed;
    firstLoadSubMid: ConversationSeed;
    firstLoadFormCopy: ConversationSeed;
    firstLoadSubCopy: ConversationSeed;
    firstLoadCopySlow: ConversationSeed;
    firstLoadCopyLost: ConversationSeed;
    firstLoadCopyGate: ConversationSeed;
  };
  files: {
    markdown: string;
    csv: string;
    text: string;
    pdf: string;
    svg: string;
    image: string;
  };
  dirOf(user: "demo" | "other", projectId: string): string;
  tokens: { demo: string; other: string };
}

// --- binary fixtures ----------------------------------------------------------

// Two seconds of a 160×90 canvas drawn in headless Chromium, encoded as VP9 by Playwright’s ffmpeg.
export const webmBytes = Buffer.from(
  `
GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAB2LEU2bdLpNu4tTq4QVSalmU6yBoU27i1Or
hBZUrmtTrIHWTbuMU6uEElTDZ1OsggEnTbuMU6uEHFO7a1Osgh117AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrX
sYMPQkBNgIxMYXZmNjEuMS4xMDBXQYxMYXZmNjEuMS4xMDBEiYhAn0AAAAAAABZUrmvMrgEAAAAAAABD14EBc8WIuSFEFJfk
mA6cgQAitZyDdW5kiIEAhoVWX1ZQOYOBASPjg4QF9eEA4JSwgaC6gVqagQJVsIhVt4ECVbiBAhJUw2f+c3OfY8CAZ8iZRaOH
RU5DT0RFUkSHjExhdmY2MS4xLjEwMHNz2WPAi2PFiLkhRBSX5JgOZ8ikRaOHRU5DT0RFUkSHl0xhdmM2MS4zLjEwMCBsaWJ2
cHgtdnA5Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMi4wMDAwMDAwMDAAH0O2dVvF54EAo0RpgQAAgIJJg0IACfAFlgA4JBwY
QgAAMHAAAGmH//2iTf////2LV/////39eHoUexwY8saaAtju3nO24iWYkFzZqT00+fQV+kfQfkmA4ZXCCJ/ilAFjWTwQ9IoM
X0n1nkxhJZyBm/586fu8e7j/tDBeLhHKxx/+gjT5zba33qXnktXc2KI7F7of+m/uZX+f+Yaou/7R/HJOmZB4JPH/EIB2YO/h
BxjFjZ6tQcyS1T6hfMtVWLS5CblnQqOPe+Xrf1LRbzTBOMhfoqrvNxfxvrGGp1bQqf8ZGbi5RVv20RiYy3rPahyP6P5D21bo
tuqt5w+micJLfXQksZ7STtGIkulGQkF/8OlQzh9DNHxIQ7hk1u/F4SPz+rfWdczNFjpJ07VNqA9kswGe+Amldslwo/59nePl
6othj/inwFX0p73wkO9AqB+T5vNBuAmsxz40viz9/34fy5LQ794FlpP/VzCINb+6aT///x0kwxEGaiiaLF99YbFhXlXobDic
GpvKRXLz8tLz1I+2GSA5zDE00pQ79oenx0/nPxmhPSg988WoLjxVk99KebBrFsgfrbvoKIVvL7kVRtjKRSj9ZJxoQ0bURmk/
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
`,
  "base64",
);

// Two seconds of a 90×160 canvas drawn in headless Chromium, encoded as VP9 by Playwright’s ffmpeg.
export const portraitWebmBytes = Buffer.from(
  `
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
`,
  "base64",
);

// A generated half-second sine wave, mono PCM at 8 kHz.
export const wavBytes = Buffer.from(
  `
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
`,
  "base64",
);

// A solid-color RGB PNG, built here so the suite carries no binary blobs.
function pngBytes(width: number, height: number, rgb: [number, number, number]): Buffer {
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0; // filter: none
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

// A real multi-page PDF so pdf.js has pages to navigate. One Helvetica text
// line per page; the xref offsets are computed, not guessed.
function pdfBytes(pages: string[]): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = pages.map((_, index) => 3 + index * 2);
  const fontId = 3 + pages.length * 2;
  const kids = pageIds.map((id) => `${id} 0 R`).join(" ");
  objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  const contentIds: number[] = [];
  pages.forEach((_, index) => {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    contentIds.push(contentId);
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`;
  });
  pages.forEach((text, index) => {
    const contentId = 4 + index * 2;
    const stream = `BT /F1 32 Tf 72 700 Td (${text}) Tj ET`;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  objects[fontId] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    const body = objects[id];
    if (body === undefined) continue;
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${body}\nendobj\n`;
  }
  const xrefAt = pdf.length;
  const size = objects.length;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let id = 1; id < size; id++) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

// --- seed data ---------------------------------------------------------------

const TITLES = {
  glucose: "Glucose log review",
  toolrun: "Tool run complete",
  math: "Math notes",
  longTitle:
    "Quarterly review of continuous glucose monitoring adherence across the whole cohort with quarterly follow-up calls and written summaries for every participant in the study arm",
  running: "Long analysis",
  question: "Data questions",
  streamer: "Streaming demo",
  stopTarget: "Stop target",
  survey: "Survey data",
  firstLoadA: "First load A",
  firstLoadB: "First load B",
  firstLoadC: "First load C",
  firstLoadFormSend: "First load form on the sending page",
  firstLoadFormMid: "First load form on a page opened before the ask",
  firstLoadFormOpen: "First load form on a page opened after the ask",
  firstLoadSubSend: "First load subagent on the sending page",
  firstLoadSubMid: "First load subagent on a page opened mid-run",
  firstLoadFormCopy: "First load form from the copy's own frame",
  firstLoadSubCopy: "First load subagent from the copy's own frame",
  firstLoadCopySlow: "First load copy's request held",
  firstLoadCopyLost: "First load copy's first request lost",
  firstLoadCopyGate: "First load copy asked once the stream opens",
};

// One inline fraction, one root, and one matrix — enough to see whether the
// sanitizer leaves the math readable after stripping KaTeX's inline styles.
const MATH_TEXT =
  "The estimate is $\\frac{a}{b + \\sqrt{c}}$ and the matrix is $$M = \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$$ in plain notation.";

// The hostile Markdown a preview must render without executing or loading
// anything: a script tag, a javascript: link, a data: link, and two remote
// references. Nothing here may reach the network or the DOM as live HTML.
const HOSTILE_MARKDOWN = [
  "# Field notes",
  "",
  "<script>window.__deskPwned = true;</script>",
  "",
  "A **bold** claim and a [scripted link](javascript:alert(1)).",
  "",
  "[a data link](data:text/html;base64,PHNjcmlwdD4=)",
  "",
  "![remote](https://example.invalid/pixel.png)",
  "",
  '<img src="https://example.invalid/x.png" onerror="window.__deskPwned = true">',
  "",
  "Done.",
].join("\n");

const WIDE_CSV = [
  "site,visit,subject,arm,glucose,weight,systolic,diastolic,steps,sleep,notes,reviewer",
  "north,1,subj-01,drug,5.5,70.2,120,80,6400,7.1,ok,ada",
  "north,2,subj-01,drug,5.7,70.0,118,78,7100,7.3,ok,ada",
  "south,1,subj-02,placebo,5.9,80.1,126,84,5200,6.4,ok,bob",
].join("\n");

// --- seeding -------------------------------------------------------------------

// Seeding is idempotent: the mobile project's worker re-runs it against the
// same mocks, where every session already exists.
async function seedSession(mockUrl: string, seed: ConversationSeed, dir: string): Promise<void> {
  const existing = await control<{ id: string } | null>(mockUrl, "session", { id: seed.id });
  if (existing !== null) return;
  await control(mockUrl, "seed", { id: seed.id, directory: dir, title: seed.title });
}

/** Scripts a session and starts a turn through the Desk API. */
async function startTurn(
  env: DeskEnv,
  seed: ConversationSeed,
  script: { scenario: string } | { steps: unknown[] },
  clientMessageId: string,
): Promise<void> {
  const payload =
    "scenario" in script
      ? { sessionId: seed.id, scenario: script.scenario }
      : { sessionId: seed.id, steps: script.steps };
  await control(env.mocks.demo, "script", payload);
  const response = await fetch(
    `${env.baseUrl}api/projects/${encodeURIComponent(seed.project)}/conversations/${seed.id}/messages`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.tokens.demo}`,
      },
      body: JSON.stringify({ text: `Start ${seed.id}.`, clientMessageId }),
    },
  );
  if (!response.ok) throw new Error(`prompt for ${seed.id} failed: ${response.status}`);
}

/**
 * Waits until the turn started for `clientMessageId` has fully ended. The
 * session's `outcome` field cannot be polled for this: it is only written at
 * a turn's end and never cleared, so a later turn's poll would read the
 * previous turn's "succeeded" and pass while the new turn is still queued.
 * The assistant message itself is the honest signal: it closes with a finish
 * only when the turn is done.
 */
async function awaitTurnEnd(
  env: DeskEnv,
  seed: ConversationSeed,
  clientMessageId: string,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const session = await control<{
          messages: Array<{ id: string; type: string; finish?: string }>;
        } | null>(env.mocks.demo, "session", { id: seed.id });
        const messages = session?.messages ?? [];
        const at = messages.findIndex((message) => message.id === clientMessageId);
        if (at === -1) return "queued";
        // A turn can close one assistant message for its tool calls and open
        // another for the closing prose; the last one carries the final finish.
        const reply = [...messages.slice(at + 1)]
          .reverse()
          .find((message) => message.type === "assistant");
        return reply?.finish ?? "streaming";
      },
      { timeout: 30_000 },
    )
    .toBe("stop");
}

/** Starts a scripted turn and waits until it ends successfully. */
async function completeTurn(
  env: DeskEnv,
  seed: ConversationSeed,
  scenario: string,
  clientMessageId: string,
): Promise<void> {
  await startTurn(env, seed, { scenario }, clientMessageId);
  await awaitTurnEnd(env, seed, clientMessageId);
}

async function waitForReady(env: DeskEnv, token: string): Promise<void> {
  await expect
    .poll(async () => {
      const response = await apiGet(env, token, "me");
      const body = (await response.json()) as { opencode?: { state?: string } };
      return body.opencode?.state ?? "unknown";
    })
    .toBe("ready");
}

async function prepare(): Promise<DeskEnv> {
  const rawBase = process.env.BASE_URL;
  const workDir = process.env.E2E_WORK_DIR;
  const mocks = process.env.E2E_MOCK_URLS;
  if (rawBase === undefined || workDir === undefined || mocks === undefined) {
    throw new Error("the suite needs BASE_URL, E2E_WORK_DIR and E2E_MOCK_URLS from scripts/e2e.sh");
  }
  const baseUrl = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  const [demoMock, otherMock] = JSON.parse(mocks) as [string, string];
  const demo: DeskUser = { username: "demo", password: "demo-pass", id: "01" };
  const other: DeskUser = { username: "other", password: "other-pass", id: "02" };

  const dirOf = (user: "demo" | "other", projectId: string): string =>
    `${workDir}/home/user-${user === "demo" ? "01" : "02"}/workspace/${projectId}`;

  const projects = { default: "default", diabetes: "Diabetes research", statistics: "statistics" };
  const tokens = {
    demo: await apiLogin({ baseUrl }, demo),
    other: await apiLogin({ baseUrl }, other),
  };
  const env: DeskEnv = {
    baseUrl,
    workDir,
    mocks: { demo: demoMock, other: otherMock },
    users: { demo, other },
    projects,
    conversations: {
      glucose: { id: "ses_glucose01", title: TITLES.glucose, project: projects.diabetes },
      toolrun: { id: "ses_toolrun1", title: TITLES.toolrun, project: projects.diabetes },
      math: { id: "ses_math0001", title: TITLES.math, project: projects.diabetes },
      longTitle: { id: "ses_longti01", title: TITLES.longTitle, project: projects.diabetes },
      running: { id: "ses_hang0001", title: TITLES.running, project: projects.diabetes },
      stopTarget: { id: "ses_stoptest1", title: TITLES.stopTarget, project: projects.diabetes },
      question: { id: "ses_ask00001", title: TITLES.question, project: projects.diabetes },
      streamer: { id: "ses_stream01", title: TITLES.streamer, project: projects.diabetes },
      survey: { id: "ses_stats001", title: TITLES.survey, project: projects.statistics },
      firstLoadA: { id: "ses_fxloada1", title: TITLES.firstLoadA, project: projects.diabetes },
      firstLoadB: { id: "ses_fxloadb1", title: TITLES.firstLoadB, project: projects.diabetes },
      firstLoadC: { id: "ses_fxloadc1", title: TITLES.firstLoadC, project: projects.diabetes },
      firstLoadFormSend: {
        id: "ses_formsend1",
        title: TITLES.firstLoadFormSend,
        project: projects.diabetes,
      },
      firstLoadFormMid: {
        id: "ses_formmid01",
        title: TITLES.firstLoadFormMid,
        project: projects.diabetes,
      },
      firstLoadFormOpen: {
        id: "ses_formopen1",
        title: TITLES.firstLoadFormOpen,
        project: projects.diabetes,
      },
      firstLoadSubSend: {
        id: "ses_subsend01",
        title: TITLES.firstLoadSubSend,
        project: projects.diabetes,
      },
      firstLoadSubMid: {
        id: "ses_submid001",
        title: TITLES.firstLoadSubMid,
        project: projects.diabetes,
      },
      firstLoadFormCopy: {
        id: "ses_formgt01",
        title: TITLES.firstLoadFormCopy,
        project: projects.diabetes,
      },
      firstLoadSubCopy: {
        id: "ses_subgate1",
        title: TITLES.firstLoadSubCopy,
        project: projects.diabetes,
      },
      firstLoadCopySlow: {
        id: "ses_copysl01",
        title: TITLES.firstLoadCopySlow,
        project: projects.diabetes,
      },
      firstLoadCopyLost: {
        id: "ses_copylo01",
        title: TITLES.firstLoadCopyLost,
        project: projects.diabetes,
      },
      firstLoadCopyGate: {
        id: "ses_copygt01",
        title: TITLES.firstLoadCopyGate,
        project: projects.diabetes,
      },
    },
    files: {
      markdown: "notes.md",
      csv: "table.csv",
      text: "readme.txt",
      pdf: "report.pdf",
      svg: "diagram.svg",
      image: "picture.png",
    },
    dirOf,
    tokens,
  };

  const createProject = async (name: string): Promise<void> => {
    const response = await fetch(`${baseUrl}api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.demo}` },
      body: JSON.stringify({ name }),
    });
    if (!response.ok && response.status !== 409) {
      throw new Error(`creating project ${name} failed: ${response.status}`);
    }
  };
  await createProject(projects.diabetes);
  await createProject(projects.statistics);

  await waitForReady(env, tokens.demo);
  await waitForReady(env, tokens.other);

  const diabetesDir = dirOf("demo", projects.diabetes);

  // The first-load specs' own idle conversations, created before every other
  // seeded conversation: one per test, so a stopped or failed test leaves its
  // turn running where the next test's prompt can never steer into it, and
  // the older conversations keep their positions in the sidebar's five most
  // recent links.
  await seedSession(demoMock, env.conversations.firstLoadA, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadB, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadC, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadFormSend, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadFormMid, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadFormOpen, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadSubSend, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadSubMid, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadFormCopy, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadSubCopy, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadCopySlow, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadCopyLost, diabetesDir);
  await seedSession(demoMock, env.conversations.firstLoadCopyGate, diabetesDir);

  const completed: Array<[ConversationSeed, string]> = [
    [env.conversations.glucose, "SIMPLE_REPLY"],
    [env.conversations.toolrun, "TOOL_THEN_REPLY"],
    [env.conversations.survey, "SIMPLE_REPLY"],
    [env.conversations.longTitle, "SIMPLE_REPLY"],
  ];
  for (const [seed, scenario] of completed) {
    await seedSession(
      demoMock,
      seed,
      seed.project === projects.statistics ? dirOf("demo", seed.project) : diabetesDir,
    );
    await completeTurn(env, seed, scenario, `msg_${seed.id.slice(4)}0`);
  }

  // The math conversation: a plain reply first, then a second turn with math.
  await seedSession(demoMock, env.conversations.math, diabetesDir);
  await completeTurn(env, env.conversations.math, "SIMPLE_REPLY", "msg_math00010");
  await completeTurn(env, env.conversations.math, "SIMPLE_REPLY", "msg_math00020");
  {
    const seed = env.conversations.math;
    await control(demoMock, "script", {
      sessionId: seed.id,
      steps: [{ type: "text", text: MATH_TEXT }],
    });
    const response = await fetch(
      `${baseUrl}api/projects/${encodeURIComponent(seed.project)}/conversations/${seed.id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tokens.demo}` },
        body: JSON.stringify({ text: "Show the formula.", clientMessageId: "msg_math00030" }),
      },
    );
    if (!response.ok) throw new Error(`math prompt failed: ${response.status}`);
    await awaitTurnEnd(env, seed, "msg_math00030");
  }

  // One running forever (until Stop), one paused on a pending question, and
  // one idle streamer that specs script themselves.
  await seedSession(demoMock, env.conversations.running, diabetesDir);
  await control(demoMock, "setBehavior", {
    sessionId: env.conversations.running.id,
    behavior: "hang",
  });
  await startTurn(env, env.conversations.running, { scenario: "SIMPLE_REPLY" }, "msg_hangsta10");

  await seedSession(demoMock, env.conversations.question, diabetesDir);
  await startTurn(env, env.conversations.question, { scenario: "ASK_QUESTION" }, "msg_ask00010");
  await expect
    .poll(
      async () =>
        await control<{ forms: { id: string }[] }>(demoMock, "session", {
          id: env.conversations.question.id,
        }).then((session) => session?.forms?.length ?? 0),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);

  await seedSession(demoMock, env.conversations.streamer, diabetesDir);

  // A second hanging turn that the Stop spec interrupts; the canonical running
  // conversation above stays running for the list and sidebar specs.
  await seedSession(demoMock, env.conversations.stopTarget, diabetesDir);
  await control(demoMock, "setBehavior", {
    sessionId: env.conversations.stopTarget.id,
    behavior: "hang",
  });
  await startTurn(
    env,
    env.conversations.stopTarget,
    { scenario: "SIMPLE_REPLY" },
    "msg_stoptest10",
  );

  // Files of the statistics project, written straight into the workspace.
  const statsDir = dirOf("demo", projects.statistics);
  await mkdir(statsDir, { recursive: true });
  await writeFile(`${statsDir}/${env.files.markdown}`, HOSTILE_MARKDOWN, "utf8");
  await writeFile(`${statsDir}/${env.files.csv}`, WIDE_CSV, "utf8");
  await writeFile(
    `${statsDir}/${env.files.text}`,
    "Survey field log\n----------------\nWeek 1: collected 42 records.\nWeek 2: collected 57 records.\n",
    "utf8",
  );
  await writeFile(
    `${statsDir}/${env.files.pdf}`,
    pdfBytes(["Report overview", "Method detail", "Results table"]),
  );
  await writeFile(
    `${statsDir}/${env.files.svg}`,
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#e6f2ea"/><text x="12" y="34" font-size="14" fill="#204030">SVG diagram</text></svg>',
    "utf8",
  );
  await writeFile(`${statsDir}/${env.files.image}`, pngBytes(96, 48, [42, 122, 84]));

  return env;
}

/**
 * Seeds a conversation whose stored history is longer than one page of the
 * pinned server (50): 120 messages, 60 user and 60 assistant, every text
 * unique. It lives in a project of its own, so the canonical projects' seeded
 * counts stay untouched. Returns the seed the spec opens. Idempotent.
 */
export async function seedLongConversation(env: DeskEnv): Promise<ConversationSeed> {
  const project = "Long history";
  const response = await fetch(`${env.baseUrl}api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
    body: JSON.stringify({ name: project }),
  });
  if (!response.ok && response.status !== 409) {
    throw new Error(`creating the long-history project failed: ${response.status}`);
  }
  const seed: ConversationSeed = {
    id: "ses_longh001",
    title: "A long conversation",
    project,
  };
  const existing = await control<{ id: string } | null>(env.mocks.demo, "session", {
    id: seed.id,
  });
  if (existing !== null) return seed;
  await control(env.mocks.demo, "seed", {
    id: seed.id,
    directory: env.dirOf("demo", project),
    title: seed.title,
  });
  const messages: unknown[] = [];
  for (let n = 1; n <= 120; n += 1) {
    const id = `msg_hist${String(n).padStart(4, "0")}`;
    const text =
      n % 2 === 1 ? `question ${n} of one hundred twenty` : `answer ${n} of one hundred twenty`;
    messages.push(
      n % 2 === 1
        ? { id, type: "user", time: { created: 1_000_000 + n }, text }
        : {
            id,
            type: "assistant",
            time: { created: 1_000_000 + n, completed: 1_000_100 + n },
            content: [{ type: "text", text }],
            finish: "stop",
          },
    );
  }
  await control(env.mocks.demo, "seedMessages", { sessionId: seed.id, messages });
  return seed;
}

let prepared: Promise<DeskEnv> | null = null;

/** The canonical dataset, seeded once per suite run. */
export function deskEnv(): Promise<DeskEnv> {
  prepared ??= prepare();
  return prepared;
}

export function statusGit(cwd: string, ...args: string[]) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=Researcher", "-c", "user.email=researcher@example.com", ...args],
    {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    },
  );
  if (result.status !== 0) throw new Error(`Git ${args[0]} failed: ${result.stderr}`);
  return result.stdout.trim();
}

export async function createGitProject(env: DeskEnv, project: string) {
  const response = await fetch(`${env.baseUrl}api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
    body: JSON.stringify({ name: project }),
  });
  if (!response.ok) throw new Error(`Could not create ${project}: ${response.status}`);
  const directory = env.dirOf("demo", project);
  statusGit(directory, "commit", "--allow-empty", "-m", "Start research");
  statusGit(directory, "branch", "-M", "main");
  return directory;
}

export function divergeBranches(env: DeskEnv, directory: string) {
  const remote = join(env.workDir, "research.git");
  const peer = join(env.workDir, "research-peer");
  statusGit(env.workDir, "init", "--bare", "-b", "main", remote);
  statusGit(directory, "remote", "add", "origin", remote);
  statusGit(directory, "push", "-u", "origin", "main");
  statusGit(env.workDir, "clone", remote, peer);
  statusGit(peer, "commit", "--allow-empty", "-m", "Peer review");
  statusGit(peer, "push");
  statusGit(directory, "fetch", "origin");
  statusGit(directory, "commit", "--allow-empty", "-m", "Summarize survey results");
  // Only the local bare repository was contacted. Desk must not fetch this URL.
  statusGit(
    directory,
    "remote",
    "set-url",
    "origin",
    "https://demo-user:s3cret@example.com/nemo/research.git",
  );
  return statusGit(directory, "rev-parse", "HEAD");
}

export async function seedStatusAutomations(env: DeskEnv) {
  const seed = env.conversations.glucose;
  const base = {
    status: "active",
    tz: "Europe/Berlin",
    action: { type: "prompt", prompt: "Private prompt" },
    runCount: 0,
    time: { created: Date.UTC(2026, 11, 1, 8), updated: Date.UTC(2026, 11, 2, 8) },
  };
  const daily = {
    ...base,
    id: "aut_review",
    name: "Morning review",
    trigger: { type: "cron", cron: "0 9 * * *" },
    sessionID: seed.id,
    nextDueAt: Date.UTC(2026, 11, 4, 8),
    lastRunAt: Date.UTC(2026, 11, 3, 8),
    lastOutcome: "fired",
    runCount: 2,
    expires: Date.UTC(2026, 11, 31, 8),
  };
  await control(env.mocks.demo, "setAutomations", {
    directory: env.dirOf("demo", seed.project),
    automations: [
      daily,
      {
        ...base,
        id: "aut_reminder",
        name: "Reminder",
        status: "paused",
        trigger: { type: "every", every: "5 minutes" },
        action: { type: "shell", command: "Private command" },
      },
      {
        ...base,
        id: "aut_archive",
        name: "Archive",
        status: "done",
        trigger: { type: "at", at: "2026-12-03T08:00Z" },
        action: { type: "code", code: "Private code" },
        runCount: 1,
        lastRunAt: Date.UTC(2026, 11, 3, 8),
        lastOutcome: "late",
      },
      {
        ...base,
        id: "aut_calendar",
        name: "Meeting notes",
        trigger: { type: "event", server: "calendar", event: "meeting.started" },
      },
    ],
  });
  await control(env.mocks.demo, "setAutomations", {
    directory: env.dirOf("demo", env.projects.statistics),
    automations: [{ ...daily, name: "Another project's task" }],
  });
}

export async function clearStatusAutomations(env: DeskEnv) {
  for (const project of [env.projects.diabetes, env.projects.statistics]) {
    await control(env.mocks.demo, "setAutomations", {
      directory: env.dirOf("demo", project),
      automations: [],
    });
  }
}
