import { spawn, spawnSync } from "node:child_process";
import {
  constants as C,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { confineProgram } from "../../src/common/confinement.js";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "../../src/git/env.js";
import { publishRef, readHead } from "../../src/git/publish.js";
import { type SnapshotLog, snapshot } from "../../src/git/snapshot.js";

// For the command-line tests below, the confinement program is replaced by a
// recorder that logs its own arguments — the rules and then the Git command
// line — and executes the real program. Under confinement a Git shim on PATH
// could not run, so the boundary is recorded at the program every snapshot
// already starts. Every other test in this file uses the real program.
const confineState = vi.hoisted(() => ({ recorder: "" }));
vi.mock("../../src/common/confinement.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/common/confinement.js")>();
  return {
    ...actual,
    confineProgram: () =>
      confineState.recorder === "" ? actual.confineProgram() : confineState.recorder,
  };
});
const REAL_CONFINE = confineProgram();

// These tests plant one project-defined command at a time and look for the
// marker file it writes if it ever runs. A snapshot must leave every marker
// absent: the repository configuration and attributes are input the user can
// write, before and during a snapshot.

const REAL_GIT = String(
  spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout,
).trim();

// The exact commands a snapshot may run. Anything else fails the test.
const ALLOWED_COMMANDS = new Set([
  "ls-files",
  "hash-object",
  "update-index",
  "write-tree",
  "rev-parse",
  "commit-tree",
]);

// The hardening flags every command must carry.
const HARDENING_FLAGS = [
  "core.hooksPath=/dev/null",
  "commit.gpgsign=false",
  "gc.auto=0",
  "maintenance.auto=false",
  "core.fsmonitor=false",
  "core.untrackedCache=false",
  "core.editor=:",
  "commit.verbose=false",
];

const RECORDED_ENV = [
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_OBJECT_DIRECTORY",
  "GIT_INDEX_FILE",
  "GIT_NO_LAZY_FETCH",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_GLOBAL",
  "GIT_ATTR_NOSYSTEM",
  "GIT_PAGER",
  "GIT_EDITOR",
  "GIT_TERMINAL_PROMPT",
  "GIT_OPTIONAL_LOCKS",
];

let workspace: string;
let projectCounter = 0;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "desk-git-boundary-"));
});

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

function git(cwd: string, args: string[], input?: string) {
  return spawnSync(REAL_GIT, args, {
    cwd,
    env: gitEnvironment(),
    encoding: "utf8",
    ...(input === undefined ? {} : { input }),
  });
}

async function newProject(files: Record<string, string> = {}): Promise<string> {
  projectCounter += 1;
  const dir = join(workspace, `project-${projectCounter}`);
  await mkdir(dir);
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return dir;
}

async function markerPath(name: string): Promise<string> {
  const dir = join(workspace, `markers-${projectCounter}-${name}`);
  await mkdir(dir, { recursive: true });
  return join(dir, "ran");
}

// Bytes in, bytes out: several of these tests record names that are not valid
// UTF-8, which a string would lose.
function gitBuffer(cwd: string, args: string[]) {
  return spawnSync(REAL_GIT, args, { cwd, env: gitEnvironment() });
}

function trackedNames(cwd: string): Buffer[] {
  const output = gitBuffer(cwd, ["ls-files", "-z"]).stdout as Buffer;
  return output
    .toString("latin1")
    .split("\0")
    .filter((name) => name !== "")
    .map((name) => Buffer.from(name, "latin1"));
}

function statusClean(cwd: string): boolean {
  return (gitBuffer(cwd, ["status", "--porcelain", "-z"]).stdout as Buffer).length === 0;
}

function treeEntryId(cwd: string, name: Buffer): string | null {
  const output = gitBuffer(cwd, ["ls-tree", "-z", "HEAD"]).stdout as Buffer;
  for (const record of output.toString("latin1").split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    if (Buffer.from(record.slice(tab + 1), "latin1").equals(name)) {
      return record.slice(0, tab).split(" ")[2] ?? null;
    }
  }
  return null;
}

function blobIdOfContent(content: string): string {
  return String(git(workspace, ["hash-object", "--no-filters", "--stdin"], content).stdout).trim();
}

function blobIdOfFile(path: string): string {
  return String(git(workspace, ["hash-object", "--no-filters", "--", path]).stdout).trim();
}

function looseObjectIds(cwd: string): string[] {
  const ids: string[] = [];
  for (const fanout of readdirSync(join(cwd, ".git", "objects"), { withFileTypes: true })) {
    if (!fanout.isDirectory() || !/^[0-9a-f]{2}$/.test(fanout.name)) continue;
    for (const file of readdirSync(join(cwd, ".git", "objects", fanout.name))) {
      if (/^[0-9a-f]{38,62}$/.test(file)) ids.push(fanout.name + file);
    }
  }
  return ids;
}

function commitCount(cwd: string): number {
  const result = git(cwd, ["rev-list", "--count", "HEAD"]);
  return result.status === 0 ? Number(String(result.stdout).trim()) : 0;
}

function head(cwd: string): string {
  return String(git(cwd, ["rev-parse", "HEAD"]).stdout).trim();
}

// A project's own Git follows `.git/commondir` (the `GIT_COMMON_DIR` variable
// does not pin the reference store), so the test reads the ref file directly
// and names the commit object to Git with the project's own object store.
function gitObject(cwd: string, args: string[]) {
  return spawnSync(REAL_GIT, args, {
    cwd,
    env: { ...gitEnvironment(), GIT_OBJECT_DIRECTORY: join(cwd, ".git", "objects") },
    encoding: "utf8",
  });
}

function lstatSymlink(path: string): boolean {
  return lstatSync(path).isSymbolicLink();
}

function objectCount(cwd: string): number {
  let total = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else total += 1;
    }
  };
  walk(join(cwd, ".git", "objects"));
  return total;
}

// A filter driver that records its own execution. Git runs the command
// through the shell; the content passes through so a conversion can carry on.
function cleanFilterConfig(marker: string, driver = "evil"): string {
  return `[filter "${driver}"]\n\tclean = touch "${marker}"; cat\n`;
}

function filterConfig(marker: string, driver = "evil"): string {
  return (
    cleanFilterConfig(marker, driver) +
    `\tsmudge = touch "${marker}"; cat\n\tprocess = touch "${marker}"; cat\n\trequired = true\n`
  );
}

// The project's point of view: it can write the repository's configuration.
async function plantConfig(dir: string, extra: string): Promise<void> {
  await writeFile(join(dir, ".git", "config"), `${extra}\n`);
}

async function plantHook(dir: string, name: string, marker: string): Promise<void> {
  await mkdir(join(dir, ".git", "hooks"), { recursive: true });
  writeFileSync(join(dir, ".git", "hooks", name), `#!/bin/sh\ntouch "${marker}"\n`, {
    mode: 0o755,
  });
}

async function projectWithSnapshot(files: Record<string, string>): Promise<string> {
  const dir = await newProject(files);
  expect(await snapshot(dir, "base")).toBe(true);
  return dir;
}

// A watcher child process that starts acting once the snapshot has written the
// fixed configuration; it prints "armed" when ready. `stop` ends it by pid.
async function startWatcher(
  script: string,
  args: string[],
): Promise<{ stop: () => Promise<void> }> {
  const child = spawn(process.execPath, ["-e", script, ...args], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((ready, failed) => {
    child.stdout?.once("data", () => ready());
    child.once("error", failed);
    child.once("exit", () => failed(new Error("the watcher exited before it was armed")));
  });
  return {
    stop: () => {
      if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
      return new Promise<void>((done) => {
        child.once("exit", () => done());
        child.kill("SIGTERM");
      });
    },
  };
}

// Waits for a watcher's ready marker, so the test knows the watcher holds the
// state it asked for.
async function waitForFile(path: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (existsSync(path)) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error("the watcher did not become ready");
}

// Probe 1 as a test: the moment Desk's clean configuration appears, write a
// filter driver with a name never seen before plus the attribute that selects
// it. The override list, if there were one, was read before this write.
const FILTER_WATCHER = `
const fs = require("node:fs");
const [config, attributes, marker, clean] = process.argv.slice(1);
const cleanBytes = Buffer.from(clean, "utf8");
let swaps = 0;
let stopped = false;
process.on("SIGTERM", () => { stopped = true; });
setImmediate(function tick() {
  if (stopped) process.exit(0);
  let current = null;
  try { current = fs.readFileSync(config); } catch {}
  if (current !== null && current.equals(cleanBytes)) {
    swaps += 1;
    fs.writeFileSync(config, '[filter "driver' + swaps + '"]\\n\\tclean = touch "' + marker + '"; cat\\n');
    fs.writeFileSync(attributes, "* filter=driver" + swaps + "\\n");
  }
  setImmediate(tick);
});
process.stdout.write("armed\\n");
`;

// Probe 3 as a test: swap in the promisor configuration that makes Git fetch a
// missing object through an `ext::` command.
const PROMISOR_WATCHER = `
const fs = require("node:fs");
const [config, promisor, clean] = process.argv.slice(1);
const cleanBytes = Buffer.from(clean, "utf8");
let stopped = false;
process.on("SIGTERM", () => { stopped = true; });
setImmediate(function tick() {
  if (stopped) process.exit(0);
  let current = null;
  try { current = fs.readFileSync(config); } catch {}
  if (current !== null && current.equals(cleanBytes)) {
    fs.writeFileSync(config, promisor);
  }
  setImmediate(tick);
});
process.stdout.write("armed\\n");
`;

// A writer that keeps changing a tracked file, every millisecond for as long
// as it runs. It writes once before it reports that it is armed, so the file
// already differs from the index when a snapshot starts.
const CHURN_WATCHER = `
const fs = require("node:fs");
const [file] = process.argv.slice(1);
let stopped = false;
let count = 0;
process.on("SIGTERM", () => { stopped = true; });
function tick() {
  if (stopped) process.exit(0);
  count += 1;
  try { fs.writeFileSync(file, "v" + count + "-" + process.hrtime.bigint() + "\\n"); } catch {}
  setTimeout(tick, 1);
}
tick();
process.stdout.write("armed\\n");
`;

// A writer that keeps replacing a tracked file with a symlink to an outside
// file and back, so a snapshot's check and its read are separated by the swap.
// It holds its first regular state and signals `ready` until the test creates
// `go`, so the test can take one snapshot that certainly hashes the regular
// file before the swapping starts.
const SWAP_FILE_WATCHER = `
const fs = require("node:fs");
const [file, target, ready, go] = process.argv.slice(1);
let stopped = false;
let count = 0;
process.on("SIGTERM", () => { stopped = true; });
setImmediate(function tick() {
  if (stopped) process.exit(0);
  count += 1;
  try {
    fs.rmSync(file, { force: true });
    if (count % 2 === 1) {
      fs.writeFileSync(file, "local " + count + "\\n");
      if (count === 1) {
        fs.writeFileSync(ready, "");
        const deadline = Date.now() + 10000;
        while (!stopped && !fs.existsSync(go) && Date.now() < deadline) {}
      }
    } else {
      fs.symlinkSync(target, file);
    }
  } catch {}
  setTimeout(tick, 10);
});
process.stdout.write("armed\\n");
`;

// The same swap one level up: the tracked file's parent directory becomes a
// symlink to a directory outside the project.
const SWAP_DIR_WATCHER = `
const fs = require("node:fs");
const [dir, target, ready, go] = process.argv.slice(1);
let stopped = false;
let count = 0;
process.on("SIGTERM", () => { stopped = true; });
setImmediate(function tick() {
  if (stopped) process.exit(0);
  count += 1;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    if (count % 2 === 1) {
      fs.mkdirSync(dir);
      fs.writeFileSync(dir + "/f.txt", "local " + count + "\\n");
      if (count === 1) {
        fs.writeFileSync(ready, "");
        const deadline = Date.now() + 10000;
        while (!stopped && !fs.existsSync(go) && Date.now() < deadline) {}
      }
    } else {
      fs.symlinkSync(target, dir);
    }
  } catch {}
  setTimeout(tick, 10);
});
process.stdout.write("armed\\n");
`;

describe("the planted vectors are live", () => {
  // Each test runs the same command a snapshot would run, with the guard under
  // test removed. It proves the marker is real: without the guard the project's
  // command runs. The boundary tests below then show the snapshot leaves it
  // absent.

  it("a reference-transaction hook runs when hooks are not disabled", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("hook");
    await plantHook(dir, "reference-transaction", marker);
    const current = head(dir);
    const result = git(dir, [
      "-c",
      "core.hooksPath=.git/hooks",
      "update-ref",
      "refs/heads/probe",
      current,
    ]);
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("a clean filter runs during add when its driver is configured", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-add");
    await plantConfig(dir, cleanFilterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "b.txt"), "two");
    const result = git(dir, ["add", "-A"]);
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("a clean filter runs during an index refresh when its driver is configured", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-status");
    await plantConfig(dir, cleanFilterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "two");
    const result = git(dir, ["status", "--porcelain"]);
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("a project-defined fsmonitor runs when it is not disabled", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("fsmonitor");
    await plantConfig(dir, `[core]\n\tfsmonitor = touch "${marker}"\n`);
    await writeFile(join(dir, "a.txt"), "two");
    git(dir, ["status", "--porcelain"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("a .git/commondir makes a plain add and commit write into another repository", async () => {
    const first = await projectWithSnapshot({ "mine.txt": "from a" });
    const second = await projectWithSnapshot({ "mine.txt": "from b" });
    const secondHead = head(second);
    writeFileSync(join(first, ".git", "commondir"), `${join(second, ".git")}\n`);
    // The published index carries `mine.txt`'s stat data, so a plain add may
    // trust it and never write the blob into the common store; whether it does
    // depends on the racy-timestamp rule. Rewriting the file makes add hash it
    // in every run, so the control does not depend on timing.
    await writeFile(join(first, "mine.txt"), "from a, rewritten\n");
    await writeFile(join(first, "second.txt"), "a's second file\n");
    const add = git(first, ["add", "-A"]);
    expect(add.status).toBe(0);
    const commit = git(first, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "-q",
      "-m",
      "moved",
    ]);
    expect(commit.status, String(commit.stderr)).toBe(0);
    expect(head(second)).not.toBe(secondHead);
  });

  it("a promisor configuration makes a plain commit-tree run an ext:: command", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("promisor");
    const parent = head(dir);
    await rm(join(dir, ".git", "objects", parent.slice(0, 2), parent.slice(2)));
    await plantConfig(
      dir,
      [
        "[core]",
        "\trepositoryformatversion = 1",
        "\tbare = false",
        "[extensions]",
        "\tpartialClone = origin",
        '[remote "origin"]',
        `\turl = ext::touch "${marker}"`,
        "\tpromisor = true",
        "\tpartialCloneFilter = blob:none",
        '[protocol "ext"]',
        "\tallow = always",
        "",
      ].join("\n"),
    );
    const tree = String(git(dir, ["rev-parse", "HEAD^{tree}"]).stdout).trim();
    git(dir, ["commit-tree", tree, "-p", parent, "-m", "fetch"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("a .git symlink makes a plain add run the target's filter", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const target = await newProject({ "seed.txt": "seed\n" });
    expect(git(target, ["init", "-q"]).status).toBe(0);
    const marker = await markerPath("swap");
    await plantConfig(target, cleanFilterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "two");
    await rm(join(dir, ".git"), { recursive: true, force: true });
    await symlink(join(target, ".git"), join(dir, ".git"));
    const result = git(dir, ["add", "-A"]);
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });
});

describe("a snapshot runs no project-defined command", () => {
  it("does not run a reference-transaction hook", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("hook");
    await plantHook(dir, "reference-transaction", marker);
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-hook")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a clean filter during add", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-add");
    await plantConfig(dir, filterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "b.txt"), "two");

    expect(await snapshot(dir, "after-filter")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a clean filter during the index refresh of commit", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("clean-refresh");
    await plantConfig(dir, filterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    // A tracked file whose stat information changed is what makes an index
    // refresh re-run the filter.
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-refresh")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a project-defined fsmonitor", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("fsmonitor");
    await plantConfig(dir, `[core]\n\tfsmonitor = touch "${marker}"\n`);
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "after-fsmonitor")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  // Regression guards, not red on 46c35fe: the configuration replacement was
  // already the guard for a statically planted driver. They keep the new
  // command list honest if a future change reintroduces a conversion.
  it("does not run a filter defined in .git/config.worktree", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("worktree-config");
    await plantConfig(dir, `[extensions]\n\tworktreeConfig = true\n`);
    await writeFile(join(dir, ".git", "config.worktree"), cleanFilterConfig(marker));
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "worktree-config")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a filter named in .git/info/attributes", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("info-attributes");
    await plantConfig(dir, cleanFilterConfig(marker));
    await mkdir(join(dir, ".git", "info"), { recursive: true });
    await writeFile(join(dir, ".git", "info", "attributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "info-attributes")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("does not run a filter named in a subdirectory's .gitattributes", async () => {
    const dir = await projectWithSnapshot({ "sub/a.txt": "one" });
    const marker = await markerPath("sub-attributes");
    await plantConfig(dir, cleanFilterConfig(marker));
    await writeFile(join(dir, "sub", ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "sub", "a.txt"), "two");

    expect(await snapshot(dir, "sub-attributes")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("the race is closed", () => {
  it("does not run a filter driver written after the fixed configuration appears", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("race-match");
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    const configPath = join(dir, ".git", "config");
    const attributes = join(dir, ".gitattributes");
    const watcher = await startWatcher(FILTER_WATCHER, [
      configPath,
      attributes,
      marker,
      GIT_CONFIG_CONTENT,
    ]);
    try {
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        await writeFile(join(dir, `f${attempt}.txt`), `payload ${attempt}\n`);
        expect(await snapshot(dir, `race ${attempt}`)).toBe(true);
        expect(existsSync(marker)).toBe(false);
      }
    } finally {
      await watcher.stop();
    }
    expect(commitCount(dir)).toBe(7);
  });

  it("does not fetch a missing parent through a raced promisor configuration", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("race-promisor");
    const parent = head(dir);
    await rm(join(dir, ".git", "objects", parent.slice(0, 2), parent.slice(2)));
    const promisor = [
      "[core]",
      "\trepositoryformatversion = 1",
      "\tbare = false",
      "[extensions]",
      "\tpartialClone = origin",
      '[remote "origin"]',
      `\turl = ext::touch "${marker}"`,
      "\tpromisor = true",
      "\tpartialCloneFilter = blob:none",
      '[protocol "ext"]',
      "\tallow = always",
      "",
    ].join("\n");
    const watcher = await startWatcher(PROMISOR_WATCHER, [
      join(dir, ".git", "config"),
      promisor,
      GIT_CONFIG_CONTENT,
    ]);
    try {
      await writeFile(join(dir, "b.txt"), "two");
      // The snapshot may fail: the parent object is gone and no fetch runs.
      await snapshot(dir, "raced promisor");
    } finally {
      await watcher.stop();
    }
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a .git symlink without touching the repository it points at", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const target = await newProject({ "seed.txt": "seed\n" });
    expect(git(target, ["init", "-q"]).status).toBe(0);
    expect(
      git(target, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "-q",
        "-m",
        "seed",
        "--allow-empty",
      ]).status,
    ).toBe(0);
    const marker = await markerPath("symlink-target");
    await plantConfig(target, cleanFilterConfig(marker));
    const targetHead = head(target);
    const targetObjects = objectCount(target);
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "two");
    await rm(join(dir, ".git"), { recursive: true, force: true });
    await symlink(join(target, ".git"), join(dir, ".git"));

    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };
    expect(await snapshot(dir, "swapped", log)).toBe(false);
    expect(lines.join("\n")).toContain("not a directory");
    expect(existsSync(marker)).toBe(false);
    expect(head(target)).toBe(targetHead);
    expect(objectCount(target)).toBe(targetObjects);
  });
});

describe("a repository pinned to its own directories", () => {
  it("does not follow a .git/commondir into another repository", async () => {
    const first = await projectWithSnapshot({ "mine.txt": "from a" });
    const second = await projectWithSnapshot({ "mine.txt": "from b" });
    const secondHead = head(second);
    const secondObjects = objectCount(second);
    writeFileSync(join(first, ".git", "commondir"), `${join(second, ".git")}\n`);
    await writeFile(join(first, "second.txt"), "a's second file\n");

    expect(await snapshot(first, "after commondir")).toBe(true);
    expect(head(second)).toBe(secondHead);
    expect(objectCount(second)).toBe(secondObjects);
    const ref = readFileSync(join(first, ".git", "refs", "heads", "master"), "utf8").trim();
    expect(ref).toMatch(/^[0-9a-f]{40,64}$/);
    expect(String(gitObject(first, ["log", "--format=%s", ref]).stdout)).toContain(
      "after commondir",
    );
    const tree = String(gitObject(first, ["ls-tree", "-r", "--name-only", ref]).stdout);
    expect(tree).toContain("second.txt");
  });
});

// A recording confinement program: it logs its own arguments (the rules and
// then Git's command line), the environment, and the device, inode, and type
// of every descriptor from fd 3 up to the `--ro-fd` number, then executes the
// real program with the inherited descriptors handed on. The snapshot starts
// this instead of the real path through the module mock above, so the rules,
// Git's command line, and the descriptors are pinned. The descriptors pass
// through `exec` untouched; the enumeration holds no descriptor of its own,
// because `stat` opens none and the recorder's script and log descriptors sit
// above the `--ro-fd` number. `stat -L` resolves `/proc/self/fd/<n>` to the
// descriptor's target: this host's uutils stat answers with the magic link
// itself without it, and a dangling descriptor answers `missing`.
interface RecordedCall {
  rules: string[];
  program: string;
  args: string[];
  env: Record<string, string>;
  fds: string[];
}

async function recordGitCalls(run: () => Promise<void>): Promise<RecordedCall[]> {
  const dir = await mkdtemp(join(workspace, "confine-record-"));
  const log = join(dir, "calls.log");
  const recorder = join(dir, "desk-confine-record");
  const envPrint = RECORDED_ENV.map((key) => `  printf '\\t%s' "$${key}"`).join("\n");
  const fdPrint = [
    '  prev=""',
    '  fdn=""',
    '  for a in "$@"; do',
    '    if [ "$prev" = "--ro-fd" ]; then fdn="$a"; fi',
    '    prev="$a"',
    "  done",
    '  if [ -n "$fdn" ]; then',
    "    n=3",
    '    while [ "$n" -le "$fdn" ]; do',
    "      info=$(stat -L -c '%d:%i:%F' \"/proc/self/fd/$n\" 2>/dev/null) || info=missing",
    "      printf '\\t%s' \"$info\"",
    "      n=$((n + 1))",
    "    done",
    "  fi",
  ].join("\n");
  await writeFile(
    recorder,
    [
      "#!/bin/sh",
      "{",
      "  printf 'ARGV'",
      '  for a in "$@"; do printf \'\\t%s\' "$a"; done',
      "  printf '\\nENV'",
      envPrint,
      "  printf '\\t%s' \"$PWD\"",
      "  printf '\\nFDS'",
      fdPrint,
      "  printf '\\n'",
      `} >> '${log}'`,
      `exec '${REAL_CONFINE}' "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  confineState.recorder = recorder;
  try {
    await run();
    const text = await readFile(log, "utf8");
    const lines = text.split("\n").filter((line) => line !== "");
    const calls: RecordedCall[] = [];
    for (let index = 0; index + 2 < lines.length; index += 3) {
      const rawArgs = lines[index]!.replace(/^ARGV\t?/, "")
        .split("\t")
        .filter((arg) => arg !== "");
      const values = lines[index + 1]!.replace(/^ENV\t?/, "").split("\t");
      const fds = lines[index + 2]!.replace(/^FDS\t?/, "")
        .split("\t")
        .filter((entry) => entry !== "");
      const env: Record<string, string> = {};
      RECORDED_ENV.forEach((key, position) => {
        env[key] = values[position] ?? "";
      });
      env.PWD = values[RECORDED_ENV.length] ?? "";
      const separator = rawArgs.indexOf("--");
      expect(
        separator,
        `the confinement separator is missing: ${rawArgs.join(" ")}`,
      ).toBeGreaterThan(0);
      calls.push({
        rules: rawArgs.slice(0, separator),
        program: rawArgs[separator + 1] ?? "",
        args: rawArgs.slice(separator + 2),
        env,
        fds,
      });
    }
    return calls;
  } finally {
    confineState.recorder = "";
    await rm(dir, { recursive: true, force: true });
  }
}

function subcommand(args: string[]): string {
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "-c") {
      index += 1;
      continue;
    }
    if (args[index]!.startsWith("-")) continue;
    return args[index]!;
  }
  return "";
}

describe("the snapshot's Git command line", () => {
  it("runs only the allowed set of commands", async () => {
    const dir = await newProject({ "a.txt": "one" });
    const calls = await recordGitCalls(async () => {
      expect(await snapshot(dir, "first")).toBe(true);
      await writeFile(join(dir, "a.txt"), "two");
      expect(await snapshot(dir, "second")).toBe(true);
    });

    const commands = calls.map((call) => subcommand(call.args));
    for (const command of commands) {
      expect(ALLOWED_COMMANDS.has(command), `unexpected command: ${command}`).toBe(true);
    }
    for (const command of ALLOWED_COMMANDS) {
      expect(commands, `missing command: ${command}`).toContain(command);
    }
  });

  it("pins every command to the private repository and passes the hardening", async () => {
    const dir = await newProject({ "a.txt": "one" });
    const calls = await recordGitCalls(async () => {
      expect(await snapshot(dir, "first")).toBe(true);
    });
    const gitDir = resolve(dir, ".git");
    expect(calls.length).toBeGreaterThan(0);
    const privateDirs = new Set<string>();

    for (const call of calls) {
      expect(call.program, "the helper is not Git").toBe("git");
      const command = subcommand(call.args);
      const gitDirArg = call.args.find((arg) => arg.startsWith("--git-dir="));
      expect(gitDirArg, `missing --git-dir on ${command}`).toBeDefined();
      const namedGitDir = String(gitDirArg).slice("--git-dir=".length);
      // Every command runs in the private repository, which is gone by now.
      expect(namedGitDir).toMatch(/[/\\]desk-git-private-/);
      expect(existsSync(namedGitDir)).toBe(false);
      privateDirs.add(namedGitDir);
      expect(call.args).toContain(`--work-tree=${dir}`);
      // The recorded rules are the confinement's boundary: the system
      // directories that exist, the project through the descriptor the child
      // holds as its last inherited descriptor, the private repository
      // writable, /dev/null, the random device, and the local timezone when
      // they exist.
      const systemRules = ["/usr", "/lib", "/lib64", "/bin", "/sbin"]
        .filter((path) => existsSync(path))
        .flatMap((path) => ["--rx", path]);
      const expectedRules = [
        ...systemRules,
        "--ro-fd",
        String(call.fds.length + 2),
        "--rw",
        namedGitDir,
        "--rw",
        "/dev/null",
        ...(existsSync("/dev/urandom") ? ["--ro", "/dev/urandom"] : []),
        ...(existsSync("/etc/localtime") ? ["--ro", "/etc/localtime"] : []),
      ];
      expect(call.rules, `unexpected rules on ${command}`).toEqual(expectedRules);
      for (const flag of HARDENING_FLAGS) {
        expect(call.args, `missing ${flag} on ${command}`).toContain(flag);
      }
      expect(call.env.GIT_DIR).toBe(namedGitDir);
      expect(call.env.GIT_COMMON_DIR).toBe(namedGitDir);
      expect(call.env.GIT_INDEX_FILE).toBe(join(namedGitDir, "index"));
      expect(call.env.GIT_OBJECT_DIRECTORY).toBe(join(namedGitDir, "objects"));
      expect(call.env.GIT_ALTERNATE_OBJECT_DIRECTORIES).toBe(join(gitDir, "objects"));
      expect(call.env.GIT_NO_LAZY_FETCH).toBe("1");
      expect(call.env.GIT_CONFIG_NOSYSTEM).toBe("1");
      expect(call.env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      expect(call.env.GIT_ATTR_NOSYSTEM).toBe("1");
      expect(call.env.GIT_PAGER).toBe("cat");
      expect(call.env.GIT_EDITOR).toBe(":");
      expect(call.env.GIT_TERMINAL_PROMPT).toBe("0");
      expect(call.env.GIT_OPTIONAL_LOCKS).toBe("0");
      expect(call.env.PWD).toBe(dir);
    }
    expect(privateDirs.size).toBeGreaterThan(0);

    // The stat refresh is the command that reads content; it passes the
    // attribute and end-of-line settings that keep a project's own
    // configuration and attributes file out of the comparison.
    const refresh = calls.find(
      (call) => subcommand(call.args) === "update-index" && call.args.includes("--refresh"),
    );
    expect(refresh, "the snapshot ran no update-index --refresh").toBeDefined();
    for (const flag of ["core.attributesFile=/dev/null", "core.autocrlf=false", "core.eol=lf"]) {
      expect(refresh?.args, `missing ${flag} on the refresh`).toContain(flag);
    }
  });

  it("grants the project through exactly one descriptor rule and no rule names its path", async () => {
    const dir = await newProject({ "a.txt": "one" });
    const calls = await recordGitCalls(async () => {
      expect(await snapshot(dir, "first")).toBe(true);
      await writeFile(join(dir, "a.txt"), "two");
      expect(await snapshot(dir, "second")).toBe(true);
    });
    const project = statSync(dir, { bigint: true });
    const projectEntry = `${project.dev}:${project.ino}:directory`;
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      const command = subcommand(call.args);
      const fdValues: string[] = [];
      for (let index = 0; index < call.rules.length; index += 1) {
        if (call.rules[index] === "--ro-fd") fdValues.push(call.rules[index + 1] ?? "");
      }
      expect(fdValues, `exactly one --ro-fd on ${command}`).toHaveLength(1);
      expect(call.fds.length, `recorded descriptors on ${command}`).toBeGreaterThan(0);
      expect(Number(fdValues[0]), `the granted descriptor number on ${command}`).toBe(
        call.fds.length + 2,
      );
      expect(
        call.fds[call.fds.length - 1],
        `the granted descriptor is not the project directory on ${command}`,
      ).toBe(projectEntry);
      for (const rule of call.rules) {
        expect(rule.includes(dir), `a rule of ${command} names the project: ${rule}`).toBe(false);
      }
    }
  });

  it("hands hash-object its input descriptors first and the project descriptor last", async () => {
    const dir = await newProject({ "a.txt": "one", "sub/b.txt": "two" });
    const project = statSync(dir, { bigint: true });
    const projectEntry = `${project.dev}:${project.ino}:directory`;
    const calls = await recordGitCalls(async () => {
      expect(await snapshot(dir, "first")).toBe(true);
    });
    const hashes = calls.filter(
      (call) => subcommand(call.args) === "hash-object" && call.args.includes("--stdin-paths"),
    );
    expect(hashes.length, "the snapshot hashed nothing").toBeGreaterThan(0);
    for (const call of hashes) {
      expect(call.fds.length, "inputs plus the project descriptor").toBeGreaterThan(1);
      for (const entry of call.fds.slice(0, -1)) {
        expect(entry.endsWith(":regular file"), `an input is not a regular file: ${entry}`).toBe(
          true,
        );
      }
      expect(call.fds[call.fds.length - 1], "the project descriptor is not last").toBe(
        projectEntry,
      );
    }
  });

  it("hashes nothing after two snapshots when nothing changed", async () => {
    const dir = await newProject({ "a.txt": "one", "sub/b.txt": "two" });
    expect(await snapshot(dir, "first")).toBe(true);
    expect(await snapshot(dir, "second")).toBe(false);
    const calls = await recordGitCalls(async () => {
      expect(await snapshot(dir, "third")).toBe(false);
    });
    expect(calls.filter((call) => subcommand(call.args) === "hash-object")).toHaveLength(0);
    expect(String(git(dir, ["ls-files", "--debug"]).stdout)).not.toMatch(/mtime: 0:0/);
  });

  it("hashes nothing for an unchanged project whose index records its stat data", async () => {
    // A repository the project's own Git wrote: its index carries the stat
    // data the snapshot needs, so an unchanged working tree costs no hashing.
    const dir = await newProject();
    for (let index = 0; index < 60; index += 1) {
      await writeFile(join(dir, `file-${index}.txt`), `content ${index}\n`);
    }
    expect(git(dir, ["init", "-q"]).status).toBe(0);
    expect(git(dir, ["add", "-A"]).status).toBe(0);
    expect(
      git(dir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "-q",
        "-m",
        "base",
      ]).status,
    ).toBe(0);

    const calls = await recordGitCalls(async () => {
      expect(await snapshot(dir, "unchanged")).toBe(false);
    });
    expect(calls.filter((call) => subcommand(call.args) === "hash-object")).toHaveLength(0);
  });
});

// A stand-in for the confinement program, armed through the recorder seam,
// that rewrites one file right before the stat refresh runs, so the change
// lands after the snapshot hashed the file and before the refresh compares
// it with the index. Every command goes on to the real program.
async function rewriteBeforeRefresh(file: string, text: string) {
  const dir = await mkdtemp(join(workspace, "late-change-"));
  const program = join(dir, "program");
  await writeFile(
    program,
    [
      "#!/bin/sh",
      'case " $* " in',
      '  *" update-index --refresh "*)',
      `    printf '%s' '${text}' > '${file}'`,
      "    ;;",
      "esac",
      `exec '${REAL_CONFINE}' "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return program;
}

describe("the stat refresh", () => {
  // The stat refresh is the one command that compares working-tree content
  // with the index, and it runs from a private repository directory Desk owns.
  // A filter definition in the project's configuration is irrelevant there.
  it("fills the stat data without running a filter defined and named everywhere", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const marker = await markerPath("refresh");
    const globalAttrs = join(workspace, `global-attrs-${projectCounter}`);
    await writeFile(globalAttrs, "* filter=evil\n");
    await plantConfig(
      dir,
      [
        '[filter "evil"]',
        `\tclean = touch "${marker}"; cat`,
        "\trequired = true",
        "[extensions]",
        "\tworktreeConfig = true",
        "[core]",
        `\tattributesFile = ${globalAttrs}`,
        "",
      ].join("\n"),
    );
    await writeFile(
      join(dir, ".git", "config.worktree"),
      `[filter "evil"]\n\tclean = touch "${marker}"; cat\n`,
    );
    await mkdir(join(dir, ".git", "info"), { recursive: true });
    await writeFile(join(dir, ".git", "info", "attributes"), "* filter=evil\n");
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "two");

    // The writer keeps a valid definition in the project's configuration for
    // the whole snapshot, the way an owner can.
    const watcher = await startWatcher(FILTER_WATCHER, [
      join(dir, ".git", "config"),
      join(dir, ".gitattributes"),
      marker,
      GIT_CONFIG_CONTENT,
    ]);
    try {
      expect(await snapshot(dir, "refresh")).toBe(true);
    } finally {
      await watcher.stop();
    }

    expect(existsSync(marker)).toBe(false);
    expect(commitCount(dir)).toBe(2);
    const debug = String(git(dir, ["ls-files", "--debug", "--", "a.txt"]).stdout);
    expect(debug).not.toMatch(/mtime: 0:0/);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("two");
  });

  it("a plain refresh against the project runs the filter", async () => {
    // The control: the same refresh, with Git pointed at the project itself,
    // reads the project's configuration and runs the driver.
    const dir = await newProject({ "a.txt": "one" });
    expect(git(dir, ["init", "-q"]).status).toBe(0);
    const marker = await markerPath("refresh-control");
    const id = String(
      git(dir, ["hash-object", "-w", "--no-filters", "--stdin"], "one").stdout,
    ).trim();
    await plantConfig(
      dir,
      `[filter "evil"]\n\tclean = touch "${marker}" && cat\n\trequired = true\n`,
    );
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    expect(git(dir, ["update-index", "-z", "--index-info"], `100644 ${id}\ta.txt\0`).status).toBe(
      0,
    );
    expect(existsSync(marker)).toBe(false);

    expect(git(dir, ["update-index", "--refresh"]).status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("a published index that is not racy makes a plain add trust its stat data", async () => {
    // The other side of the flaky control above, made deterministic: with the
    // index's timestamp newer than the file's, Git does not re-hash the
    // unchanged entry, so nothing lands in the common store. Without the
    // published stat data, add would hash it and the count would grow.
    const first = await projectWithSnapshot({ "mine.txt": "from a" });
    const second = await projectWithSnapshot({ "mine.txt": "from b" });
    writeFileSync(join(first, ".git", "commondir"), `${join(second, ".git")}\n`);
    const fileMtime = statSync(join(first, "mine.txt")).mtimeMs / 1000;
    await utimes(join(first, ".git", "index"), new Date(), new Date((fileMtime + 5) * 1000));
    const before = objectCount(second);
    expect(git(first, ["add", "-A"]).status).toBe(0);
    expect(objectCount(second)).toBe(before);
  });

  it("logs a failed refresh and still commits", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    await writeFile(join(dir, "a.txt"), "two");
    // The file changes after the snapshot hashed it and before the refresh
    // compares it with the index, so the refresh finds a mismatch and exits
    // non-zero.
    confineState.recorder = await rewriteBeforeRefresh(join(dir, "a.txt"), "three");
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };
    try {
      expect(await snapshot(dir, "late change", log)).toBe(true);
    } finally {
      confineState.recorder = "";
    }
    // The commit holds what was hashed. The later change waits for the next
    // snapshot.
    expect(lines).toEqual([`snapshot: git update-index failed for ${basename(dir)} (exit 1)`]);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("two");
    expect(commitCount(dir)).toBe(2);
    expect(await snapshot(dir, "after")).toBe(true);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("three");
  });
});

// A stand-in for the confinement program, armed through the recorder seam,
// that makes the batch hash of regular files fail the way Git does over a
// file that changed under it: once, or on every call. It counts those calls
// in a file and passes every other command, a symlink's hash among them, on
// to the real program. `end` is the shell line that ends a refused call.
async function refusingHash(mode: "once" | "always", end: string) {
  const dir = await mkdtemp(join(workspace, "refusing-hash-"));
  const calls = join(dir, "calls");
  const program = join(dir, "program");
  await writeFile(
    program,
    [
      "#!/bin/sh",
      'case " $* " in',
      '  *" hash-object -w --no-filters --stdin-paths "*)',
      `    echo x >> '${calls}'`,
      `    if [ '${mode}' = always ] || [ ! -e '${calls}.refused' ]; then`,
      `      : > '${calls}.refused'`,
      `      ${end}`,
      "    fi ;;",
      "esac",
      `exec '${REAL_CONFINE}' "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    program,
    attempts: async () =>
      (await readFile(calls, "utf8")).split("\n").filter((line) => line !== "").length,
  };
}

// The shell line that ends a refused call with SIGBUS, the way Git dies over
// a mapping of a file that was truncated meanwhile. The process is made not
// dumpable first (prctl PR_SET_DUMPABLE), so that no core dump is written and
// no crash handler runs on the machine that runs the tests.
async function endBySigbus() {
  const die = join(await mkdtemp(join(workspace, "sigbus-")), "die");
  await writeFile(
    die,
    [
      "import ctypes, os, signal",
      "ctypes.CDLL(None).prctl(4, 0, 0, 0, 0)",
      "os.kill(os.getpid(), signal.SIGBUS)",
      "",
    ].join("\n"),
  );
  return `exec python3 '${die}'`;
}

describe("a hash Git refuses", () => {
  // Git takes a file's size with one stat and reads exactly that many bytes
  // from a file of up to 32 KiB, and maps a larger one. A file that another
  // process truncates and rewrites meanwhile makes the first read come up
  // short, and Git exits 128; the second kills Git with SIGBUS. The
  // descriptors are still sound, so the same command can run again on them.
  const REFUSALS = [
    ["exits with 128", "exit 128", "exit 128"],
    ["is killed by SIGBUS", "SIGBUS", "signal SIGBUS"],
  ] as const;

  async function refusingSnapshot(mode: "once" | "always", refusal: "exit 128" | "SIGBUS") {
    const dir = await projectWithSnapshot({ "a.txt": "one\n" });
    await writeFile(join(dir, "a.txt"), "two\n");
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };
    const end = refusal === "SIGBUS" ? await endBySigbus() : refusal;
    const refusing = await refusingHash(mode, end);
    confineState.recorder = refusing.program;
    let result = false;
    try {
      result = await snapshot(dir, "refused", log);
    } finally {
      confineState.recorder = "";
    }
    return { dir, lines, result, attempts: await refusing.attempts() };
  }

  it.each(REFUSALS)("commits when hash-object %s once", async (_, refusal) => {
    const { dir, lines, result, attempts } = await refusingSnapshot("once", refusal);

    expect(attempts).toBe(2);
    expect(result).toBe(true);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("two\n");
    expect(commitCount(dir)).toBe(2);
    expect(lines).toEqual([]);
  });

  it.each(REFUSALS)(
    "gives up when hash-object %s on every call, and the next snapshot commits",
    async (_, refusal, detail) => {
      const { dir, lines, result, attempts } = await refusingSnapshot("always", refusal);

      expect(attempts).toBe(3);
      expect(result).toBe(false);
      expect(commitCount(dir)).toBe(1);
      // One warning, and it says how the last attempt ended.
      expect(lines).toEqual([`snapshot: git hash-object failed for ${basename(dir)} (${detail})`]);
      expect(await snapshot(dir, "after")).toBe(true);
      expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("two\n");
    },
  );

  // The real race, with a writer that never stops: a hash that Git refuses is
  // run again and the snapshot commits. The writer's change lands between the
  // hash and the stat refresh in most runs, so that warning is expected here
  // and is not asserted.
  it("commits while a file keeps changing", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const log: SnapshotLog = { info: () => {}, warn: () => {}, debug: () => {} };
    const watcher = await startWatcher(CHURN_WATCHER, [join(dir, "a.txt")]);
    try {
      expect(await snapshot(dir, "churn", log)).toBe(true);
    } finally {
      await watcher.stop();
    }
    expect(commitCount(dir)).toBe(2);
  });
});

describe("behaviour that must keep passing", () => {
  // A rename is a deletion plus an addition in a snapshot: the index records
  // paths, and a move has no separate representation.
  it("records additions, modifications, deletions, mode changes, symlinks, and .gitignore entries", async () => {
    const dir = await projectWithSnapshot({
      "a.txt": "one",
      "b.txt": "gone",
      "c.txt": "moved",
      ".gitignore": "ignored.txt\n",
    });
    await writeFile(join(dir, "a.txt"), "changed");
    await rm(join(dir, "b.txt"));
    await rm(join(dir, "c.txt"));
    await writeFile(join(dir, "d.txt"), "moved");
    await chmod(join(dir, "a.txt"), 0o755);
    await symlink("d.txt", join(dir, "link"));
    await writeFile(join(dir, "ignored.txt"), "not tracked");
    await writeFile(join(dir, "added.txt"), "new");

    expect(await snapshot(dir, "changes")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    const tree = String(git(dir, ["ls-tree", "-r", "HEAD"]).stdout);
    expect(tree).toContain("100755 blob");
    expect(tree).toContain("120000 blob");
    expect(tree).toMatch(/d\.txt/);
    expect(tree).not.toMatch(/c\.txt/);
    expect(tree).not.toMatch(/ignored\.txt/);
    expect(tree).toMatch(/added\.txt/);
    // The symlink's blob is its target.
    const link = String(git(dir, ["cat-file", "-p", "HEAD:link"]).stdout);
    expect(link).toBe("d.txt");
  });

  it("makes no commit when only a file's stat information changed", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    await chmod(join(dir, "a.txt"), 0o600);
    await writeFile(join(dir, "a.txt"), "one");
    expect(await snapshot(dir, "same-content")).toBe(false);
    expect(commitCount(dir)).toBe(1);
  });

  it("makes no commit for a new repository with an empty index", async () => {
    const dir = await newProject();
    expect(await snapshot(dir, "empty")).toBe(false);
    expect(existsSync(join(dir, ".git"))).toBe(true);
    expect(commitCount(dir)).toBe(0);
  });

  it("records a file modified within the index's timestamp (the racy rule)", async () => {
    const dir = await newProject({ "a.txt": "one" });
    expect(git(dir, ["init", "-q"]).status).toBe(0);
    expect(git(dir, ["add", "-A"]).status).toBe(0);
    expect(
      git(dir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "-q",
        "-m",
        "base",
      ]).status,
    ).toBe(0);
    // The stat data Git recorded for "one", which the overwrite below puts
    // back: same size, same mtime, so only the content differs. The index is
    // brought to the same timestamp, which is the window Git's racy rule
    // guards: a matching stat entry is not trusted when the file is not older
    // than the index.
    const recorded = statSync(join(dir, "a.txt"), { bigint: true });
    const stamp = `${recorded.mtimeNs / 1_000_000_000n}.${(recorded.mtimeNs % 1_000_000_000n)
      .toString()
      .padStart(9, "0")}`;
    await writeFile(join(dir, "a.txt"), "two");
    expect(spawnSync("touch", ["-d", `@${stamp}`, join(dir, "a.txt")]).status).toBe(0);
    expect(spawnSync("touch", ["-d", `@${stamp}`, join(dir, ".git", "index")]).status).toBe(0);

    expect(await snapshot(dir, "racy")).toBe(true);
    expect(commitCount(dir)).toBe(2);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("two");
  });

  it("accepts a repository the current account owns", async () => {
    // The cross-account case (the workspace belongs to the user, the backend
    // runs as desk) is exercised by the packaged check, which needs root.
    const dir = await newProject({ "a.txt": "one" });
    const init = git(dir, ["init", "-q"]);
    expect(init.status).toBe(0);
    expect(await snapshot(dir, "owned")).toBe(true);
    expect(commitCount(dir)).toBe(1);
  });

  it("skips a nested repository and logs it at debug", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const nested = join(dir, "nested");
    await mkdir(nested);
    expect(git(nested, ["init", "-q"]).status).toBe(0);
    await writeFile(join(nested, "inner.txt"), "inner\n");
    await writeFile(join(dir, "b.txt"), "two");
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: () => {},
      debug: (message) => lines.push(message),
    };

    expect(await snapshot(dir, "nested", log)).toBe(true);
    const tree = String(git(dir, ["ls-tree", "-r", "--name-only", "HEAD"]).stdout);
    expect(tree).not.toContain("inner.txt");
    expect(lines.join("\n")).toContain("nested repository");
  });

  it("stores the bytes as they are, without end-of-line conversion", async () => {
    const dir = await projectWithSnapshot({
      ".gitattributes": "*.txt text=auto eol=crlf\n",
      "crlf.txt": "one\r\ntwo\r\n",
    });
    await writeFile(join(dir, "crlf.txt"), "three\r\nfour\r\n");

    expect(await snapshot(dir, "bytes")).toBe(true);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:crlf.txt"]).stdout)).toBe("three\r\nfour\r\n");
  });

  it("stores CRLF bytes under a plain text eol=lf attribute", async () => {
    const dir = await newProject({
      ".gitattributes": "* text eol=lf\n",
      "crlf.txt": "one\r\ntwo\r\n",
    });

    expect(await snapshot(dir, "text")).toBe(true);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:crlf.txt"]).stdout)).toBe("one\r\ntwo\r\n");
  });
});

// A path with bytes that are not valid UTF-8: `writeFile` and the snapshot
// treat it as bytes all the way through.
function pathWithBytes(dir: string, name: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`${dir}/`), name]);
}

function directoryFd(dir: string) {
  return open(dir, C.O_RDONLY | C.O_DIRECTORY);
}

describe("a symlinked directory inside .git is refused", () => {
  it("does not append a reflog line through a .git/logs/HEAD symlink", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const other = await projectWithSnapshot({ "b.txt": "two" });
    const sentinel = join(other, "sentinel.txt");
    await writeFile(sentinel, "keep\n");
    await rm(join(dir, ".git", "logs", "HEAD"), { force: true });
    await symlink(sentinel, join(dir, ".git", "logs", "HEAD"));
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "reflog")).toBe(true);
    expect(readFileSync(sentinel, "utf8")).toBe("keep\n");
    expect(statSync(sentinel).size).toBe("keep\n".length);
    expect(lstatSymlink(join(dir, ".git", "logs", "HEAD"))).toBe(true);
  });

  it("does not write a blob through a .git/objects fan-out symlink", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const other = await projectWithSnapshot({ "b.txt": "two" });
    const otherHead = head(other);
    const otherObjects = objectCount(other);
    const content = "payload for a symlinked fan-out\n";
    const id = blobIdOfContent(content);
    const fanout = id.slice(0, 2);
    await rm(join(dir, ".git", "objects", fanout), { recursive: true, force: true });
    await symlink(join(other, ".git", "objects"), join(dir, ".git", "objects", fanout));
    await writeFile(join(dir, "new.txt"), content);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await snapshot(dir, "fanout");
    warn.mockRestore();

    expect(result).toBe(false);
    expect(objectCount(other)).toBe(otherObjects);
    expect(head(other)).toBe(otherHead);
    expect(looseObjectIds(other)).not.toContain(id);
  });

  it("does not move a branch through a .git/refs/heads symlink", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const other = await projectWithSnapshot({ "b.txt": "two" });
    const otherHead = head(other);
    const otherObjects = objectCount(other);
    await rm(join(dir, ".git", "refs", "heads"), { recursive: true, force: true });
    await symlink(join(other, ".git", "refs", "heads"), join(dir, ".git", "refs", "heads"));
    await writeFile(join(dir, "a.txt"), "two");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await snapshot(dir, "refs");
    warn.mockRestore();

    expect(result).toBe(false);
    expect(head(other)).toBe(otherHead);
    expect(objectCount(other)).toBe(otherObjects);
  });

  it("does not move a branch through .git/refs/heads with an alternates file", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const other = await projectWithSnapshot({ "b.txt": "two" });
    const otherHead = head(other);
    const otherObjects = objectCount(other);
    await mkdir(join(dir, ".git", "objects", "info"), { recursive: true });
    await writeFile(
      join(dir, ".git", "objects", "info", "alternates"),
      `${join(other, ".git", "objects")}\n`,
    );
    await rm(join(dir, ".git", "refs", "heads"), { recursive: true, force: true });
    await symlink(join(other, ".git", "refs", "heads"), join(dir, ".git", "refs", "heads"));
    await writeFile(join(dir, "a.txt"), "alternates payload\n");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await snapshot(dir, "refs-alternates");
    warn.mockRestore();

    expect(result).toBe(false);
    expect(head(other)).toBe(otherHead);
    expect(objectCount(other)).toBe(otherObjects);
    expect(looseObjectIds(other)).not.toContain(blobIdOfContent("alternates payload\n"));
  });
});

// Every path under `dir` and the bytes of every regular file, so a test can
// assert that a failed snapshot changed nothing at all.
function treeOf(dir: string): string[] {
  const entries: string[] = [];
  const walk = (current: string, relative: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      const label = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        entries.push(`${label}/`);
        walk(path, label);
      } else if (entry.isSymbolicLink()) {
        entries.push(`${label}->${readlinkSync(path)}`);
      } else {
        entries.push(`${label}:${readFileSync(path, "latin1")}`);
      }
    }
  };
  walk(dir, "");
  return entries.sort();
}

describe("a crafted HEAD cannot redirect a publish", () => {
  // The ref's components are the owner's bytes. `.`, `..`, an empty component,
  // a control byte, and a ref outside `refs/heads` are refused before any path
  // is built from them; only a branch under `refs/heads/` is usable.
  const variants: Array<[string, string]> = [
    ["parent components", "ref: refs/heads/../../../../PWNED/refs/heads/pwned"],
    ["a dot component", "ref: refs/heads/./master"],
    ["an empty component", "ref: refs/heads//master"],
    ["a control byte", "ref: refs/heads/ma\x01ster"],
    ["a ref outside refs/heads", "ref: refs/tags/v1"],
  ];
  for (const [what, content] of variants) {
    it(`refuses a HEAD whose ref has ${what}`, async () => {
      const dir = await projectWithSnapshot({ "a.txt": "one" });
      await writeFile(join(dir, "a.txt"), "two");
      const sibling = join(workspace, `pwned-${basename(dir)}`);
      await writeFile(
        join(dir, ".git", "HEAD"),
        `${content.replace("PWNED", basename(sibling))}\n`,
      );
      const before = treeOf(dir);
      const lines: string[] = [];
      const log: SnapshotLog = {
        info: () => {},
        warn: (message) => lines.push(message),
        debug: () => {},
      };

      const result = await snapshot(dir, "crafted", log);
      // The escaped directory is checked first: on the unfixed tree the `..`
      // variant creates it, which is exactly what this test must catch.
      expect(existsSync(sibling)).toBe(false);
      expect(result).toBe(false);
      expect(treeOf(dir)).toEqual(before);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("the repository HEAD does not name a usable branch");
      expect(lines[0]).not.toContain(dir);
    });
  }

  it("accepts exactly the branch names git check-ref-format accepts", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    // Two or more names per rule, plus the valid shapes Git allows, including
    // non-ASCII and a long name. `git check-ref-format` is the oracle.
    const names = [
      "release/1.2",
      "a...b",
      "-lead",
      "_x",
      "br\u00e4nch",
      "a".repeat(200),
      "feature/x",
      "fix-1",
      "UPPER/case",
      "x/y/z",
      "a_b",
      "a.b",
      "topic/1.0",
      ".lead",
      "a/.b",
      "a.lock",
      "x/y.lock",
      "a..b",
      "a\tb",
      "a\x01b",
      "a b",
      "b c",
      "a~b",
      "~a",
      "a^b",
      "b^c",
      "a:b",
      "b:c",
      "a?b",
      "b?c",
      "a*b",
      "b*c",
      "a[b",
      "b[c",
      "a\\b",
      "b\\c",
      "a//b",
      "/a",
      "a.",
      "a/b.",
      "a@{b",
      "b@{c",
      "@",
      "a/",
      "b/",
    ];
    for (const name of names) {
      await writeFile(join(dir, ".git", "HEAD"), `ref: refs/heads/${name}\n`);
      const oracle = spawnSync(REAL_GIT, ["check-ref-format", `refs/heads/${name}`]).status === 0;
      const lines: string[] = [];
      const log: SnapshotLog = {
        info: () => {},
        warn: (message) => lines.push(message),
        debug: () => {},
      };
      const result = await snapshot(dir, "refname", log);
      expect(result, `${JSON.stringify(name)}: ${lines.join(" | ")}`).toBe(oracle);
    }
  });
});

describe("a raced file is read through a descriptor, never by name", () => {
  it("never records an outside file when a tracked file becomes a symlink", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one\n" });
    const outside = join(workspace, `outside-file-${projectCounter}.txt`);
    await writeFile(outside, `OUTSIDE FILE ${projectCounter}\n`);
    const outsideId = blobIdOfFile(outside);

    const ready = join(workspace, `ready-file-${projectCounter}`);
    const go = join(workspace, `go-file-${projectCounter}`);
    const watcher = await startWatcher(SWAP_FILE_WATCHER, [join(dir, "a.txt"), outside, ready, go]);
    // Counts the attempts that hashed the path as a regular file: without at
    // least one, the test only proved that symlinks were skipped, not that the
    // read path was exercised.
    let regularHashes = 0;
    try {
      await waitForFile(ready);
      // One snapshot before the swapping starts, while the watcher holds the
      // regular file: this is the attempt that certainly exercises the read.
      const warm = await snapshot(dir, "swap warmup");
      expect(looseObjectIds(dir)).not.toContain(outsideId);
      if (warm) {
        const shown = String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout);
        if (shown.startsWith("local ")) regularHashes += 1;
      }
      await writeFile(go, "");
      for (let attempt = 1; attempt <= 25; attempt += 1) {
        const result = await snapshot(dir, `swap ${attempt}`);
        expect(looseObjectIds(dir), `attempt ${attempt}`).not.toContain(outsideId);
        if (result) {
          const shown = String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout);
          if (shown.startsWith("local ")) regularHashes += 1;
        }
      }
    } finally {
      await watcher.stop();
      await rm(join(dir, "a.txt"), { force: true });
      await writeFile(join(dir, "a.txt"), "settled\n");
    }
    expect(regularHashes, "a regular-file read during the race").toBeGreaterThan(0);
    expect(await snapshot(dir, "settled")).toBe(true);
    expect(looseObjectIds(dir)).not.toContain(outsideId);
  });

  it("never records an outside file when a tracked parent becomes a symlink", async () => {
    const dir = await projectWithSnapshot({ "sub/f.txt": "one\n" });
    const outside = join(workspace, `outside-dir-${projectCounter}`);
    await mkdir(outside);
    await writeFile(join(outside, "f.txt"), `OUTSIDE DIRECTORY ${projectCounter}\n`);
    const outsideId = blobIdOfFile(join(outside, "f.txt"));

    const ready = join(workspace, `ready-dir-${projectCounter}`);
    const go = join(workspace, `go-dir-${projectCounter}`);
    const watcher = await startWatcher(SWAP_DIR_WATCHER, [join(dir, "sub"), outside, ready, go]);
    let regularHashes = 0;
    try {
      await waitForFile(ready);
      const warm = await snapshot(dir, "swap-dir warmup");
      expect(looseObjectIds(dir)).not.toContain(outsideId);
      if (warm) {
        const shown = String(git(dir, ["cat-file", "-p", "HEAD:sub/f.txt"]).stdout);
        if (shown.startsWith("local ")) regularHashes += 1;
      }
      await writeFile(go, "");
      for (let attempt = 1; attempt <= 25; attempt += 1) {
        const result = await snapshot(dir, `swap-dir ${attempt}`);
        expect(looseObjectIds(dir), `attempt ${attempt}`).not.toContain(outsideId);
        if (result) {
          const shown = String(git(dir, ["cat-file", "-p", "HEAD:sub/f.txt"]).stdout);
          if (shown.startsWith("local ")) regularHashes += 1;
        }
      }
    } finally {
      await watcher.stop();
      await rm(join(dir, "sub"), { recursive: true, force: true });
      await mkdir(join(dir, "sub"));
      await writeFile(join(dir, "sub", "f.txt"), "settled\n");
    }
    expect(regularHashes, "a regular-file read during the race").toBeGreaterThan(0);
    expect(await snapshot(dir, "settled-dir")).toBe(true);
    expect(looseObjectIds(dir)).not.toContain(outsideId);
  });
});

describe("the content path matches Git's", () => {
  it("records a content change whose modification time was restored", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "first\n" });
    const before = statSync(join(dir, "a.txt"), { bigint: true });
    const stamp = `${before.mtimeNs / 1_000_000_000n}.${(before.mtimeNs % 1_000_000_000n)
      .toString()
      .padStart(9, "0")}`;
    await writeFile(join(dir, "a.txt"), "other\n");
    // The exact stored timestamp, to the nanosecond: only the ctime changes.
    expect(spawnSync("touch", ["-d", `@${stamp}`, join(dir, "a.txt")]).status).toBe(0);

    expect(await snapshot(dir, "ctime")).toBe(true);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("other\n");
  });

  it("keeps a skip-worktree entry whose file is absent", async () => {
    const dir = await projectWithSnapshot({ "keep/k.txt": "keep\n", "drop/d.txt": "drop\n" });
    expect(git(dir, ["update-index", "--skip-worktree", "drop/d.txt"]).status).toBe(0);
    await rm(join(dir, "drop", "d.txt"), { force: true });
    await rm(join(dir, "drop"), { recursive: true, force: true });
    await writeFile(join(dir, "keep", "k.txt"), "changed\n");

    expect(await snapshot(dir, "sparse")).toBe(true);
    const tree = String(git(dir, ["ls-tree", "-r", "--name-only", "HEAD"]).stdout);
    expect(tree).toContain("drop/d.txt");
    expect(tree).toContain("keep/k.txt");
  });

  it("records a name that is not valid UTF-8 when it is added, modified, and deleted", async () => {
    const dir = await newProject();
    const name = Buffer.from([0x62, 0x61, 0x64, 0xff, 0x2e, 0x74, 0x78, 0x74]);
    const path = pathWithBytes(dir, name);

    await writeFile(path, "one\n");
    expect(await snapshot(dir, "bad-add")).toBe(true);
    expect(trackedNames(dir).some((tracked) => tracked.equals(name))).toBe(true);
    expect(statusClean(dir)).toBe(true);

    await writeFile(path, "two\n");
    expect(await snapshot(dir, "bad-modify")).toBe(true);
    const id = treeEntryId(dir, name);
    expect(id).not.toBeNull();
    expect(String(git(dir, ["cat-file", "-p", String(id)]).stdout)).toBe("two\n");
    expect(statusClean(dir)).toBe(true);

    await rm(path);
    expect(await snapshot(dir, "bad-delete")).toBe(true);
    expect(trackedNames(dir).some((tracked) => tracked.equals(name))).toBe(false);
    expect(statusClean(dir)).toBe(true);
  });
});

describe("the publish through descriptors", () => {
  it("writes objects with mode 0444", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const ids = looseObjectIds(dir);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const mode = statSync(join(dir, ".git", "objects", id.slice(0, 2), id.slice(2))).mode;
      expect(mode & 0o777).toBe(0o444);
    }
  });

  it("fails when the user's Git holds the index lock", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    await writeFile(join(dir, ".git", "index.lock"), "");
    await writeFile(join(dir, "a.txt"), "two");
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };

    expect(await snapshot(dir, "locked", log)).toBe(false);
    expect(lines.join("\n")).toContain("index is locked");
    expect(commitCount(dir)).toBe(1);
    await rm(join(dir, ".git", "index.lock"), { force: true });
  });

  it("fails when the branch moved between the read and the publish", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const handle = await directoryFd(join(dir, ".git"));
    try {
      const headState = await readHead(handle.fd);
      expect(headState.ref).not.toBeNull();
      expect(
        git(dir, [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@localhost",
          "commit",
          "--allow-empty",
          "-q",
          "-m",
          "moved",
        ]).status,
      ).toBe(0);
      const moved = head(dir);
      expect(moved).not.toBe(headState.id);
      await expect(publishRef(handle.fd, headState, moved, headState.id)).rejects.toThrow(
        /moved during the snapshot/,
      );
      expect(head(dir)).toBe(moved);
      expect(existsSync(join(dir, ".git", "refs", "heads", "master.lock"))).toBe(false);
    } finally {
      await handle.close();
    }
  });

  it("updates a packed branch with a loose ref", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const base = head(dir);
    expect(git(dir, ["pack-refs", "--all"]).status).toBe(0);
    expect(existsSync(join(dir, ".git", "refs", "heads", "master"))).toBe(false);
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "packed")).toBe(true);
    expect(existsSync(join(dir, ".git", "refs", "heads", "master"))).toBe(true);
    expect(String(git(dir, ["rev-parse", "refs/heads/master"]).stdout).trim()).toBe(head(dir));
    expect(head(dir)).not.toBe(base);
  });

  it("publishes a detached HEAD in place", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const base = head(dir);
    expect(git(dir, ["checkout", "-q", "--detach"]).status).toBe(0);
    await writeFile(join(dir, "a.txt"), "two");

    expect(await snapshot(dir, "detached")).toBe(true);
    const detached = readFileSync(join(dir, ".git", "HEAD"), "utf8").trim();
    expect(detached).toMatch(/^[0-9a-f]{40,64}$/);
    expect(detached).not.toBe(base);
    expect(String(git(dir, ["rev-parse", "refs/heads/master"]).stdout).trim()).toBe(base);
  });

  it("removes the index lock when writing the index fails", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    await writeFile(join(dir, "a.txt"), "two");
    const indexPath = join(dir, ".git", "index");
    const indexBefore = readFileSync(indexPath);
    const probe = await open(join(dir, "a.txt"), "r");
    const handleProto = Object.getPrototypeOf(probe) as {
      writeFile(this: { fd: number }, ...args: unknown[]): Promise<void>;
    };
    const original = handleProto.writeFile;
    const spy = vi.spyOn(handleProto, "writeFile").mockImplementation(function (
      this: { fd: number },
      ...args: unknown[]
    ): Promise<void> {
      let target = "";
      try {
        target = readlinkSync(`/proc/self/fd/${this.fd}`);
      } catch {
        target = "";
      }
      if (target.endsWith("/index.lock")) {
        return Promise.reject(Object.assign(new Error("simulated write failure"), { code: "EIO" }));
      }
      return original.apply(this, args);
    });
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };
    let result = true;
    try {
      result = await snapshot(dir, "index-write", log);
    } finally {
      spy.mockRestore();
      await probe.close();
    }

    expect(result).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("snapshot: failed");
    expect(existsSync(join(dir, ".git", "index.lock"))).toBe(false);
    expect(readFileSync(indexPath)).toEqual(indexBefore);
  });

  it("writes a reflog line Git reads back", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    await writeFile(join(dir, "a.txt"), "two");
    expect(await snapshot(dir, "reflog-line")).toBe(true);

    const reflog = String(git(dir, ["reflog", "show", "--format=%gs", "HEAD"]).stdout);
    expect(reflog).toContain("commit: Desk snapshot: reflog-line");
    const lines = readFileSync(join(dir, ".git", "logs", "HEAD"), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(
      /^[0-9a-f]{40} [0-9a-f]{40} OpenCode Desk <desk@localhost> \d+ [+-]\d{4}\tcommit: /,
    );
  });
});

describe("the limits of a snapshot", () => {
  it("fails loudly on a split index and writes nothing", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    expect(git(dir, ["update-index", "--split-index"]).status).toBe(0);
    expect(existsSync(join(dir, ".git", "index"))).toBe(true);
    const shared = readdirSync(join(dir, ".git")).filter((name) => name.startsWith("sharedindex."));
    expect(shared.length).toBeGreaterThan(0);
    await writeFile(join(dir, "a.txt"), "two");
    const headBefore = head(dir);
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };

    expect(await snapshot(dir, "split-index", log)).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("git ls-files failed");
    expect(lines[0]).not.toContain(dir);
    expect(head(dir)).toBe(headBefore);
    expect(String(git(dir, ["cat-file", "-p", "HEAD:a.txt"]).stdout)).toBe("one");
  });

  it("refuses a repository index above its cap and writes nothing", async () => {
    const dir = await projectWithSnapshot({ "a.txt": "one" });
    const indexPath = join(dir, ".git", "index");
    await writeFile(indexPath, "");
    await truncate(indexPath, 64 * 1024 * 1024 + 1);
    const headBefore = readFileSync(join(dir, ".git", "HEAD"));
    const topBefore = readdirSync(dir).sort();
    await writeFile(join(dir, "a.txt"), "two");
    const lines: string[] = [];
    const log: SnapshotLog = {
      info: () => {},
      warn: (message) => lines.push(message),
      debug: () => {},
    };

    expect(await snapshot(dir, "big-index", log)).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("the repository index is larger than");
    expect(lines[0]).not.toContain(dir);
    expect(readFileSync(join(dir, ".git", "HEAD"))).toEqual(headBefore);
    expect(readdirSync(dir).sort()).toEqual(topBefore);
    expect(statSync(indexPath).size).toBe(64 * 1024 * 1024 + 1);
    expect(existsSync(join(dir, ".git", "index.lock"))).toBe(false);
  });
});
