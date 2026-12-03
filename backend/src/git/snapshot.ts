import { spawn } from "node:child_process";
import {
  type BigIntStats,
  lstatSync,
  readlinkSync,
  realpathSync,
  rmSync,
  type Stats,
} from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "./env.js";

// Where snapshot log lines go. `info` carries one line per commit; `warn`
// carries the failures; `debug` (optional) carries the paths a snapshot
// deliberately leaves out. The application logger is passed in from the
// wiring; the default keeps the standalone behavior for existing callers and
// tests.
export interface SnapshotLog {
  info(message: string): void;
  warn(message: string): void;
  debug?(message: string): void;
}

const consoleLog: SnapshotLog = {
  info: (message) => console.warn(message),
  warn: (message) => console.warn(message),
  debug: (message) => console.debug(message),
};

// Log lines never carry absolute user paths or file names: the project's
// directory name (its id) identifies the project.
function label(projectDir: string): string {
  return basename(projectDir);
}

// Every command runs with the project's own repository named on the command
// line, and with the behaviour a project can configure switched off. The
// snapshot runs plumbing only, so the flags are defense in depth: no command
// reads a working-tree file through Git's conversion machinery, runs a hook,
// starts a pager or editor, or signs a commit.
const HARDENING_FLAGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "core.editor=:",
  "-c",
  "commit.verbose=false",
];

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 32 * 1024 * 1024;

const NANOS_PER_SECOND = 1_000_000_000n;
const UINT32_MASK = 0xffff_ffffn;
const UINT32_LIMIT = 0x1_0000_0000n;

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

// The repository one snapshot works on, resolved once. Every command names
// these paths, so the `.git` name cannot be redirected to another repository.
interface Repo {
  workTree: string;
  gitDir: string;
  dev: bigint;
  ino: bigint;
}

// A Git step that exited non-zero. The step name and the exit status are the
// evidence a log line keeps; stderr can carry absolute paths and is dropped.
class StepFailure extends Error {
  readonly step: string;
  readonly exitCode: number;

  constructor(step: string, exitCode: number) {
    super(`${step} failed (exit ${exitCode})`);
    this.step = step;
    this.exitCode = exitCode;
  }
}

// Runs one Git process with a scrubbed environment, the repository pinned on
// the command line, and stdin for the commands that read a path list from it.
interface SpawnOptions {
  input?: string;
  // Set by the stat refresh, which runs from its own repository directory
  // while it reads the project's index and object store.
  indexFile?: string;
  objectsDir?: string;
}

function spawnGit(
  workTree: string,
  gitDir: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<GitResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(
      "git",
      [
        ...HARDENING_FLAGS,
        `--git-dir=${gitDir}`,
        `--work-tree=${workTree}`,
        // The workspace belongs to the user account, the backend to the `desk`
        // account, and Git refuses a repository owned by someone else. This
        // command trusts exactly these two paths, and nothing else.
        "-c",
        `safe.directory=${workTree}`,
        "-c",
        `safe.directory=${gitDir}`,
        ...args,
      ],
      {
        cwd: workTree,
        env: gitEnvironment({
          gitDir,
          workTree,
          ...(options.indexFile !== undefined ? { indexFile: options.indexFile } : {}),
          ...(options.objectsDir !== undefined ? { objectsDir: options.objectsDir } : {}),
        }),
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let tooLarge = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, GIT_TIMEOUT_MS);
    const finish = (code: number): void => {
      clearTimeout(timer);
      resolvePromise({ code: tooLarge ? 1 : code, stdout, stderr });
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > GIT_MAX_BUFFER) {
        tooLarge = true;
        child.kill("SIGKILL");
      }
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-GIT_MAX_BUFFER);
    });
    child.on("error", () => finish(1));
    child.on("close", (code) => finish(code ?? 1));
    // A command that does not read stdin ignores it; an early exit closes the
    // pipe, which is not an error.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
  });
}

// The resolved repository directory must still be the directory it was when
// the snapshot started. A `.git` symlink or a replaced directory fails the
// snapshot instead of writing somewhere else. A `commondir` file is removed
// when the snapshot starts (`gitEnvironment` pins the common directory for
// configuration and objects, but the reference store reads that file itself);
// one written back during the snapshot fails the next command.
function assertRepository(repo: Repo): void {
  const current = lstatBig(repo.gitDir);
  if (current === null || !current.isDirectory()) {
    throw new Error("the repository directory was replaced");
  }
  if (current.dev !== repo.dev || current.ino !== repo.ino) {
    throw new Error("the repository directory was replaced");
  }
  if (realpathSync(repo.gitDir) !== repo.gitDir) {
    throw new Error("the repository directory was replaced");
  }
  if (lstatBig(join(repo.gitDir, "commondir")) !== null) {
    throw new Error("the repository is redirected by a common directory");
  }
}

async function runGit(repo: Repo, args: string[], input?: string): Promise<GitResult> {
  assertRepository(repo);
  return spawnGit(repo.workTree, repo.gitDir, args, input === undefined ? {} : { input });
}

async function runStep(
  repo: Repo,
  step: string,
  args: string[],
  input?: string,
): Promise<GitResult> {
  const result = await runGit(repo, args, input);
  if (result.code !== 0) throw new StepFailure(step, result.code);
  return result;
}

function lstatBig(path: string): BigIntStats | null {
  try {
    return lstatSync(path, { bigint: true });
  } catch {
    return null;
  }
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function isInside(base: string, candidate: string): boolean {
  return candidate === base || candidate.startsWith(base.endsWith(sep) ? base : base + sep);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A filesystem error's message embeds the absolute path it failed on; the log
// carries only the cause code. Non-fs errors keep their message, which the
// Git calls below already keep free of user paths.
function causeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : messageOf(error);
}

// A `commondir` file names another repository's directory as the common one.
// `GIT_COMMON_DIR` pins it for the configuration and the object store, but the
// reference store reads the file itself, so it is removed before the snapshot
// and checked for again before every command.
function clearCommonDir(gitDir: string): void {
  const commonDir = join(gitDir, "commondir");
  const existing = lstatOrNull(commonDir);
  if (existing === null) return;
  if (existing.isDirectory()) {
    throw new Error("the repository common directory entry is a directory");
  }
  rmSync(commonDir, { force: true });
}

// Creates the repository when it is missing and always leaves the fixed
// configuration behind. A `.git` file or symlink is left untouched: Desk only
// manages a real directory it created itself.
export async function ensureRepo(projectDir: string): Promise<void> {
  const workTree = realpathSync(projectDir);
  const gitDir = join(workTree, ".git");
  const existing = lstatOrNull(gitDir);
  if (existing === null) {
    const init = await spawnGit(workTree, gitDir, ["init", "-q"]);
    if (init.code !== 0) throw new StepFailure("git init", init.code);
  } else if (!existing.isDirectory()) {
    return;
  }
  await writeRepoConfig(gitDir);
}

// The configuration file is replaced, never followed: a symlink there could
// make Desk overwrite a file outside the repository. The plumbing needs no
// conversion, so the file is a stable minimal configuration; a setting the
// project's owner wrote there does not survive a snapshot.
async function writeRepoConfig(gitDir: string): Promise<void> {
  const configPath = join(gitDir, "config");
  const existing = lstatOrNull(configPath);
  if (existing?.isSymbolicLink()) {
    throw new Error("the repository config is a symbolic link");
  }
  await writeFile(configPath, GIT_CONFIG_CONTENT, { mode: 0o644 });
}

// One promise chain per canonical project path: a snapshot never runs
// concurrently with another snapshot of the same project.
const chains = new Map<string, Promise<boolean>>();

export function snapshot(
  projectDir: string,
  reason: string,
  log: SnapshotLog = consoleLog,
): Promise<boolean> {
  let key: string;
  try {
    key = realpathSync(projectDir);
  } catch (error) {
    log.warn(`snapshot: cannot resolve the project directory (${causeOf(error)})`);
    return Promise.resolve(false);
  }
  const previous = chains.get(key) ?? Promise.resolve(false);
  const run = previous.then(
    () => runSnapshot(key, reason, log),
    () => runSnapshot(key, reason, log),
  );
  chains.set(key, run);
  const clear = (): void => {
    if (chains.get(key) === run) chains.delete(key);
  };
  run.then(clear, clear);
  return run;
}

// The stat data Git recorded for one index entry, or null when the index has
// none (an entry written by a snapshot through `update-index --index-info`
// carries zeros until a command that reads the worktree fills them in).
interface TrackedEntry {
  path: string;
  mode: string;
  id: string;
  stage: number;
  mtime: string | null;
  dev: string | null;
  ino: string | null;
  size: string | null;
}

// `ls-files --stage -z --debug` prints one header per entry (`mode id stage`
// tab path, NUL) followed by its stat block. The header regular expression is
// sticky so a path containing newlines cannot be mistaken for the next entry.
const ENTRY_HEADER = /([0-7]{6}) ([0-9a-f]{40,64}) ([0-3])\t/y;
const ENTRY_DEBUG =
  / {2}ctime: \d+:\d+\n {2}mtime: (\d+):(\d+)\n {2}dev: (\d+)\tino: (\d+)\n {2}uid: \d+\tgid: \d+\n {2}size: (\d+)\tflags: \d+\n/y;
const ENTRY_PLAIN = /^([0-7]{6}) ([0-9a-f]{40,64}) ([0-3])\t([\s\S]+)$/;

function parseTracked(output: string): TrackedEntry[] | null {
  const entries: TrackedEntry[] = [];
  let position = 0;
  while (position < output.length) {
    ENTRY_HEADER.lastIndex = position;
    const header = ENTRY_HEADER.exec(output);
    if (header === null) return null;
    const pathEnd = output.indexOf("\0", position + header[0].length);
    if (pathEnd === -1) return null;
    ENTRY_DEBUG.lastIndex = pathEnd + 1;
    const debug = ENTRY_DEBUG.exec(output);
    if (debug === null) return null;
    entries.push({
      path: output.slice(position + header[0].length, pathEnd),
      mode: header[1]!,
      id: header[2]!,
      stage: Number(header[3]),
      mtime: `${debug[1]}:${debug[2]}`,
      dev: debug[3]!,
      ino: debug[4]!,
      size: debug[5]!,
    });
    position = ENTRY_DEBUG.lastIndex;
  }
  return entries;
}

// The entries without their stat data, for a Git whose `--debug` format this
// reader does not recognize. Every file is then hashed, which is slower but
// never wrong.
function parseTrackedPlain(output: string): TrackedEntry[] | null {
  const entries: TrackedEntry[] = [];
  for (const record of output.split("\0")) {
    if (record === "") continue;
    const match = ENTRY_PLAIN.exec(record);
    if (match === null) return null;
    entries.push({
      path: match[4]!,
      mode: match[1]!,
      id: match[2]!,
      stage: Number(match[3]),
      mtime: null,
      dev: null,
      ino: null,
      size: null,
    });
  }
  return entries;
}

async function readTracked(repo: Repo, name: string, log: SnapshotLog): Promise<TrackedEntry[]> {
  const combined = await runStep(repo, "git ls-files", ["ls-files", "--stage", "-z", "--debug"]);
  const parsed = parseTracked(combined.stdout);
  if (parsed !== null) return parsed;
  log.warn(`snapshot: the index stat data of ${name} is not readable; hashing every tracked file`);
  const plain = await runStep(repo, "git ls-files", ["ls-files", "--stage", "-z"]);
  const entries = parseTrackedPlain(plain.stdout);
  if (entries === null) throw new Error("the index is not readable");
  return entries;
}

async function readUntracked(repo: Repo): Promise<string[]> {
  const others = await runStep(repo, "git ls-files", [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  return others.stdout.split("\0").filter((path) => path !== "");
}

// Git paths are relative and must not leave the project. A hand-written index
// could carry one that does; the snapshot fails rather than reading outside.
function validGitPath(path: string): boolean {
  if (path === "" || path.startsWith("/")) return false;
  if (path === ".git" || path.startsWith(".git/")) return false;
  return !path.split("/").some((part) => part === "" || part === "." || part === "..");
}

// The path a snapshot reads must resolve inside the project. A symlink's own
// target may point anywhere (Git stores the link, not the file), so only its
// directory is resolved.
function resolvesInside(workTree: string, fullPath: string, followFinal: boolean): boolean {
  try {
    const real = realpathSync(followFinal ? fullPath : dirname(fullPath));
    return isInside(workTree, real);
  } catch {
    return false;
  }
}

// The stat data Git records, compared the way `ce_match_stat_basic` compares
// it: the modification time to the nanosecond, the device and inode in the
// 32 bits the index stores, and the size when it fits in 32 bits.
function statMatches(entry: TrackedEntry, stat: BigIntStats): boolean {
  if (entry.mtime === null || entry.dev === null || entry.ino === null || entry.size === null) {
    return false;
  }
  const seconds = stat.mtimeNs / NANOS_PER_SECOND;
  const nanos = stat.mtimeNs % NANOS_PER_SECOND;
  if (entry.mtime !== `${seconds}:${nanos}`) return false;
  if (entry.dev !== (stat.dev & UINT32_MASK).toString()) return false;
  if (entry.ino !== (stat.ino & UINT32_MASK).toString()) return false;
  if (stat.size < UINT32_LIMIT && entry.size !== stat.size.toString()) return false;
  return true;
}

// Git's racy-entry rule: an entry whose stat data matches is still hashed
// when the file is not older than the index itself.
function isRacy(stat: BigIntStats, indexTime: BigIntStats | null): boolean {
  if (indexTime === null) return true;
  return stat.mtimeNs >= indexTime.mtimeNs;
}

// C-style quoting, which `hash-object --stdin-paths` unquotes; a newline or a
// quote in a file name would otherwise split or confuse the list.
function quoteGitPath(path: string): string {
  if (/^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/.test(path)) return path;
  let quoted = '"';
  for (const byte of Buffer.from(path, "utf8")) {
    if (byte === 0x22) quoted += '\\"';
    else if (byte === 0x5c) quoted += "\\\\";
    else if (byte === 0x0a) quoted += "\\n";
    else if (byte === 0x09) quoted += "\\t";
    else if (byte < 0x20 || byte > 0x7e) quoted += `\\${byte.toString(8).padStart(3, "0")}`;
    else quoted += String.fromCharCode(byte);
  }
  return `${quoted}"`;
}

interface Plan {
  regular: { path: string; mode: string }[];
  links: string[];
  removals: string[];
  finalPaths: Set<string>;
}

// Decides, from the index and the working tree alone, which paths are new or
// changed and which are gone. Nothing here runs Git.
function planChanges(
  repo: Repo,
  name: string,
  tracked: TrackedEntry[],
  untracked: string[],
  indexTime: BigIntStats | null,
  log: SnapshotLog,
): Plan {
  const regular: { path: string; mode: string }[] = [];
  const links: string[] = [];
  const removals: string[] = [];
  const finalPaths = new Set<string>();

  const byPath = new Map<string, TrackedEntry>();
  const conflicted = new Set<string>();
  for (const entry of tracked) {
    const known = byPath.get(entry.path);
    if (known === undefined || (known.stage !== 0 && entry.stage === 0)) {
      byPath.set(entry.path, entry);
    }
    if (entry.stage !== 0) conflicted.add(entry.path);
    finalPaths.add(entry.path);
  }

  const stage = (path: string, mode: string) => {
    // Mode 160000 is a nested repository recorded as a link to a commit; it
    // is left exactly as the project's own Git recorded it.
    if (mode === "160000") return;
    if (mode === "120000") links.push(path);
    else regular.push({ path, mode });
  };

  for (const entry of byPath.values()) {
    if (!validGitPath(entry.path)) throw new Error("the index holds a path outside the project");
    const fullPath = resolve(repo.workTree, entry.path);
    const stat = lstatBig(fullPath);
    const conflictedPath = conflicted.has(entry.path);

    if (stat === null) {
      removals.push(entry.path);
      finalPaths.delete(entry.path);
      continue;
    }
    if (entry.mode === "160000") {
      if (!stat.isDirectory()) {
        removals.push(entry.path);
        finalPaths.delete(entry.path);
      }
      continue;
    }
    const isLink = stat.isSymbolicLink();
    const isFile = stat.isFile();
    if (!isLink && !isFile) {
      removals.push(entry.path);
      finalPaths.delete(entry.path);
      continue;
    }
    if (conflictedPath) {
      // A path with higher stages is removed and recorded again at stage 0.
      removals.push(entry.path);
      stage(entry.path, isLink ? "120000" : fileMode(stat));
      continue;
    }
    if (isLink) {
      if (entry.mode !== "120000" || !statMatches(entry, stat) || isRacy(stat, indexTime)) {
        stage(entry.path, "120000");
      }
      continue;
    }
    if (entry.mode === "120000") {
      stage(entry.path, fileMode(stat));
      continue;
    }
    const mode = fileMode(stat);
    if (mode !== entry.mode || !statMatches(entry, stat) || isRacy(stat, indexTime)) {
      stage(entry.path, mode);
    }
  }

  for (const path of untracked) {
    if (path.endsWith("/")) {
      // `ls-files --others` reports a directory that is itself a repository
      // with a trailing slash and never enters it.
      log.debug?.(`snapshot: skipped a nested repository in ${name}`);
      continue;
    }
    if (!validGitPath(path)) throw new Error("the index holds a path outside the project");
    const fullPath = resolve(repo.workTree, path);
    const stat = lstatBig(fullPath);
    if (stat === null) continue;
    if (stat.isSymbolicLink()) stage(path, "120000");
    else if (stat.isFile()) stage(path, fileMode(stat));
    else continue;
    finalPaths.add(path);
  }

  return { regular, links, removals, finalPaths };
}

function fileMode(stat: BigIntStats): "100644" | "100755" {
  return (stat.mode & 0o111n) === 0n ? "100644" : "100755";
}

async function hashRegularFiles(
  repo: Repo,
  files: { path: string; mode: string }[],
): Promise<{ path: string; mode: string; id: string }[]> {
  const input = `${files.map((file) => quoteGitPath(file.path)).join("\n")}\n`;
  const result = await runStep(
    repo,
    "git hash-object",
    ["hash-object", "-w", "--no-filters", "--stdin-paths"],
    input,
  );
  const ids = result.stdout.split("\n").filter((line) => line !== "");
  if (ids.length !== files.length) {
    throw new Error("git hash-object returned an unexpected number of objects");
  }
  return files.map((file, index) => ({ path: file.path, mode: file.mode, id: ids[index]! }));
}

async function hashLink(repo: Repo, path: string): Promise<string> {
  const target = readlinkSync(resolve(repo.workTree, path));
  const result = await runStep(
    repo,
    "git hash-object",
    ["hash-object", "-w", "--no-filters", "--stdin"],
    target,
  );
  return result.stdout.trim();
}

// A private repository directory Desk owns: the fixed configuration, a HEAD,
// and an empty `refs/` (Git refuses a directory without it). Commands that can
// read working-tree content run here, with the project's index, object store,
// and work tree pinned to it, so neither the project's configuration nor a
// writer that races it can define a filter, a hook, or any other program.
async function createPrivateRepo(): Promise<string> {
  const privateDir = await mkdtemp(join(tmpdir(), "desk-git-private-"));
  await writeFile(join(privateDir, "config"), GIT_CONFIG_CONTENT, { mode: 0o644 });
  await writeFile(join(privateDir, "HEAD"), "ref: refs/heads/desk-refresh\n", { mode: 0o644 });
  await mkdir(join(privateDir, "refs"));
  return privateDir;
}

// Runs an index-writing command from the private repository directory, with
// the project's own index and object store. `update-index` refreshes the
// entries it does not write, and a racy entry sends it back to the file, so it
// is treated like the refresh: no project configuration is read.
async function runIndexCommand(
  repo: Repo,
  privateDir: string,
  step: string,
  args: string[],
  input?: string,
): Promise<GitResult> {
  assertRepository(repo);
  const result = await spawnGit(
    repo.workTree,
    privateDir,
    args,
    input === undefined
      ? { indexFile: join(repo.gitDir, "index"), objectsDir: join(repo.gitDir, "objects") }
      : {
          input,
          indexFile: join(repo.gitDir, "index"),
          objectsDir: join(repo.gitDir, "objects"),
        },
  );
  if (result.code !== 0) throw new StepFailure(step, result.code);
  return result;
}

// `update-index --refresh` compares the files with the index so it can fill in
// their stat data, and that comparison can run a conversion. A filter needs a
// definition from the configuration, and this command reads only the private
// one, so no project-defined program can run. A project attribute can still
// ask for the built-in end-of-line or encoding conversion; that is library
// code, never a program. Without stat data the index is still correct, so a
// failed refresh is a warning, not a failed snapshot.
async function refreshStats(
  repo: Repo,
  privateDir: string,
  name: string,
  log: SnapshotLog,
): Promise<void> {
  try {
    assertRepository(repo);
    const result = await spawnGit(
      repo.workTree,
      privateDir,
      [
        "-c",
        "core.attributesFile=/dev/null",
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.eol=lf",
        "update-index",
        "--refresh",
      ],
      {
        indexFile: join(repo.gitDir, "index"),
        objectsDir: join(repo.gitDir, "objects"),
      },
    );
    if (result.code !== 0) {
      log.warn(`snapshot: git update-index failed for ${name} (exit ${result.code})`);
    }
  } catch (error) {
    log.warn(`snapshot: the stat refresh failed for ${name} (${causeOf(error)})`);
  }
}

async function runSnapshot(projectDir: string, reason: string, log: SnapshotLog): Promise<boolean> {
  const name = label(projectDir);
  try {
    const workTree = realpathSync(projectDir);
    const gitDirName = join(workTree, ".git");
    let entry = lstatOrNull(gitDirName);
    if (entry === null) {
      await ensureRepo(workTree);
      entry = lstatOrNull(gitDirName);
    }
    if (entry === null || !entry.isDirectory()) {
      log.warn(`snapshot: the repository of ${name} is not a directory; skipping this project`);
      return false;
    }

    // The repository directory itself must be inside the project: the name
    // must not lead to a gitdir file or a symlink to somewhere else. It is
    // resolved once; every command below names the resolved path.
    const gitDir = realpathSync(gitDirName);
    if (!isInside(workTree, gitDir)) {
      log.warn(`snapshot: the repository of ${name} points outside the project; skipping`);
      return false;
    }
    const identity = lstatBig(gitDir);
    if (identity === null || !identity.isDirectory()) {
      log.warn(`snapshot: the repository of ${name} is not a directory; skipping this project`);
      return false;
    }
    const repo: Repo = { workTree, gitDir, dev: identity.dev, ino: identity.ino };

    // A `commondir` file would redirect the reference store; the snapshot
    // starts from the repository's own directories.
    clearCommonDir(gitDir);

    // A stable configuration for the plumbing; a project's own settings do
    // not survive a snapshot.
    await writeRepoConfig(gitDir);

    // The index's own modification time decides the racy entries: a file not
    // older than the index is hashed even when its stat data matches.
    const indexTime = lstatBig(join(gitDir, "index"));
    const tracked = await readTracked(repo, name, log);
    const untracked = await readUntracked(repo);

    const plan = planChanges(repo, name, tracked, untracked, indexTime, log);

    // The content is stored byte for byte: no clean filter, no end-of-line
    // conversion. A symlink's blob is its target, read with readlink.
    const writes: { path: string; mode: string; id: string }[] = [];
    if (plan.regular.length > 0) {
      for (const file of plan.regular) {
        if (
          !validGitPath(file.path) ||
          !resolvesInside(repo.workTree, resolve(repo.workTree, file.path), true)
        ) {
          throw new Error("a path in the index escapes the project");
        }
      }
      writes.push(...(await hashRegularFiles(repo, plan.regular)));
    }
    for (const path of plan.links) {
      const fullPath = resolve(repo.workTree, path);
      if (!validGitPath(path) || !resolvesInside(repo.workTree, fullPath, false)) {
        throw new Error("a path in the index escapes the project");
      }
      writes.push({ path, mode: "120000", id: await hashLink(repo, path) });
    }

    // The index commands can read working-tree content: `update-index`
    // refreshes the entries it does not write, the stat refresh compares the
    // files with the index, and `write-tree` refreshes a racy index. All of
    // them run from a private repository directory Desk owns (see
    // `createPrivateRepo`), which is removed even when a step fails.
    const needsRefresh =
      writes.length > 0 || tracked.some((entry) => entry.mtime === null || entry.mtime === "0:0");
    const privateDir = await createPrivateRepo();
    let treeId: string;
    try {
      if (plan.removals.length > 0) {
        const input = plan.removals.map((path) => `${path}\0`).join("");
        await runIndexCommand(
          repo,
          privateDir,
          "git update-index",
          ["update-index", "-z", "--force-remove", "--stdin"],
          input,
        );
      }
      if (writes.length > 0) {
        const input = writes.map((write) => `${write.mode} ${write.id}\t${write.path}\0`).join("");
        await runIndexCommand(
          repo,
          privateDir,
          "git update-index",
          ["update-index", "-z", "--index-info"],
          input,
        );
      }
      // Fills the stat data the index writes leave at zero, so an unchanged
      // file costs no hashing at the next snapshot.
      if (needsRefresh) await refreshStats(repo, privateDir, name, log);
      const tree = await runIndexCommand(repo, privateDir, "git write-tree", ["write-tree"]);
      treeId = tree.stdout.trim();
    } finally {
      await rm(privateDir, { recursive: true, force: true });
    }

    // Whether anything changed is decided from the index alone: the tree it
    // produces against the tree of HEAD. Both are index and object reads.

    // An unborn HEAD has no commit; a HEAD that names a missing object still
    // has a parent, and `commit-tree` then fails loudly instead of starting a
    // new history.
    const headName = await runGit(repo, [
      "rev-parse",
      "--verify",
      "-q",
      "--symbolic-full-name",
      "HEAD",
    ]);
    let parent: string | null = null;
    if (headName.code === 0) {
      parent = (
        await runStep(repo, "git rev-parse", ["rev-parse", "--verify", "-q", "HEAD"])
      ).stdout.trim();
    }
    const headTree = await runGit(repo, ["rev-parse", "--verify", "-q", "HEAD^{tree}"]);
    if (headTree.code === 0 && headTree.stdout.trim() === treeId) return false;
    if (parent === null && plan.finalPaths.size === 0) return false;

    const message = `Desk snapshot: ${reason}`;
    const commitArgs = ["commit-tree", treeId];
    if (parent !== null) commitArgs.push("-p", parent);
    commitArgs.push("-m", message);
    const commit = await runStep(repo, "git commit-tree", commitArgs);
    await runStep(repo, "git update-ref", [
      "update-ref",
      "-m",
      message,
      "HEAD",
      commit.stdout.trim(),
      parent ?? "",
    ]);
    log.info(`snapshot: committed ${name} (${reason})`);
    return true;
  } catch (error) {
    if (error instanceof StepFailure) {
      log.warn(`snapshot: ${error.step} failed for ${name} (exit ${error.exitCode})`);
    } else {
      log.warn(`snapshot: failed for ${name} (${causeOf(error)})`);
    }
    return false;
  }
}

// Takes one snapshot of every project that may have changes. `snapshot` itself
// skips a clean project, so a catch-up needs no separate Git query.
export async function catchUp(workspace: string, log: SnapshotLog = consoleLog): Promise<void> {
  let names: string[];
  try {
    const entries = await readdir(workspace, { withFileTypes: true });
    names = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch (error) {
    log.warn(`catch-up: cannot read the workspace (${causeOf(error)})`);
    return;
  }
  for (const name of names) {
    const dir = join(workspace, name);
    let contents: string[];
    try {
      contents = await readdir(dir);
    } catch (error) {
      // The cause code only: the error's message embeds the absolute path.
      log.warn(`catch-up: cannot read ${name} (${causeOf(error)})`);
      continue;
    }
    if (contents.length === 0) continue;
    await snapshot(dir, "catch-up", log);
  }
}
