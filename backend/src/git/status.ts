import { type StdioOptions, spawn } from "node:child_process";
import { type BigIntStats, realpathSync } from "node:fs";
import { type FileHandle, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextDecoder } from "node:util";
import type { GitChanges, GitCommit, GitRemote, ProjectGit } from "@desk/contract";
import {
  confineArguments,
  confineProgram,
  gitStatusConfinementRules,
} from "../common/confinement.js";
import { isInside } from "../files/paths.js";
import type { ProjectHandle } from "../projects/service.js";
import {
  descriptorPath,
  isPathChanged,
  lstatChain,
  openDirectoryChain,
  openFileChain,
  readFileChain,
  splitPath,
} from "./descriptors.js";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "./env.js";
import { type HeadState, readHead, readRef } from "./publish.js";

// A read-only summary of the project root's own Git repository. Git never runs
// against that repository as a repository: Desk reads `.git/config`, `HEAD`,
// the upstream ref, the index and the shallow boundary through descriptors it
// opened itself, and runs the few read-only commands in a private repository
// with the fixed configuration, confined to the project as read-only. The
// project's own configuration, hooks, filters, refs and logs never govern a
// command.

export interface GitSummaryLog {
  warn(message: string): void;
}

export interface GitSummaryOptions {
  log?: GitSummaryLog;
  timeoutMs?: number;
}

export type GitSummaryArgument = GitSummaryLog | GitSummaryOptions;

const READ_TIMEOUT_MS = 15_000;
const REMOVAL_WARNING = "git summary: the private repository was not removed";

// The child always sees the project directory descriptor as fd 3; input
// descriptors (the config copy for one command) follow it.
const PROJECT_FD = 3;
// The per-command ceiling; the whole read has its own deadline of
// `READ_TIMEOUT_MS` by default and each command gets what remains of it.
const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const CONFIG_MAX = 1024 * 1024;
// Same caps as the snapshot's copy of the project-controlled repository files.
const INDEX_MAX = 64 * 1024 * 1024;
const EXCLUDE_MAX = 16 * 1024 * 1024;
const SHALLOW_MAX = 16 * 1024 * 1024;

// The same hardening flags the snapshot runs with. The private repository's
// configuration already lacks every project-defined command, and the fixed
// environment pins the pager and editor; these are defense in depth.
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

const CONFIG_PATTERN =
  "^(remote\\..*\\.(url|fetch)|branch\\..*\\.(remote|merge)|core\\.(filemode|symlinks|ignorecase|autocrlf|eol|precomposeunicode))$";

const GIT = Buffer.from(".git");
const CONFIG = Buffer.from("config");
const INDEX = Buffer.from("index");
const SHALLOW = Buffer.from("shallow");
const INFO = Buffer.from("info");
const EXCLUDE = Buffer.from("exclude");
const BRANCH_PREFIX = Buffer.from("refs/heads/");
const DOT_LOCK = Buffer.from(".lock");
const DOT = Buffer.from(".");
const REF_FORBIDDEN = new Set([0x20, 0x7e, 0x5e, 0x3a, 0x3f, 0x2a, 0x5b, 0x5c]);
const OBJECT_ID = /^[0-9a-f]{40,64}$/;
const COMMIT_HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SHORT_HASH = /^[0-9a-f]{4,64}$/;

interface GitResult {
  code: number;
  stdout: Buffer;
  signal: string | null;
  timedOut: boolean;
  tooLarge: boolean;
  spawnError: boolean;
}

interface SpawnOptions {
  // Descriptors inherited after the project directory descriptor, so the
  // child sees them as fd 4, 5, ...
  extraFds?: number[];
}

class GitReadFailure extends Error {
  readonly step: string;
  readonly detail: string;

  constructor(step: string, detail: string) {
    super(`${step} failed (${detail})`);
    this.step = step;
    this.detail = detail;
  }
}

function failure(step: string, detail: string): GitReadFailure {
  return new GitReadFailure(step, detail);
}

function exitDetail(result: GitResult): string {
  let reason: string | null = null;
  if (result.spawnError) reason = "could not start";
  else if (result.timedOut) reason = "timed out";
  else if (result.tooLarge) reason = "output too large";
  else if (result.signal !== null) reason = `signal ${result.signal}`;
  return reason === null ? `exit ${result.code}` : `exit ${result.code} (${reason})`;
}

function commandSucceeded(result: GitResult): boolean {
  return (
    !result.spawnError &&
    !result.timedOut &&
    !result.tooLarge &&
    result.signal === null &&
    result.code === 0
  );
}

function timedOutResult(): GitResult {
  return {
    code: 1,
    stdout: Buffer.alloc(0),
    signal: null,
    timedOut: true,
    tooLarge: false,
    spawnError: false,
  };
}

function spawnGit(
  privateDir: string,
  workTree: string,
  projectFd: number,
  args: string[],
  environment: Record<string, string>,
  timeoutMs: number,
  options: SpawnOptions = {},
): Promise<GitResult> {
  if (timeoutMs <= 0) return Promise.resolve(timedOutResult());
  return new Promise((resolvePromise) => {
    const extraFds = [projectFd, ...(options.extraFds ?? [])];
    const command = [
      ...confineArguments(gitStatusConfinementRules(PROJECT_FD, privateDir)),
      "git",
      ...HARDENING_FLAGS,
      `--git-dir=${privateDir}`,
      `--work-tree=${workTree}`,
      // The workspace belongs to the user account and the private repository
      // to the backend account, so Git refuses ownership unless both paths are
      // trusted explicitly.
      "-c",
      `safe.directory=${workTree}`,
      "-c",
      `safe.directory=${privateDir}`,
      ...args,
    ];
    const child = spawn(confineProgram(), command, {
      cwd: workTree,
      env: environment,
      stdio: ["ignore", "pipe", "ignore", ...extraFds] as StdioOptions,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    let timedOut = false;
    let spawnError = false;
    let settled = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill("SIGKILL");
      },
      Math.min(GIT_TIMEOUT_MS, timeoutMs),
    );
    const finish = (code: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        code: code ?? 1,
        stdout: Buffer.concat(chunks),
        signal: code === null ? signal : null,
        timedOut,
        tooLarge,
        spawnError,
      });
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > GIT_MAX_BUFFER) {
        tooLarge = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", () => {
      spawnError = true;
      finish(1, null);
    });
    child.on("close", (code, signal) => finish(code, code === null ? signal : null));
  });
}

function privateEnvironment(
  privateDir: string,
  workTree: string,
  realGitDir: string,
): Record<string, string> {
  return gitEnvironment({
    gitDir: privateDir,
    workTree,
    indexFile: join(privateDir, "index"),
    objectsDir: join(privateDir, "objects"),
    alternateObjectsDir: join(realGitDir, "objects"),
  });
}

interface ConfigData {
  entries: { key: string; value: Buffer | null }[];
}

function parseConfigOutput(output: Buffer): ConfigData["entries"] {
  if (output.length === 0) return [];
  if (output[output.length - 1] !== 0) {
    throw failure("config", "exit 0 (malformed output)");
  }
  const entries: ConfigData["entries"] = [];
  let start = 0;
  for (let position = 0; position < output.length; position += 1) {
    if (output[position] !== 0) continue;
    const entry = output.subarray(start, position);
    start = position + 1;
    if (entry.length === 0) throw failure("config", "exit 0 (malformed output)");
    const newline = entry.indexOf(0x0a);
    let key: string;
    let value: Buffer | null;
    if (newline < 0) {
      key = entry.toString("latin1");
      value = null;
    } else {
      key = entry.subarray(0, newline).toString("latin1");
      value = Buffer.from(entry.subarray(newline + 1));
    }
    if (key.length === 0) throw failure("config", "exit 0 (malformed output)");
    entries.push({ key, value });
  }
  return entries;
}

async function readConfig(
  projectFd: number,
  gitFd: number,
  privateDir: string,
  workTree: string,
  realGitDir: string,
  deadline: number,
): Promise<ConfigData> {
  let handle: FileHandle;
  try {
    handle = await openFileChain(gitFd, CONFIG);
  } catch (error) {
    if (isPathChanged(error, "ENOENT")) return { entries: [] };
    throw failure("config", "no exit status (the file cannot be read)");
  }
  try {
    let stat: BigIntStats;
    try {
      stat = await handle.stat({ bigint: true });
    } catch {
      throw failure("config", "no exit status (the file cannot be read)");
    }
    if (!stat.isFile()) throw failure("config", "no exit status (not a regular file)");
    if (stat.size > BigInt(CONFIG_MAX)) {
      throw failure("config", "no exit status (larger than 1 MiB)");
    }
    // The descriptor is inherited as fd 4 (the project directory is fd 3).
    const result = await spawnGit(
      privateDir,
      workTree,
      projectFd,
      [
        "config",
        "--file",
        `/proc/self/fd/${PROJECT_FD + 1}`,
        "--no-includes",
        "--null",
        "--get-regexp",
        CONFIG_PATTERN,
      ],
      privateEnvironment(privateDir, workTree, realGitDir),
      deadline - Date.now(),
      { extraFds: [handle.fd] },
    );
    if (
      result.code === 1 &&
      !result.spawnError &&
      !result.timedOut &&
      !result.tooLarge &&
      result.signal === null
    ) {
      // `--get-regexp` exits 1 when no key matches.
      return { entries: [] };
    }
    if (!commandSucceeded(result)) throw failure("config", exitDetail(result));
    return { entries: parseConfigOutput(result.stdout) };
  } finally {
    await handle.close();
  }
}

function normalizeBoolean(value: Buffer | null): string | null {
  // A key with no value is true in Git's boolean parser.
  if (value === null) return "true";
  const text = value.toString("latin1").toLowerCase();
  if (text === "true" || text === "yes" || text === "on" || text === "1") return "true";
  if (text === "false" || text === "no" || text === "off" || text === "0" || text === "") {
    return "false";
  }
  return null;
}

function normalizeAutocrlf(value: Buffer | null): string | null {
  if (value !== null && value.toString("latin1").toLowerCase() === "input") return "input";
  return normalizeBoolean(value);
}

function normalizeEol(value: Buffer | null): string | null {
  if (value === null) return null;
  const text = value.toString("latin1").toLowerCase();
  return text === "lf" || text === "crlf" || text === "native" ? text : null;
}

interface ParsedConfig {
  // First non-empty value of `remote.<name>.url`, keyed by the latin1 bytes
  // of the name. A remote whose first value is empty has no entry here.
  remotes: Map<string, Buffer>;
  // All `remote.<name>.fetch` values in configuration order.
  remoteFetch: Map<string, Buffer[]>;
  branchRemote: Map<string, Buffer>;
  branchMerge: Map<string, Buffer>;
  core: Map<string, Buffer | null>;
}

function parseConfig(config: ConfigData): ParsedConfig {
  const remotes = new Map<string, Buffer>();
  const remoteUrlSeen = new Set<string>();
  const remoteFetch = new Map<string, Buffer[]>();
  const branchRemote = new Map<string, Buffer>();
  const branchMerge = new Map<string, Buffer>();
  const core = new Map<string, Buffer | null>();
  for (const { key, value } of config.entries) {
    if (key.startsWith("remote.") && key.endsWith(".url")) {
      const name = key.slice("remote.".length, -".url".length);
      if (name.length === 0) continue;
      // Git fetches from the first configured URL; later values do not
      // replace it, and an empty first value means the remote has no address.
      if (!remoteUrlSeen.has(name)) {
        remoteUrlSeen.add(name);
        if (value !== null && value.length > 0) remotes.set(name, value);
      }
      continue;
    }
    if (key.startsWith("remote.") && key.endsWith(".fetch")) {
      const name = key.slice("remote.".length, -".fetch".length);
      if (name.length === 0) continue;
      const values = remoteFetch.get(name) ?? [];
      values.push(value === null ? Buffer.alloc(0) : value);
      remoteFetch.set(name, values);
      continue;
    }
    if (key.startsWith("branch.") && key.endsWith(".remote")) {
      const name = key.slice("branch.".length, -".remote".length);
      if (name.length === 0) continue;
      branchRemote.set(name, value === null ? Buffer.alloc(0) : value);
      continue;
    }
    if (key.startsWith("branch.") && key.endsWith(".merge")) {
      const name = key.slice("branch.".length, -".merge".length);
      if (name.length === 0) continue;
      branchMerge.set(name, value === null ? Buffer.alloc(0) : value);
      continue;
    }
    if (key.startsWith("core.")) {
      const name = key.slice("core.".length);
      if (
        name === "filemode" ||
        name === "symlinks" ||
        name === "ignorecase" ||
        name === "autocrlf" ||
        name === "eol" ||
        name === "precomposeunicode"
      ) {
        core.set(name, value);
      }
    }
  }
  return { remotes, remoteFetch, branchRemote, branchMerge, core };
}

function privateConfig(core: Map<string, Buffer | null>): string {
  let content = GIT_CONFIG_CONTENT;
  const append = (key: string, normalized: string | null): void => {
    if (!core.has(key) || normalized === null) return;
    content += `\t${key} = ${normalized}\n`;
  };
  append("filemode", normalizeBoolean(core.get("filemode") ?? null));
  append("symlinks", normalizeBoolean(core.get("symlinks") ?? null));
  append("ignorecase", normalizeBoolean(core.get("ignorecase") ?? null));
  append("autocrlf", normalizeAutocrlf(core.get("autocrlf") ?? null));
  append("eol", normalizeEol(core.get("eol") ?? null));
  append("precomposeunicode", normalizeBoolean(core.get("precomposeunicode") ?? null));
  return content;
}

async function readShallow(gitFd: number): Promise<Buffer | null> {
  let handle: FileHandle;
  try {
    handle = await openFileChain(gitFd, SHALLOW);
  } catch (error) {
    if (isPathChanged(error, "ENOENT")) return null;
    throw failure("shallow", "no exit status (the file cannot be read)");
  }
  try {
    let stat: BigIntStats;
    try {
      stat = await handle.stat({ bigint: true });
    } catch {
      throw failure("shallow", "no exit status (the file cannot be read)");
    }
    if (!stat.isFile()) throw failure("shallow", "no exit status (not a regular file)");
    if (stat.size > BigInt(SHALLOW_MAX)) {
      throw failure("shallow", "no exit status (larger than 16 MiB)");
    }
    try {
      return await handle.readFile();
    } catch {
      throw failure("shallow", "no exit status (the file cannot be read)");
    }
  } finally {
    await handle.close();
  }
}

async function writePrivateRepository(
  privateDir: string,
  gitFd: number,
  head: HeadState,
  core: Map<string, Buffer | null>,
): Promise<BigIntStats | null> {
  await writeFile(join(privateDir, "config"), privateConfig(core), { mode: 0o644 });
  await writeFile(
    join(privateDir, "HEAD"),
    head.id === null ? "ref: refs/heads/desk-status\n" : `${head.id}\n`,
    { mode: 0o644 },
  );
  await mkdir(join(privateDir, "refs"), { recursive: true });
  await mkdir(join(privateDir, "objects"), { recursive: true });

  let usedIndex: BigIntStats | null = null;
  // A status needs the project's index byte for byte. A missing, non-regular
  // or oversized index is refused; a split index is caught by Git when its
  // shared file cannot be found in the private repository. Before the first
  // commit a repository can have no index yet, and then there is none to copy.
  let indexEntry: BigIntStats | null = null;
  try {
    indexEntry = await lstatChain(gitFd, [INDEX]);
  } catch (error) {
    if (isPathChanged(error, "ENOENT")) {
      if (head.id !== null) {
        throw failure("index", "no exit status (the repository has no index)");
      }
    } else {
      throw failure("index", "no exit status (the index cannot be read)");
    }
  }
  if (indexEntry !== null) {
    if (!indexEntry.isFile()) {
      throw failure("index", "no exit status (the index is not a regular file)");
    }
    let index: Buffer;
    try {
      index = await readFileChain(gitFd, INDEX, INDEX_MAX, "repository index");
    } catch {
      throw failure("index", "no exit status (the index cannot be read)");
    }
    const copy = join(privateDir, "index");
    await writeFile(copy, index, { mode: 0o644 });
    try {
      await utimes(copy, Number(indexEntry.atimeNs) / 1e9, Number(indexEntry.mtimeNs) / 1e9);
    } catch {
      // Timestamp preservation only avoids extra hashing; correctness does not
      // depend on it.
    }
    usedIndex = indexEntry;
  }

  // A shallow clone's boundary only lives in this file; without the copy the
  // private repository cannot parse commits whose parent is outside it.
  const shallow = await readShallow(gitFd);
  if (shallow !== null) {
    await writeFile(join(privateDir, "shallow"), shallow, { mode: 0o644 });
  }

  try {
    const info = await openDirectoryChain(gitFd, [INFO]);
    try {
      let exclude: Buffer;
      try {
        exclude = await readFileChain(info.fd, EXCLUDE, EXCLUDE_MAX, "repository info/exclude");
      } catch (error) {
        if (isPathChanged(error, "ENOENT") || isPathChanged(error, "ELOOP")) return usedIndex;
        throw failure("exclude", "no exit status (info/exclude cannot be read)");
      }
      await mkdir(join(privateDir, "info"));
      await writeFile(join(privateDir, "info", "exclude"), exclude, { mode: 0o644 });
    } finally {
      await info.close();
    }
  } catch (error) {
    if (error instanceof GitReadFailure) throw error;
    if (!isPathChanged(error)) {
      throw failure("exclude", "no exit status (info/exclude cannot be read)");
    }
  }
  return usedIndex;
}

interface ParsedStatus {
  // Null before the first commit, where Git prints "(initial)".
  oid: string | null;
  changes: GitChanges;
}

const STATUS_XY_BYTES = new Set([
  0x20, 0x2e, 0x4d, 0x41, 0x44, 0x52, 0x43, 0x54, 0x55, 0x58, 0x3f, 0x21,
]);
const DELETED_RANK = 3;
const ADDED_RANK = 2;
const MODIFIED_RANK = 1;
const CONFLICTS_RANK = 4;
const GIT_META = Buffer.from(".git");

function malformedStatus(): GitReadFailure {
  return failure("status", "exit 0 (malformed output)");
}

function isGitMetaPath(path: Buffer): boolean {
  if (path.length === GIT_META.length) return path.equals(GIT_META);
  return (
    path.length > GIT_META.length &&
    path.subarray(0, GIT_META.length).equals(GIT_META) &&
    path[GIT_META.length] === 0x2f
  );
}

function splitStatusRecord(
  record: Buffer,
  type: string,
  spaces: number,
): { xy: Buffer; path: Buffer } {
  const fields: Buffer[] = [];
  let start = 0;
  for (let count = 0; count < spaces; count += 1) {
    const next = record.indexOf(0x20, start);
    if (next < 0) throw malformedStatus();
    fields.push(record.subarray(start, next));
    start = next + 1;
  }
  const fieldType = fields[0];
  if (fieldType === undefined || fieldType.toString("latin1") !== type) throw malformedStatus();
  for (const field of fields.slice(1)) {
    if (field.length === 0) throw malformedStatus();
  }
  const xy = fields[1];
  if (xy === undefined || xy.length !== 2) throw malformedStatus();
  if (!STATUS_XY_BYTES.has(xy.readUInt8(0)) || !STATUS_XY_BYTES.has(xy.readUInt8(1))) {
    throw malformedStatus();
  }
  const path = record.subarray(start);
  if (path.length === 0) throw malformedStatus();
  return { xy, path };
}

function parseStatus(output: Buffer): ParsedStatus {
  const categories = new Map<string, number>();
  let branchOid: string | null = null;
  let initial = false;
  let start = 0;
  while (start < output.length) {
    const nul = output.indexOf(0, start);
    if (nul < 0) throw malformedStatus();
    const record = output.subarray(start, nul);
    start = nul + 1;
    if (record.length === 0) throw malformedStatus();
    const first = record.readUInt8(0);
    if (first === 0x23) {
      // Comment header: branch.oid is the commit the output describes; other
      // headers are ignored.
      const text = record.toString("latin1");
      const prefix = "# branch.oid ";
      if (text.startsWith(prefix)) {
        const value = text.slice(prefix.length).trim();
        if (value === "(initial)") {
          initial = true;
        } else {
          if (!COMMIT_HASH.test(value)) throw malformedStatus();
          branchOid = value;
        }
      }
      continue;
    }
    if (first === 0x31) {
      const { xy, path } = splitStatusRecord(record, "1", 8);
      const x = xy.readUInt8(0);
      const y = xy.readUInt8(1);
      let rank: number;
      if (x === 0x44 || y === 0x44) rank = DELETED_RANK;
      else if (x === 0x41 || y === 0x41) rank = ADDED_RANK;
      else rank = MODIFIED_RANK;
      const key = path.toString("latin1");
      const current = categories.get(key);
      if (current === undefined || rank > current) categories.set(key, rank);
      continue;
    }
    if (first === 0x75) {
      const { path } = splitStatusRecord(record, "u", 10);
      const key = path.toString("latin1");
      categories.set(key, CONFLICTS_RANK);
      continue;
    }
    if (first === 0x3f) {
      if (record.length < 3 || record.readUInt8(1) !== 0x20) throw malformedStatus();
      const path = record.subarray(2);
      if (path.length === 0) throw malformedStatus();
      if (isGitMetaPath(path)) continue;
      const key = path.toString("latin1");
      const current = categories.get(key);
      if (current === undefined || ADDED_RANK > current) categories.set(key, ADDED_RANK);
      continue;
    }
    if (first === 0x21) {
      if (record.length < 3 || record.readUInt8(1) !== 0x20) throw malformedStatus();
      continue;
    }
    // A rename/copied record cannot appear with --no-renames, and no other
    // record type is expected.
    throw malformedStatus();
  }
  if (branchOid === null && !initial) throw malformedStatus();
  const changes: GitChanges = { modified: 0, added: 0, deleted: 0, conflicts: 0 };
  for (const rank of categories.values()) {
    if (rank === CONFLICTS_RANK) changes.conflicts += 1;
    else if (rank === DELETED_RANK) changes.deleted += 1;
    else if (rank === ADDED_RANK) changes.added += 1;
    else changes.modified += 1;
  }
  return { oid: branchOid, changes };
}

function parseLogOutput(output: Buffer, expectedOid: string): GitCommit | null {
  let rest = output;
  const first = rest.indexOf(0);
  if (first < 0) return null;
  const hash = rest.subarray(0, first).toString("latin1");
  rest = rest.subarray(first + 1);
  const second = rest.indexOf(0);
  if (second < 0) return null;
  const shortHash = rest.subarray(0, second).toString("latin1");
  rest = rest.subarray(second + 1);
  const third = rest.indexOf(0);
  if (third < 0) return null;
  const timestamp = rest.subarray(0, third).toString("latin1");
  rest = rest.subarray(third + 1);
  if (!COMMIT_HASH.test(hash) || hash !== expectedOid) return null;
  if (!SHORT_HASH.test(shortHash)) return null;
  if (!/^\d+$/.test(timestamp)) return null;
  const seconds = Number(timestamp);
  const milliseconds = seconds * 1000;
  if (!Number.isSafeInteger(seconds) || !Number.isSafeInteger(milliseconds)) return null;
  let subjectBytes = rest;
  if (subjectBytes.length > 0 && subjectBytes[subjectBytes.length - 1] === 0x0a) {
    subjectBytes = subjectBytes.subarray(0, -1);
  }
  const subject = subjectBytes.toString("utf8").replace(/\p{Cc}/gu, "");
  return { hash, shortHash, committedAt: milliseconds, subject };
}

function validRefName(ref: Buffer): boolean {
  if (ref.length === 0) return false;
  const text = ref.toString("latin1");
  if (text === "@") return false;
  if (ref[0] === 0x2f || ref[ref.length - 1] === 0x2f) return false;
  if (ref[ref.length - 1] === 0x2e) return false;
  for (const byte of ref) {
    if (byte < 0x20 || byte === 0x7f || REF_FORBIDDEN.has(byte)) return false;
  }
  if (text.includes("..") || text.includes("@{")) return false;
  return splitPath(ref).every(
    (part) =>
      part.length > 0 &&
      part[0] !== 0x2e &&
      !(
        part.length > DOT_LOCK.length &&
        part.subarray(part.length - DOT_LOCK.length).equals(DOT_LOCK)
      ),
  );
}

function countStars(value: string): number {
  let count = 0;
  for (const char of value) if (char === "*") count += 1;
  return count;
}

type RefSpec =
  | { kind: "skip" }
  | {
      kind: "mapping";
      source: string;
      destination: string;
      sourceWildcard: boolean;
    };

function parseRefSpec(value: string): RefSpec | null {
  if (value.startsWith("^")) return { kind: "skip" };
  let rest = value;
  if (rest.startsWith("+")) rest = rest.slice(1);
  const colon = rest.indexOf(":");
  if (colon < 0) return { kind: "skip" };
  if (rest.indexOf(":", colon + 1) >= 0) return null;
  const source = rest.slice(0, colon);
  const rawDestination = rest.slice(colon + 1);
  if (rawDestination === "") return { kind: "skip" };
  if (source === "") return null;
  const sourceStars = countStars(source);
  const destinationStars = countStars(rawDestination);
  if (sourceStars > 1 || destinationStars > 1) return null;
  if (sourceStars === 1 && destinationStars !== 1) return null;
  if (sourceStars === 0 && destinationStars !== 0) return null;
  const destination = rawDestination.startsWith("refs/")
    ? rawDestination
    : `refs/heads/${rawDestination}`;
  const sourceCheck = Buffer.from(source.replaceAll("*", "x"), "latin1");
  const destinationCheck = Buffer.from(destination.replaceAll("*", "x"), "latin1");
  if (!validRefName(sourceCheck) || !validRefName(destinationCheck)) return null;
  return {
    kind: "mapping",
    source,
    destination,
    sourceWildcard: sourceStars === 1,
  };
}

function resolveTrackingRef(mergeRef: Buffer, fetchValues: Buffer[] | undefined): Buffer | null {
  if (fetchValues === undefined || fetchValues.length === 0) return null;
  if (!validRefName(mergeRef)) return null;
  const mergeText = mergeRef.toString("latin1");
  const specs: Extract<RefSpec, { kind: "mapping" }>[] = [];
  for (const raw of fetchValues) {
    const parsed = parseRefSpec(raw.toString("latin1"));
    if (parsed === null) return null;
    if (parsed.kind === "mapping") specs.push(parsed);
  }
  for (const spec of specs) {
    let matched: string | null = null;
    if (spec.sourceWildcard) {
      const starIndex = spec.source.indexOf("*");
      const prefix = spec.source.slice(0, starIndex);
      const suffix = spec.source.slice(starIndex + 1);
      if (
        mergeText.length >= prefix.length + suffix.length &&
        mergeText.startsWith(prefix) &&
        mergeText.endsWith(suffix)
      ) {
        matched = mergeText.slice(prefix.length, mergeText.length - suffix.length);
      }
    } else if (mergeText === spec.source) {
      matched = "";
    }
    if (matched === null) continue;
    const destinationText = spec.sourceWildcard
      ? spec.destination.replace("*", matched)
      : spec.destination;
    const resolved = Buffer.from(destinationText, "latin1");
    return validRefName(resolved) ? resolved : null;
  }
  return null;
}

function parseCounts(output: Buffer): [number, number] | null {
  const match = /^(\d+)\t(\d+)\n?$/.exec(output.toString("latin1"));
  if (match === null) return null;
  const ahead = Number(match[1]);
  const behind = Number(match[2]);
  if (!Number.isSafeInteger(ahead) || !Number.isSafeInteger(behind)) return null;
  return [ahead, behind];
}

const CONTROL_CHARS = /\p{Cc}/u;
const UTF8 = new TextDecoder("utf-8", { fatal: true });
const LABEL_MAX = 200;

function capLabel(label: string): string {
  if (label.length === 0) return label;
  const characters = [...label];
  return characters.length > LABEL_MAX ? characters.slice(0, LABEL_MAX).join("") : label;
}

function decodeUrl(bytes: Buffer): string | null {
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    return null;
  }
  if (text.length === 0 || CONTROL_CHARS.test(text)) return null;
  return text;
}

interface RemoteDisplay {
  label: string | null;
  href: string | null;
}

const NO_DISPLAY: RemoteDisplay = { label: null, href: null };

function urlDisplay(raw: string, kind: "http" | "ssh" | "git" | "file"): RemoteDisplay | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (kind === "http") {
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.host === "") return null;
    let path = url.pathname;
    for (;;) {
      if (path.endsWith("/")) path = path.slice(0, -1);
      else if (path.endsWith(".git")) path = path.slice(0, -4);
      else break;
    }
    const label = capLabel(url.host + path);
    const href = `${url.protocol}//${url.host}${path}`;
    if (label.length === 0) return null;
    return { label, href };
  }
  if (kind === "ssh") {
    if (url.protocol !== "ssh:" || url.host === "") return null;
    const label = capLabel(url.host + url.pathname);
    return label.length === 0 ? null : { label, href: null };
  }
  if (kind === "git") {
    if (url.protocol !== "git:" || url.host === "") return null;
    const label = capLabel(url.host + url.pathname);
    return label.length === 0 ? null : { label, href: null };
  }
  if (url.protocol !== "file:") return null;
  const label = capLabel(url.pathname);
  return label.length === 0 ? null : { label, href: null };
}

function parseRemoteUrl(bytes: Buffer): RemoteDisplay {
  const raw = decodeUrl(bytes);
  if (raw === null) return NO_DISPLAY;
  if (raw.startsWith("/")) {
    return { label: capLabel(raw), href: null };
  }
  const separator = raw.indexOf("://");
  if (separator > 0) {
    const scheme = raw.slice(0, separator).toLowerCase();
    if (scheme === "http" || scheme === "https") {
      return urlDisplay(raw, "http") ?? NO_DISPLAY;
    }
    if (scheme === "ssh") return urlDisplay(raw, "ssh") ?? NO_DISPLAY;
    if (scheme === "git") return urlDisplay(raw, "git") ?? NO_DISPLAY;
    if (scheme === "file") return urlDisplay(raw, "file") ?? NO_DISPLAY;
    return NO_DISPLAY;
  }
  if (/^file:/i.test(raw)) return urlDisplay(raw, "file") ?? NO_DISPLAY;
  if (/^https?:/i.test(raw)) return urlDisplay(raw, "http") ?? NO_DISPLAY;
  // scp-style `[user@]host:path`: the user part is a credential or account and
  // is dropped from the label.
  const scp = /^(?:[^/@:\s]+@)?([^/@:\s]+):(.+)$/.exec(raw);
  if (scp !== null) {
    const host = scp[1];
    const path = scp[2];
    if (host !== undefined && path !== undefined) {
      return { label: capLabel(`${host}:${path}`), href: null };
    }
  }
  return NO_DISPLAY;
}

interface UpstreamInfo {
  remoteKey: string;
  remoteName: string;
  upstream: string;
  ref: Buffer | null;
}

function findUpstream(head: HeadState, config: ParsedConfig): UpstreamInfo | null {
  if (head.ref === null) return null;
  const branchKey = head.ref.subarray(BRANCH_PREFIX.length).toString("latin1");
  const remoteValue = config.branchRemote.get(branchKey);
  const mergeValue = config.branchMerge.get(branchKey);
  if (remoteValue === undefined || mergeValue === undefined) return null;
  if (remoteValue.length === 0 || remoteValue.equals(DOT)) return null;
  if (!mergeValue.subarray(0, BRANCH_PREFIX.length).equals(BRANCH_PREFIX)) return null;
  const branch = mergeValue.subarray(BRANCH_PREFIX.length);
  if (branch.length === 0) return null;
  const upstream = Buffer.concat([remoteValue, Buffer.from("/"), branch]);
  const remoteKey = remoteValue.toString("latin1");
  const ref = resolveTrackingRef(mergeValue, config.remoteFetch.get(remoteKey));
  return {
    remoteKey,
    remoteName: remoteValue.toString("utf8"),
    upstream: upstream.toString("utf8"),
    ref,
  };
}

function makeRemote(name: string, url: Buffer | undefined): GitRemote {
  if (url === undefined) return { name, label: null, href: null };
  const display = parseRemoteUrl(url);
  return { name, label: display.label, href: display.href };
}

function sameHead(a: HeadState, b: HeadState): boolean {
  if (a.id !== b.id) return false;
  if (a.ref === null || b.ref === null) return a.ref === b.ref;
  return a.ref.equals(b.ref);
}

function sameIndex(a: BigIntStats, b: BigIntStats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

// One attempt of the summary. Returns null when HEAD or the index moved while
// the attempt ran, so the caller can start the whole read over.
async function summarize(
  handle: ProjectHandle,
  log: GitSummaryLog | undefined,
  deadline: number,
): Promise<ProjectGit | null> {
  let entry: BigIntStats;
  try {
    entry = await lstatChain(handle.fd, [GIT]);
  } catch (error) {
    if (isPathChanged(error)) return { state: "none" };
    throw failure(".git", "no exit status (the directory cannot be inspected)");
  }
  if (!entry.isDirectory()) return { state: "none" };

  let gitHandle: FileHandle;
  try {
    gitHandle = await openDirectoryChain(handle.fd, [GIT]);
  } catch (error) {
    if (isPathChanged(error, "ENOENT")) return { state: "none" };
    throw failure(".git", "no exit status (the repository cannot be opened)");
  }
  try {
    let stat: BigIntStats;
    try {
      stat = await gitHandle.stat({ bigint: true });
    } catch {
      throw failure(".git", "no exit status (the repository cannot be inspected)");
    }
    if (!stat.isDirectory() || stat.dev !== entry.dev || stat.ino !== entry.ino) {
      throw failure(".git", "no exit status (the repository was replaced)");
    }
    let realGitDir: string;
    try {
      realGitDir = realpathSync(descriptorPath(gitHandle.fd));
    } catch {
      throw failure(".git", "no exit status (the repository cannot be resolved)");
    }
    if (!isInside(handle.realPath, realGitDir)) {
      throw failure(".git", "no exit status (the repository is outside the project)");
    }

    let head: HeadState;
    try {
      head = await readHead(gitHandle.fd);
    } catch {
      throw failure("HEAD", "no exit status (HEAD cannot be read)");
    }

    const privateDir = await mkdtemp(join(tmpdir(), "desk-git-status-"));
    try {
      // The private repository starts with its fixed skeleton so the config
      // command runs against a valid repository; the copied core values and
      // the index are written after the configuration has been read.
      await writeFile(join(privateDir, "config"), GIT_CONFIG_CONTENT, { mode: 0o644 });
      await writeFile(
        join(privateDir, "HEAD"),
        head.id === null ? "ref: refs/heads/desk-status\n" : `${head.id}\n`,
        { mode: 0o644 },
      );

      const workTree = handle.realPath;
      const config = parseConfig(
        await readConfig(handle.fd, gitHandle.fd, privateDir, workTree, realGitDir, deadline),
      );
      const usedIndex = await writePrivateRepository(privateDir, gitHandle.fd, head, config.core);
      const environment = privateEnvironment(privateDir, workTree, realGitDir);
      const run = (args: string[]): Promise<GitResult> =>
        spawnGit(privateDir, workTree, handle.fd, args, environment, deadline - Date.now());

      const branch =
        head.ref === null ? null : head.ref.subarray(BRANCH_PREFIX.length).toString("utf8");
      const upstreamInfo = findUpstream(head, config);

      let commit: GitCommit | null = null;
      let ahead: number | null = null;
      let behind: number | null = null;

      const statusResult = await run([
        "status",
        "--porcelain=v2",
        "--branch",
        "--no-renames",
        "-z",
        "--ignore-submodules=all",
        "--untracked-files=all",
      ]);
      if (!commandSucceeded(statusResult)) {
        throw failure("status", exitDetail(statusResult));
      }
      const status = parseStatus(statusResult.stdout);
      // The private repository carries the HEAD Desk read: a branch without a
      // commit stays without one, and a commit must be the one Git describes.
      if (status.oid !== head.id) throw malformedStatus();
      const changes = status.changes;

      if (status.oid !== null) {
        const logResult = await run([
          "log",
          "-1",
          "--no-show-signature",
          "--format=%H%x00%h%x00%ct%x00%s",
          status.oid,
        ]);
        if (!commandSucceeded(logResult)) {
          throw failure("log", exitDetail(logResult));
        }
        const parsedCommit = parseLogOutput(logResult.stdout, status.oid);
        if (parsedCommit === null) {
          throw failure("log", "exit 0 (malformed output)");
        }
        commit = parsedCommit;

        if (upstreamInfo !== null && upstreamInfo.ref !== null) {
          let upstreamOid: string | null = null;
          try {
            upstreamOid = await readRef(gitHandle.fd, upstreamInfo.ref);
          } catch {
            upstreamOid = null;
          }
          if (upstreamOid !== null && OBJECT_ID.test(upstreamOid)) {
            const countResult = await run([
              "rev-list",
              "--left-right",
              "--count",
              `${status.oid}...${upstreamOid}`,
            ]);
            if (commandSucceeded(countResult)) {
              const counts = parseCounts(countResult.stdout);
              if (counts !== null) [ahead, behind] = counts;
            }
          }
        }
      }

      // Every remote, the one the branch tracks first, then the others by name.
      const others = [...config.remotes.keys()]
        .filter((name) => upstreamInfo === null || name !== upstreamInfo.remoteKey)
        .sort()
        .map((name) =>
          makeRemote(Buffer.from(name, "latin1").toString("utf8"), config.remotes.get(name)),
        );
      const remotes =
        upstreamInfo === null
          ? others
          : [
              makeRemote(upstreamInfo.remoteName, config.remotes.get(upstreamInfo.remoteKey)),
              ...others,
            ];

      // A snapshot publishes its index before it advances the branch. If
      // either changed while this attempt ran, the next attempt starts with a
      // fresh HEAD, configuration and index.
      let headAfter: HeadState;
      try {
        headAfter = await readHead(gitHandle.fd);
      } catch {
        return null;
      }
      if (!sameHead(head, headAfter)) return null;
      let indexAfter: BigIntStats | null = null;
      try {
        indexAfter = await lstatChain(gitHandle.fd, [INDEX]);
      } catch (error) {
        if (!isPathChanged(error, "ENOENT")) return null;
      }
      if (usedIndex === null) {
        if (indexAfter !== null) return null;
      } else if (indexAfter === null || !sameIndex(usedIndex, indexAfter)) {
        return null;
      }

      return {
        state: "ready",
        branch,
        upstream: upstreamInfo?.upstream ?? null,
        ahead,
        behind,
        remotes,
        changes,
        commit,
      };
    } finally {
      try {
        await rm(privateDir, { recursive: true, force: true });
      } catch {
        log?.warn(REMOVAL_WARNING);
      }
    }
  } finally {
    await gitHandle.close();
  }
}

function normalizeOptions(arg: GitSummaryArgument | undefined): {
  log: GitSummaryLog | undefined;
  timeoutMs: number;
} {
  if (arg !== undefined && typeof (arg as GitSummaryLog).warn === "function") {
    return { log: arg as GitSummaryLog, timeoutMs: READ_TIMEOUT_MS };
  }
  const options = (arg ?? {}) as GitSummaryOptions;
  const timeout = options.timeoutMs;
  const timeoutMs =
    typeof timeout === "number" && Number.isFinite(timeout) && timeout >= 0
      ? timeout
      : READ_TIMEOUT_MS;
  return { log: options.log, timeoutMs };
}

export async function readProjectGit(
  handle: ProjectHandle,
  arg?: GitSummaryArgument,
): Promise<ProjectGit> {
  const { log, timeoutMs } = normalizeOptions(arg);
  const deadline = Date.now() + timeoutMs;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await summarize(handle, log, deadline);
      if (result !== null) return result;
    }
    throw failure("repository", "changed during the read");
  } catch (error) {
    if (error instanceof GitReadFailure) {
      log?.warn(`git summary: ${error.step} failed (${error.detail})`);
    } else {
      log?.warn("git summary: read failed (no exit status)");
    }
    return { state: "unavailable" };
  }
}
