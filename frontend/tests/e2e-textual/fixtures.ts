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
