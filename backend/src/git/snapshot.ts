import { execFile } from "node:child_process";
import { lstatSync, realpathSync, type Stats } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { promisify } from "node:util";
import { GIT_CONFIG_CONTENT, gitEnvironment } from "./env.js";

const execFileAsync = promisify(execFile);

// Where snapshot log lines go. `info` carries one line per commit; `warn`
// carries the failures. The application logger is passed in from the wiring;
// the default keeps the standalone behavior for existing callers and tests.
export interface SnapshotLog {
  info(message: string): void;
  warn(message: string): void;
}

const consoleLog: SnapshotLog = {
  info: (message) => console.warn(message),
  warn: (message) => console.warn(message),
};

// Log lines never carry absolute user paths or file names: the project's
// directory name (its id) identifies the project.
function label(projectDir: string): string {
  return basename(projectDir);
}

// Every command runs with hooks disabled and without project-controlled
// Git behaviour (signing, background maintenance, filesystem monitors).
const HARDENING_FLAGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "gc.auto=0",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
];

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runGit(cwd: string, args: string[]): Promise<GitResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      "git",
      [
        ...HARDENING_FLAGS,
        // The workspace belongs to the user account, the backend to the desk
        // account, and Git refuses a repository owned by someone else. This
        // process is the sandbox, so the project directory it runs in is
        // explicitly trusted for this command alone.
        "-c",
        `safe.directory=${cwd}`,
        ...args,
      ],
      {
        cwd,
        env: gitEnvironment(),
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: "utf8",
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    return {
      code: typeof failure.code === "number" ? failure.code : 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? failure.message ?? "",
    };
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

// Creates the repository when it is missing and always leaves the fixed
// configuration behind. A `.git` file or symlink is left untouched: Desk only
// manages a real directory it created itself.
export async function ensureRepo(projectDir: string): Promise<void> {
  const dir = realpathSync(projectDir);
  const gitDir = join(dir, ".git");
  const existing = lstatOrNull(gitDir);
  if (existing === null) {
    const init = await runGit(dir, ["init", "-q"]);
    if (init.code !== 0) {
      // No stderr: this message travels into a log line through the
      // snapshot's catch, and the stderr carries absolute paths.
      throw new Error(`git init failed (exit ${init.code})`);
    }
  } else if (!existing.isDirectory()) {
    return;
  }
  await writeRepoConfig(gitDir);
}

// The configuration file is replaced, never followed: a symlink there could
// make Desk overwrite a file outside the repository.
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

async function runSnapshot(projectDir: string, reason: string, log: SnapshotLog): Promise<boolean> {
  const name = label(projectDir);
  try {
    const gitDir = join(projectDir, ".git");
    const existing = lstatOrNull(gitDir);
    if (existing === null) {
      await ensureRepo(projectDir);
    } else if (!existing.isDirectory()) {
      log.warn(`snapshot: the repository of ${name} is not a directory; skipping this project`);
      return false;
    }

    // The repository directory itself must be inside the project: a symlink or
    // a gitdir pointer could otherwise make Git write outside it.
    const realGitDir = realpathSync(gitDir);
    if (!isInside(projectDir, realGitDir)) {
      log.warn(`snapshot: the repository of ${name} points outside the project; skipping`);
      return false;
    }

    // Rewrite the configuration before the first command so a planted
    // `.git/config` cannot affect this snapshot.
    await writeRepoConfig(gitDir);

    const add = await runGit(projectDir, ["add", "-A"]);
    if (add.code !== 0) {
      // The stderr carries absolute paths; the step and the exit status are
      // the evidence a log line keeps.
      log.warn(`snapshot: git add failed for ${name} (exit ${add.code})`);
      return false;
    }
    const status = await runGit(projectDir, ["status", "--porcelain"]);
    if (status.code !== 0) {
      log.warn(`snapshot: git status failed for ${name} (exit ${status.code})`);
      return false;
    }
    if (status.stdout.trim() === "") return false;

    const commit = await runGit(projectDir, ["commit", "-q", "-m", `Desk snapshot: ${reason}`]);
    if (commit.code !== 0) {
      log.warn(`snapshot: git commit failed for ${name} (exit ${commit.code})`);
      return false;
    }
    log.info(`snapshot: committed ${name} (${reason})`);
    return true;
  } catch (error) {
    log.warn(`snapshot: failed for ${name} (${causeOf(error)})`);
    return false;
  }
}

// Takes one snapshot of every project that may have changes. `snapshot` itself
// rewrites the configuration before it reads the working tree and skips a clean
// project, so a catch-up needs no separate Git query.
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
