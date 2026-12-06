import { type StdioOptions, spawn } from "node:child_process";
import { type BigIntStats, constants as C, closeSync, openSync, realpathSync } from "node:fs";
import { type FileHandle, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { UserContext } from "../common/config.js";
import { confineArguments, confineProgram, gitConfinementRules } from "../common/confinement.js";
import { fdPath, openDirectoryNoFollow, realPathOfFd } from "../common/fds.js";
import { isInside } from "../files/paths.js";
import { openProject } from "../projects/service.js";
import {
  descriptorPath,
  isPathChanged,
  lstatChain,
  openDirectoryChain,
  openFileChain,
  readFileChain,
  readLinkChain,
  splitPath,
  writeNewFileChain,
} from "./descriptors.js";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "./env.js";
import { type HeadState, publishCommit, readHead } from "./publish.js";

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

// Every command runs with the behaviour a project can configure switched off.
// The snapshot runs plumbing only in a private repository, so the flags are
// defense in depth.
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
// Caps on the repository files Desk copies into memory. An index this large
// cannot be snapshotted anyway (its `ls-files --debug` output would exceed
// `GIT_MAX_BUFFER`); the copy refuses it before reading instead of exhausting
// the backend's memory first.
const INDEX_MAX = 64 * 1024 * 1024;
const EXCLUDE_MAX = 16 * 1024 * 1024;
const HASH_BATCH = 64;
// A file that changes while Git hashes it can fail the hash two ways. Git
// takes the size with one `fstat` and, for a file of up to 32 KiB, reads
// exactly that many bytes: one truncated and rewritten meanwhile comes up
// short, and Git exits 128. A larger file is mapped, and a truncation
// meanwhile kills Git with SIGBUS. In both cases the descriptors are still
// open and sound, so the same command runs again on them and the snapshot
// still commits, with whatever the file held during one of these reads, which
// can be while it was half written. Nothing else is run again: a command Desk
// killed for time or for an oversized output was sent SIGKILL and answers 1.
const GIT_FATAL = 128;
const TRUNCATED_MAPPING = "SIGBUS";
const HASH_ATTEMPTS = 3;
const HASH_OBJECT = ["hash-object", "-w", "--no-filters", "--stdin-paths"];

const NANOS_PER_SECOND = 1_000_000_000n;
const UINT32_MASK = 0xffff_ffffn;
const UINT32_LIMIT = 0x1_0000_0000n;

const GIT = Buffer.from(".git");
const INDEX = Buffer.from("index");
const INFO = Buffer.from("info");
const EXCLUDE = Buffer.from("exclude");
const DOT = Buffer.from(".");
const DOT_DOT = Buffer.from("..");

interface GitResult {
  // The exit status. A command that did not exit answers 1.
  code: number;
  stdout: Buffer;
  stderr: string;
  // The signal a command died of, when it did not exit.
  signal: string | null;
}

// The private repository one snapshot runs in, plus the project paths Git may
// read: the work tree, and the project's object store as an alternate.
interface PrivateRepo {
  dir: string;
  workTree: string;
  realGitDir: string;
  // The project directory's descriptor runSnapshot opened, under which the
  // repository was inspected. Every Git command inherits it as its last
  // descriptor, and the rules grant the project through it, never by name.
  rootFd: number;
}

// A Git step that failed. The step name and the exit status (or the errno of
// the descriptor that failed first, or the signal that killed the command)
// are the evidence a log line keeps; stderr can carry absolute paths and is
// dropped.
class StepFailure extends Error {
  readonly step: string;
  readonly detail: string;

  constructor(step: string, detail: string) {
    super(`${step} failed (${detail})`);
    this.step = step;
    this.detail = detail;
  }
}

interface SpawnOptions {
  input?: Buffer | string;
  // Descriptors inherited by the child after the three standard streams. The
  // child sees them as fd 3, 4, ... in this order.
  extraFds?: number[];
}

function spawnGit(
  gitDir: string,
  workTree: string,
  rootFd: number,
  args: string[],
  environment: Record<string, string>,
  options: SpawnOptions = {},
): Promise<GitResult> {
  return new Promise((resolvePromise) => {
    const inputFds = options.extraFds ?? [];
    // The project descriptor comes after the command's input descriptors, so
    // the numbers hash-object reads (`/proc/self/fd/${3 + index}`) do not
    // move: the child sees it as fd 3 + inputFds.length, and the rules grant
    // that descriptor, never the project's name.
    const extraFds = [...inputFds, rootFd];
    // Git runs confined to this project and this snapshot's private
    // repository. The environment, the working directory, the descriptors,
    // and the command line below are unchanged.
    const command = [
      confineProgram(),
      ...confineArguments(gitConfinementRules(3 + inputFds.length, gitDir)),
      "git",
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
    ];
    const child = spawn(command[0]!, command.slice(1), {
      cwd: workTree,
      env: environment,
      stdio: ["pipe", "pipe", "pipe", ...extraFds] as StdioOptions,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let tooLarge = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, GIT_TIMEOUT_MS);
    const finish = (code: number, signal: string | null): void => {
      clearTimeout(timer);
      resolvePromise({
        code: tooLarge ? 1 : code,
        stdout: Buffer.concat(chunks),
        stderr,
        signal,
      });
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > GIT_MAX_BUFFER) {
        tooLarge = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-GIT_MAX_BUFFER);
    });
    child.on("error", () => finish(1, null));
    child.on("close", (code, signal) => finish(code ?? 1, code === null ? signal : null));
    // A command that does not read stdin ignores it; an early exit closes the
    // pipe, which is not an error.
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });
}

function privateEnvironment(repo: PrivateRepo): Record<string, string> {
  return gitEnvironment({
    gitDir: repo.dir,
    workTree: repo.workTree,
    indexFile: join(repo.dir, "index"),
    objectsDir: join(repo.dir, "objects"),
    alternateObjectsDir: join(repo.realGitDir, "objects"),
  });
}

function runPrivate(
  repo: PrivateRepo,
  args: string[],
  options: SpawnOptions = {},
): Promise<GitResult> {
  return spawnGit(repo.dir, repo.workTree, repo.rootFd, args, privateEnvironment(repo), options);
}

async function runPrivateStep(
  repo: PrivateRepo,
  step: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<GitResult> {
  const result = await runPrivate(repo, args, options);
  if (result.code !== 0) throw new StepFailure(step, `exit ${result.code}`);
  return result;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A filesystem error's message embeds the absolute path it failed on; the log
// carries only the cause code. Non-fs errors keep their message, which the
// calls above already keep free of user paths.
function causeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : messageOf(error);
}

async function lstatOrNullChain(dirFd: number, parts: Buffer[]): Promise<BigIntStats | null> {
  try {
    return await lstatChain(dirFd, parts);
  } catch (error) {
    if (isPathChanged(error)) return null;
    throw error;
  }
}

// Creates the repository skeleton Desk gives a project that has none, through
// the project directory's descriptor: no `init` runs and no symlink is
// followed. The configuration is written only here, when the repository is new.
async function createRepositorySkeleton(rootFd: number): Promise<void> {
  const git = await openDirectoryChain(rootFd, [GIT], { create: true });
  try {
    for (const parts of [
      [Buffer.from("objects")],
      [Buffer.from("refs")],
      [Buffer.from("refs"), Buffer.from("heads")],
      [Buffer.from("refs"), Buffer.from("tags")],
    ]) {
      const handle = await openDirectoryChain(git.fd, parts, { create: true });
      await handle.close();
    }
    await writeNewFileChain(
      git.fd,
      Buffer.from("HEAD"),
      Buffer.from("ref: refs/heads/master\n"),
      0o644,
    );
    await writeNewFileChain(git.fd, Buffer.from("config"), Buffer.from(GIT_CONFIG_CONTENT), 0o644);
  } finally {
    await git.close();
  }
}

// Creates the repository when it is missing. An existing repository is left
// alone: Desk never reads or rewrites the project's own configuration. The
// project directory is opened without following a link — a link at the name
// is refused and the snapshot skips it — and the skeleton is created through
// the pinned descriptor.
export async function ensureRepo(projectDir: string): Promise<void> {
  const fd = openDirectoryNoFollow(projectDir);
  if (fd === null) {
    throw new Error("the project directory is not a usable directory");
  }
  try {
    const existing = await lstatOrNullChain(fd, [GIT]);
    if (existing === null) await createRepositorySkeleton(fd);
  } finally {
    closeSync(fd);
  }
}

// One promise chain per pinned project directory (its real path): a snapshot
// never runs concurrently with another snapshot of the same project.
const chains = new Map<string, Promise<boolean>>();

function enqueue(key: string, run: () => Promise<boolean>): Promise<boolean> {
  const previous = chains.get(key) ?? Promise.resolve(false);
  const chained = previous.then(run, run);
  chains.set(key, chained);
  const clear = (): void => {
    if (chains.get(key) === chained) chains.delete(key);
  };
  chained.then(clear, clear);
  return chained;
}

// One snapshot on a descriptor Desk opened itself: the project's directory as
// `openProject`, `snapshot`, or the catch-up pass pinned it. The descriptor
// belongs to this function and is closed when the snapshot has ended.
function snapshotOnFd(fd: number, reason: string, log: SnapshotLog): Promise<boolean> {
  let key: string;
  try {
    key = realPathOfFd(fd);
  } catch (error) {
    closeSync(fd);
    log.warn(`snapshot: the project is not a directory; skipping (${causeOf(error)})`);
    return Promise.resolve(false);
  }
  return enqueue(key, async () => {
    try {
      return await runSnapshot(fd, label(key), reason, log);
    } finally {
      closeSync(fd);
    }
  });
}

// The privileged entry point: every turn end and every browser write
// snapshots a project opened through the one opener, never a path by name.
// A project whose entries are links answers `false` with one warning, and
// nothing runs in the link's target. (The import of `openProject` closes a
// cycle with the project service, which imports `ensureRepo`; both bindings
// are used only at call time.)
export function snapshotProject(
  user: UserContext,
  projectId: string,
  reason: string,
  log: SnapshotLog = consoleLog,
): Promise<boolean> {
  const handle = openProject(user, projectId);
  if (handle === null) {
    log.warn("snapshot: the project is not a directory; skipping");
    return Promise.resolve(false);
  }
  return snapshotOnFd(handle.fd, reason, log);
}

// The by-name entry point, for the tests and the command line. The last
// component is opened with `O_DIRECTORY | O_NOFOLLOW`, so a link at the
// project entry answers `false` with one warning and nothing is created in
// the target; the work tree's real path comes from the descriptor.
export function snapshot(
  projectDir: string,
  reason: string,
  log: SnapshotLog = consoleLog,
): Promise<boolean> {
  const fd = openDirectoryNoFollow(projectDir);
  if (fd === null) {
    log.warn("snapshot: the project is not a directory; skipping");
    return Promise.resolve(false);
  }
  return snapshotOnFd(fd, reason, log);
}

// The stat data Git recorded for one index entry, or null when the index has
// none. `tag` is `ls-files -v`'s letter: `S` is skip-worktree and a lowercase
// letter is assume-unchanged; either is left exactly as the index has it.
interface TrackedEntry {
  path: Buffer;
  mode: string;
  id: string;
  stage: number;
  tag: string;
  ctime: string | null;
  mtime: string | null;
  dev: string | null;
  ino: string | null;
  size: string | null;
}

const ENTRY_HEADER = /^([A-Za-z?]) ([0-7]{6}) ([0-9a-f]{40,64}) ([0-3])$/;
const ENTRY_DEBUG =
  /^ {2}ctime: (\d+):(\d+)\n {2}mtime: (\d+):(\d+)\n {2}dev: (\d+)\tino: (\d+)\n {2}uid: \d+\tgid: \d+\n {2}size: (\d+)\tflags: [0-9a-f]+\n/;
const DEBUG_CHUNK = 400;

// `ls-files -v --stage -z --debug` prints one header per entry
// (`<tag> <mode> <id> <stage>` TAB path NUL) followed by its stat block. The
// output is read as bytes: a path that is not valid UTF-8 survives.
function parseTracked(output: Buffer): TrackedEntry[] | null {
  const entries: TrackedEntry[] = [];
  let position = 0;
  while (position < output.length) {
    const nul = output.indexOf(0, position);
    if (nul < 0) return null;
    const tab = output.indexOf(0x09, position);
    if (tab < 0 || tab > nul) return null;
    const header = ENTRY_HEADER.exec(output.subarray(position, tab).toString("latin1"));
    if (header === null) return null;
    const block = output
      .subarray(nul + 1, Math.min(nul + 1 + DEBUG_CHUNK, output.length))
      .toString("latin1");
    const debug = ENTRY_DEBUG.exec(block);
    if (debug === null) return null;
    entries.push({
      path: Buffer.from(output.subarray(tab + 1, nul)),
      mode: header[2]!,
      id: header[3]!,
      stage: Number(header[4]),
      tag: header[1]!,
      ctime: `${debug[1]}:${debug[2]}`,
      mtime: `${debug[3]}:${debug[4]}`,
      dev: debug[5]!,
      ino: debug[6]!,
      size: debug[7]!,
    });
    position = nul + 1 + debug[0].length;
  }
  return entries;
}

// The entries without their stat data, for a Git whose `--debug` format this
// reader does not recognize. Every file is then hashed, which is slower but
// never wrong.
function parseTrackedPlain(output: Buffer): TrackedEntry[] | null {
  const entries: TrackedEntry[] = [];
  for (const record of output.toString("latin1").split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab < 0) return null;
    const header = ENTRY_HEADER.exec(record.slice(0, tab));
    if (header === null) return null;
    entries.push({
      path: Buffer.from(record.slice(tab + 1), "latin1"),
      mode: header[2]!,
      id: header[3]!,
      stage: Number(header[4]),
      tag: header[1]!,
      ctime: null,
      mtime: null,
      dev: null,
      ino: null,
      size: null,
    });
  }
  return entries;
}

async function readTracked(
  repo: PrivateRepo,
  name: string,
  log: SnapshotLog,
): Promise<TrackedEntry[]> {
  const combined = await runPrivateStep(repo, "git ls-files", [
    "ls-files",
    "-v",
    "--stage",
    "-z",
    "--debug",
  ]);
  const parsed = parseTracked(combined.stdout);
  if (parsed !== null) return parsed;
  log.warn(`snapshot: the index stat data of ${name} is not readable; hashing every tracked file`);
  const plain = await runPrivateStep(repo, "git ls-files", ["ls-files", "-v", "--stage", "-z"]);
  const entries = parseTrackedPlain(plain.stdout);
  if (entries === null) throw new Error("the index is not readable");
  return entries;
}

async function readUntracked(repo: PrivateRepo): Promise<Buffer[]> {
  const others = await runPrivateStep(repo, "git ls-files", [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const paths: Buffer[] = [];
  let start = 0;
  const output = others.stdout;
  for (let position = 0; position <= output.length; position += 1) {
    if (position === output.length || output[position] === 0) {
      if (position > start) paths.push(Buffer.from(output.subarray(start, position)));
      start = position + 1;
    }
  }
  return paths;
}

// Git paths are relative and must not leave the project or name `.git`. A
// hand-written index could carry one that does; the snapshot fails rather than
// reading it.
function validGitPath(path: Buffer): boolean {
  if (path.length === 0 || path[0] === 0x2f) return false;
  for (const part of splitPath(path)) {
    if (part.length === 0) return false;
    if (part.equals(DOT) || part.equals(DOT_DOT) || part.equals(GIT)) return false;
  }
  return true;
}

function keyOf(path: Buffer): string {
  return path.toString("latin1");
}

// The stat data Git records, compared the way `ce_match_stat_basic` compares
// it: ctime and mtime to the nanosecond, the device and inode in the 32 bits
// the index stores, and the size when it fits in 32 bits.
function statMatches(entry: TrackedEntry, stat: BigIntStats): boolean {
  if (
    entry.ctime === null ||
    entry.mtime === null ||
    entry.dev === null ||
    entry.ino === null ||
    entry.size === null
  ) {
    return false;
  }
  if (entry.ctime === "0:0") return false;
  const ctime = `${stat.ctimeNs / NANOS_PER_SECOND}:${stat.ctimeNs % NANOS_PER_SECOND}`;
  if (entry.ctime !== ctime) return false;
  const mtime = `${stat.mtimeNs / NANOS_PER_SECOND}:${stat.mtimeNs % NANOS_PER_SECOND}`;
  if (entry.mtime !== mtime) return false;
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

// The owner's execute bit only, as Git's `canon_mode` decides it.
function fileMode(stat: BigIntStats): "100644" | "100755" {
  return (stat.mode & 0o100n) === 0n ? "100644" : "100755";
}

interface Plan {
  regular: { path: Buffer; mode: string }[];
  links: Buffer[];
  removals: Buffer[];
  finalPaths: Set<string>;
}

// Decides, from the index and the working tree alone, which paths are new or
// changed and which are gone. Every working-tree lookup goes through the
// project directory's descriptor, so a symlinked parent is never followed.
async function planChanges(
  rootFd: number,
  name: string,
  tracked: TrackedEntry[],
  untracked: Buffer[],
  indexTime: BigIntStats | null,
  log: SnapshotLog,
): Promise<Plan> {
  const regular: { path: Buffer; mode: string }[] = [];
  const links: Buffer[] = [];
  const removals: Buffer[] = [];
  const finalPaths = new Set<string>();

  const byPath = new Map<string, TrackedEntry>();
  const conflicted = new Set<string>();
  for (const entry of tracked) {
    const key = keyOf(entry.path);
    const known = byPath.get(key);
    if (known === undefined || (known.stage !== 0 && entry.stage === 0)) {
      byPath.set(key, entry);
    }
    if (entry.stage !== 0) conflicted.add(key);
    finalPaths.add(key);
  }

  const stage = (path: Buffer, mode: string) => {
    // Mode 160000 is a nested repository recorded as a link to a commit; it
    // is left exactly as the project's own Git recorded it.
    if (mode === "160000") return;
    if (mode === "120000") links.push(path);
    else regular.push({ path, mode });
  };

  for (const entry of byPath.values()) {
    if (!validGitPath(entry.path)) throw new Error("the index holds a path outside the project");
    const key = keyOf(entry.path);
    // Skip-worktree (sparse checkout) and assume-unchanged entries are left as
    // the index has them, absent from disk or not, as `git add -A` leaves them.
    if (entry.tag === "S" || entry.tag !== entry.tag.toUpperCase()) continue;
    const stat = await lstatOrNullChain(rootFd, splitPath(entry.path));
    const conflictedPath = conflicted.has(key);

    if (stat === null) {
      removals.push(entry.path);
      finalPaths.delete(key);
      continue;
    }
    if (entry.mode === "160000") {
      if (!stat.isDirectory()) {
        removals.push(entry.path);
        finalPaths.delete(key);
      }
      continue;
    }
    const isLink = stat.isSymbolicLink();
    const isFile = stat.isFile();
    if (!isLink && !isFile) {
      removals.push(entry.path);
      finalPaths.delete(key);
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
    if (path[path.length - 1] === 0x2f) {
      // `ls-files --others` reports a directory that is itself a repository
      // with a trailing slash and never enters it.
      log.debug?.(`snapshot: skipped a nested repository in ${name}`);
      continue;
    }
    if (!validGitPath(path)) throw new Error("the index holds a path outside the project");
    const stat = await lstatOrNullChain(rootFd, splitPath(path));
    if (stat === null) continue;
    if (stat.isSymbolicLink()) stage(path, "120000");
    else if (stat.isFile()) stage(path, fileMode(stat));
    else continue;
    finalPaths.add(keyOf(path));
  }

  return { regular, links, removals, finalPaths };
}

// The two outcomes of a hash over a file that changed under it: Git's status
// after its fatal error, or the signal of a mapping truncated meanwhile.
function hashRefused(result: GitResult): boolean {
  return result.code === GIT_FATAL || result.signal === TRUNCATED_MAPPING;
}

// Opens each changed regular file through a descriptor chain and passes the
// open descriptor to `hash-object` as `/proc/self/fd/<n>`. Git never opens a
// project file by name, so a file swapped for a symlink after planning is
// refused by `O_NOFOLLOW`, not followed.
async function hashRegularFiles(
  repo: PrivateRepo,
  rootFd: number,
  files: { path: Buffer; mode: string }[],
  name: string,
  log: SnapshotLog,
): Promise<{ path: Buffer; mode: string; id: string }[]> {
  const results: { path: Buffer; mode: string; id: string }[] = [];
  for (let start = 0; start < files.length; start += HASH_BATCH) {
    const batch = files.slice(start, start + HASH_BATCH);
    const opened: { file: { path: Buffer; mode: string }; handle: FileHandle }[] = [];
    try {
      for (const file of batch) {
        const parts = splitPath(file.path);
        let parent: FileHandle | null = null;
        try {
          if (parts.length > 1) parent = await openDirectoryChain(rootFd, parts.slice(0, -1));
          const handle = await openFileChain(
            parent === null ? rootFd : parent.fd,
            parts[parts.length - 1]!,
          );
          try {
            const stat = await handle.stat({ bigint: true });
            if (!stat.isFile()) {
              await handle.close();
              log.debug?.(`snapshot: skipped a path that changed during the snapshot in ${name}`);
              continue;
            }
          } catch (error) {
            // A stat failure must not keep the descriptor it was called on.
            await handle.close().catch(() => {});
            throw error;
          }
          opened.push({ file, handle });
        } catch (error) {
          if (isPathChanged(error)) {
            log.debug?.(`snapshot: skipped a path that changed during the snapshot in ${name}`);
            continue;
          }
          throw new StepFailure("git hash-object", causeOf(error));
        } finally {
          if (parent !== null) await parent.close();
        }
      }
      if (opened.length === 0) continue;
      const input = opened.map((_, index) => `/proc/self/fd/${3 + index}\n`).join("");
      const options: SpawnOptions = {
        input,
        extraFds: opened.map((entry) => entry.handle.fd),
      };
      let result = await runPrivate(repo, HASH_OBJECT, options);
      for (let attempt = 1; hashRefused(result) && attempt < HASH_ATTEMPTS; attempt += 1) {
        log.debug?.(
          `snapshot: a hash Git refused is run again in ${name} (${result.signal ?? result.code})`,
        );
        result = await runPrivate(repo, HASH_OBJECT, options);
      }
      if (result.code !== 0) {
        throw new StepFailure(
          "git hash-object",
          result.signal === null ? `exit ${result.code}` : `signal ${result.signal}`,
        );
      }
      const ids = result.stdout
        .toString("latin1")
        .split("\n")
        .filter((line) => line !== "");
      if (ids.length !== opened.length) {
        throw new StepFailure("git hash-object", "unexpected output");
      }
      opened.forEach((entry, index) => {
        results.push({ path: entry.file.path, mode: entry.file.mode, id: ids[index]! });
      });
    } finally {
      for (const entry of opened) await entry.handle.close();
    }
  }
  return results;
}

// A symlink's blob is its target, read through the parent directory's
// descriptor and hashed from stdin; nothing the link names is opened.
async function hashLinks(
  repo: PrivateRepo,
  rootFd: number,
  paths: Buffer[],
  name: string,
  log: SnapshotLog,
): Promise<{ path: Buffer; mode: string; id: string }[]> {
  const results: { path: Buffer; mode: string; id: string }[] = [];
  for (const path of paths) {
    const parts = splitPath(path);
    let parent: FileHandle | null = null;
    try {
      if (parts.length > 1) parent = await openDirectoryChain(rootFd, parts.slice(0, -1));
      const target = await readLinkChain(
        parent === null ? rootFd : parent.fd,
        parts[parts.length - 1]!,
      );
      const result = await runPrivate(repo, ["hash-object", "-w", "--no-filters", "--stdin"], {
        input: target,
      });
      if (result.code !== 0) throw new StepFailure("git hash-object", `exit ${result.code}`);
      results.push({
        path,
        mode: "120000",
        id: result.stdout.toString("latin1").trim(),
      });
    } catch (error) {
      if (error instanceof StepFailure) throw error;
      if (isPathChanged(error)) {
        log.debug?.(`snapshot: skipped a path that changed during the snapshot in ${name}`);
        continue;
      }
      throw new StepFailure("git hash-object", causeOf(error));
    } finally {
      if (parent !== null) await parent.close();
    }
  }
  return results;
}

// A private repository directory Desk owns, created inside the caller's try so
// a partial one is removed on failure. It holds the fixed configuration, a
// HEAD that is never resolved, an empty `refs/`, a private object store, a byte
// copy of the project's index, and a copy of its `info/exclude`.
async function createPrivateRepo(gitFd: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "desk-git-private-"));
  try {
    await writeFile(join(dir, "config"), GIT_CONFIG_CONTENT, { mode: 0o644 });
    await writeFile(join(dir, "HEAD"), "ref: refs/heads/desk-snapshot\n", { mode: 0o644 });
    await mkdir(join(dir, "refs"));
    await mkdir(join(dir, "objects"));
    const indexStat = await lstatOrNullChain(gitFd, [INDEX]);
    if (indexStat !== null) {
      if (!indexStat.isFile()) throw new Error("the repository index is not a regular file");
      const index = await readFileChain(gitFd, INDEX, INDEX_MAX, "repository index");
      const copy = join(dir, "index");
      await writeFile(copy, index, { mode: 0o644 });
      try {
        // Keep the index's own timestamp: the racy-entry rule compares the
        // files against it, and a fresh copy would make every entry racy.
        await utimes(copy, Number(indexStat.atimeNs) / 1e9, Number(indexStat.mtimeNs) / 1e9);
      } catch {
        // Timestamp preservation is an optimization; the snapshot is correct
        // without it (it hashes more files).
      }
    }
    try {
      const info = await openDirectoryChain(gitFd, [INFO]);
      try {
        const exclude = await readFileChain(
          info.fd,
          EXCLUDE,
          EXCLUDE_MAX,
          "repository info/exclude",
        );
        await mkdir(join(dir, "info"));
        await writeFile(join(dir, "info", "exclude"), exclude, { mode: 0o644 });
      } catch (error) {
        if (!isPathChanged(error)) throw error;
      } finally {
        await info.close();
      }
    } catch (error) {
      if (!isPathChanged(error)) throw error;
    }
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

// `update-index --refresh` compares the files with the index so it can fill in
// their stat data. It runs in the private repository, whose configuration has
// no filter definition; a project attribute can only request the built-in
// end-of-line or encoding conversion, which is library code, never a program.
// Without stat data the index is still correct, so a failed refresh is a
// warning, not a failed snapshot.
async function refreshStats(repo: PrivateRepo, name: string, log: SnapshotLog): Promise<void> {
  try {
    const result = await runPrivate(repo, [
      "-c",
      "core.attributesFile=/dev/null",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.eol=lf",
      "update-index",
      "--refresh",
    ]);
    if (result.code !== 0) {
      log.warn(`snapshot: git update-index failed for ${name} (exit ${result.code})`);
    }
  } catch (error) {
    log.warn(`snapshot: the stat refresh failed for ${name} (${causeOf(error)})`);
  }
}

function indexInput(records: { mode: string; id: string; path: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  for (const record of records) {
    parts.push(Buffer.from(`${record.mode} ${record.id}\t`), record.path, Buffer.from([0]));
  }
  return Buffer.concat(parts);
}

function pathInput(paths: Buffer[]): Buffer {
  const parts: Buffer[] = [];
  for (const path of paths) parts.push(path, Buffer.from([0]));
  return Buffer.concat(parts);
}

async function snapshotInRepository(
  rootFd: number,
  gitFd: number,
  workTree: string,
  gitDir: string,
  reason: string,
  log: SnapshotLog,
): Promise<boolean> {
  const name = label(workTree);
  const privateDir = await createPrivateRepo(gitFd);
  try {
    const repo: PrivateRepo = { dir: privateDir, workTree, realGitDir: gitDir, rootFd };

    // The index's own modification time decides the racy entries.
    const indexTime = await lstatOrNullChain(gitFd, [INDEX]);
    const tracked = await readTracked(repo, name, log);
    const untracked = await readUntracked(repo);
    const plan = await planChanges(rootFd, name, tracked, untracked, indexTime, log);

    // Content is stored byte for byte: no clean filter, no end-of-line
    // conversion. Regular files arrive as inherited descriptors and a
    // symlink's blob is its target, read through the parent's descriptor.
    const writes: { path: Buffer; mode: string; id: string }[] = [];
    writes.push(...(await hashRegularFiles(repo, rootFd, plan.regular, name, log)));
    writes.push(...(await hashLinks(repo, rootFd, plan.links, name, log)));

    if (plan.removals.length > 0) {
      await runPrivateStep(
        repo,
        "git update-index",
        ["update-index", "-z", "--force-remove", "--stdin"],
        { input: pathInput(plan.removals) },
      );
    }
    if (writes.length > 0) {
      await runPrivateStep(repo, "git update-index", ["update-index", "-z", "--index-info"], {
        input: indexInput(writes),
      });
    }
    // Fills the stat data the index writes leave at zero, so an unchanged
    // file costs no hashing at the next snapshot.
    const needsRefresh =
      writes.length > 0 || tracked.some((entry) => entry.mtime === null || entry.mtime === "0:0");
    if (needsRefresh) await refreshStats(repo, name, log);
    const tree = await runPrivateStep(repo, "git write-tree", ["write-tree"]);
    const treeId = tree.stdout.toString("latin1").trim();

    const head: HeadState = await readHead(gitFd);
    const parent = head.id;

    // An unborn HEAD has no commit; a HEAD that names a missing object still
    // has a parent, and the tree read then fails loudly instead of starting a
    // new history.
    if (parent !== null) {
      const parentTree = await runPrivateStep(repo, "git rev-parse", [
        "rev-parse",
        "--verify",
        "-q",
        `${parent}^{tree}`,
      ]);
      if (parentTree.stdout.toString("latin1").trim() === treeId) return false;
    } else if (plan.finalPaths.size === 0) {
      return false;
    }

    const message = `Desk snapshot: ${reason}`;
    const commitArgs = ["commit-tree", treeId];
    if (parent !== null) commitArgs.push("-p", parent);
    commitArgs.push("-m", message);
    const commit = await runPrivateStep(repo, "git commit-tree", commitArgs);

    await publishCommit(gitFd, {
      privateDir,
      commit: commit.stdout.toString("latin1").trim(),
      parent,
      head,
      message,
      log,
    });
    log.info(`snapshot: committed ${name} (${reason})`);
    return true;
  } finally {
    await rm(privateDir, { recursive: true, force: true });
  }
}

// One snapshot on a pinned project directory: the descriptor is the root of
// every lookup, so no `realpathSync` of a name decides what the project is.
// The work tree named to Git comes from the descriptor (the kernel's answer
// for what it pins), so the name the project travels under never enters the
// commands.
async function runSnapshot(
  rootFd: number,
  name: string,
  reason: string,
  log: SnapshotLog,
): Promise<boolean> {
  try {
    const workTree = realPathOfFd(rootFd);
    let entry = await lstatOrNullChain(rootFd, [GIT]);
    if (entry === null) {
      await createRepositorySkeleton(rootFd);
      entry = await lstatOrNullChain(rootFd, [GIT]);
    }
    if (entry === null || !entry.isDirectory()) {
      log.warn(`snapshot: the repository of ${name} is not a directory; skipping this project`);
      return false;
    }

    // The repository directory is opened once through the project directory's
    // descriptor. The descriptor pins the inode, so a later rename or a
    // symlink planted at `.git` cannot redirect a write; the fstat confirms it
    // is the directory that was just inspected.
    let gitHandle: FileHandle;
    try {
      gitHandle = await openDirectoryChain(rootFd, [GIT]);
    } catch (error) {
      if (isPathChanged(error)) {
        log.warn(`snapshot: the repository of ${name} is not a directory; skipping this project`);
        return false;
      }
      throw error;
    }
    try {
      const stat = await gitHandle.stat({ bigint: true });
      if (stat.dev !== entry.dev || stat.ino !== entry.ino) {
        log.warn(`snapshot: the repository of ${name} was replaced; skipping this project`);
        return false;
      }
      const gitDir = realpathSync(descriptorPath(gitHandle.fd));
      if (!isInside(workTree, gitDir)) {
        log.warn(`snapshot: the repository of ${name} points outside the project; skipping`);
        return false;
      }
      return await snapshotInRepository(rootFd, gitHandle.fd, workTree, gitDir, reason, log);
    } finally {
      await gitHandle.close();
    }
  } catch (error) {
    if (error instanceof StepFailure) {
      log.warn(`snapshot: ${error.step} failed for ${name} (${error.detail})`);
    } else {
      log.warn(`snapshot: failed for ${name} (${causeOf(error)})`);
    }
    return false;
  }
}

// Takes one snapshot of every project that may have changes, all through the
// workspace descriptor Desk opened itself. `snapshot` itself skips a clean
// project, so a catch-up needs no separate Git query.
export async function catchUp(user: UserContext, log: SnapshotLog = consoleLog): Promise<void> {
  const workspace = openDirectoryNoFollow(user.workspace);
  if (workspace === null) {
    log.warn("catch-up: the workspace is not a directory; skipping");
    return;
  }
  let names: string[];
  try {
    const entries = await readdir(fdPath(workspace), { withFileTypes: true });
    // Directories, and the names that claim to be ones: a symlink at a
    // project entry reaches the open below, which refuses it with one
    // warning instead of the listing quietly dropping it.
    names = entries
      .filter(
        (entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()),
      )
      .map((entry) => entry.name);
  } catch (error) {
    // The cause code only: the error's message embeds the absolute path.
    log.warn(`catch-up: cannot read the workspace (${causeOf(error)})`);
    closeSync(workspace);
    return;
  }
  try {
    for (const name of names) {
      // The project entry is opened through the workspace descriptor. A link
      // at a project entry (`ENOTDIR` here, `ELOOP` when it loops), a project
      // deleted between the listing and this open (`ENOENT`), and one `desk`
      // cannot open (`EACCES`) each skip that one project — the pass goes on,
      // exactly as an unreadable project below does.
      let project: number;
      try {
        project = openSync(fdPath(workspace, name), C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
      } catch (error) {
        log.warn(`catch-up: cannot read ${name} (${causeOf(error)})`);
        continue;
      }
      let contents: string[];
      try {
        contents = await readdir(fdPath(project));
      } catch (error) {
        log.warn(`catch-up: cannot read ${name} (${causeOf(error)})`);
        continue;
      } finally {
        closeSync(project);
      }
      if (contents.length === 0) continue;
      await snapshotThroughWorkspace(workspace, name, "catch-up", log);
    }
  } finally {
    closeSync(workspace);
  }
}

// One snapshot addressed through an already-pinned workspace descriptor, so a
// workspace renamed mid-pass keeps receiving the pass's snapshots and a link
// planted at a project's name snapshots nothing.
function snapshotThroughWorkspace(
  workspaceFd: number,
  name: string,
  reason: string,
  log: SnapshotLog,
): Promise<boolean> {
  const fd = openDirectoryNoFollow(fdPath(workspaceFd, name));
  if (fd === null) {
    log.warn("snapshot: the project is not a directory; skipping");
    return Promise.resolve(false);
  }
  return snapshotOnFd(fd, reason, log);
}
