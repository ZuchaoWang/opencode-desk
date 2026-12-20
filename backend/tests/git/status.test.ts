import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  truncate,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type AppConfig, appConfigSchema, projectGitSchema } from "@desk/contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type UserContext, userContext } from "../../src/common/config.js";
import { confineProgram } from "../../src/common/confinement.js";
import { gitEnvironment } from "../../src/git/env.js";
import type { GitSummaryLog, GitSummaryOptions } from "../../src/git/status.js";
import { readProjectGit } from "../../src/git/status.js";
import { closeProject, openProject } from "../../src/projects/service.js";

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

let homeRoot: string;
let externalRoot: string;
let markers: string;
let context: UserContext;
let counter = 0;

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-git-status-test-"));
  externalRoot = await mkdtemp(join(tmpdir(), "desk-git-status-external-"));
  markers = join(externalRoot, "markers");
  await mkdir(markers);
  const user = {
    username: "alice",
    id: "01",
    passwordHash: "x".repeat(20),
    uid: 1001,
    gid: 2001,
    opencodeUrl: "http://127.0.0.1:4096",
  };
  const config: AppConfig = appConfigSchema.parse({ homeRoot, users: [user] });
  context = userContext(config, user);
  await mkdir(context.workspace, { recursive: true });
});

afterAll(async () => {
  await rm(homeRoot, { recursive: true, force: true });
  await rm(externalRoot, { recursive: true, force: true });
});

function git(cwd: string, args: string[]) {
  return spawnSync("git", args, { cwd, env: gitEnvironment(), encoding: "utf8" });
}

function gitOk(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  }
  return result.stdout;
}

function commit(dir: string, message: string): void {
  gitOk(dir, ["add", "-A"]);
  gitOk(dir, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "-q",
    "-m",
    message,
  ]);
}

async function projectDir(): Promise<{ name: string; dir: string }> {
  counter += 1;
  const name = `project-${counter}`;
  const dir = join(context.workspace, name);
  await mkdir(dir);
  return { name, dir };
}

async function initRepo(dir: string, branch: string): Promise<void> {
  gitOk(dir, ["init", "-q", "-b", branch]);
}

async function inspect(name: string, second?: GitSummaryLog | GitSummaryOptions) {
  const handle = openProject(context, name);
  if (handle === null) throw new Error("project was not opened");
  try {
    return projectGitSchema.parse(await readProjectGit(handle, second));
  } finally {
    closeProject(handle);
  }
}

function commitOid(dir: string): string {
  return gitOk(dir, ["rev-parse", "HEAD"]).trim();
}

function treeBytes(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string, prefix: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = join(current, entry.name);
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        out.set(relative, `link:${readlinkSync(full)}`);
      } else if (entry.isDirectory()) {
        out.set(`${relative}/`, "dir");
        walk(full, relative);
      } else {
        out.set(relative, readFileSync(full).toString("base64"));
      }
    }
  };
  walk(root, "");
  return out;
}

function markerPath(name: string): string {
  return join(markers, `marker-${name}`);
}

async function trackingFixture(): Promise<{ name: string; dir: string; bare: string }> {
  const { name, dir } = await projectDir();
  const bare = join(await mkdtemp(join(externalRoot, "remote-")), "origin.git");
  gitOk(externalRoot, ["init", "--bare", "-q", bare]);
  await initRepo(dir, "main");
  await writeFile(join(dir, "a.txt"), "one\n");
  commit(dir, "initial");
  gitOk(dir, ["remote", "add", "origin", bare]);
  gitOk(dir, ["push", "-q", "-u", "origin", "main"]);
  return { name, dir, bare };
}

async function remoteCommit(bare: string, message: string): Promise<string> {
  const cloneParent = await mkdtemp(join(externalRoot, "clone-"));
  const clone = join(cloneParent, "clone");
  gitOk(cloneParent, ["clone", "-q", "-b", "main", bare, clone]);
  await writeFile(join(clone, `${message}.txt`), `${message}\n`);
  commit(clone, message);
  gitOk(clone, ["push", "-q", "origin", "main"]);
  return commitOid(clone);
}

interface RecordedCall {
  rules: string[];
  program: string;
  args: string[];
  env: Record<string, string>;
  fd3: string;
  fd4: string;
}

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

async function recordGitCalls(run: () => Promise<void>): Promise<RecordedCall[]> {
  const dir = await mkdtemp(join(externalRoot, "confine-record-"));
  const log = join(dir, "calls.log");
  const recorder = join(dir, "desk-confine-record");
  const envPrint = RECORDED_ENV.map((key) => `  printf '\\t%s' "$${key}"`).join("\n");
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
      "  printf '\\nFD3'",
      "  stat -L -c '%d:%i:%F' /proc/self/fd/3 2>/dev/null || printf 'missing'",
      "  printf '\\nFD4'",
      "  stat -L -c '%d:%i:%F' /proc/self/fd/4 2>/dev/null || printf 'missing'",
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
    const lines = (await readFile(log, "utf8")).split("\n").filter((line) => line !== "");
    const calls: RecordedCall[] = [];
    for (let index = 0; index + 3 < lines.length; index += 4) {
      const rawArgs = (lines[index] ?? "")
        .replace(/^ARGV\t?/, "")
        .split("\t")
        .filter((arg) => arg !== "");
      const values = (lines[index + 1] ?? "").replace(/^ENV\t?/, "").split("\t");
      const env: Record<string, string> = {};
      RECORDED_ENV.forEach((key, position) => {
        env[key] = values[position] ?? "";
      });
      env.PWD = values[RECORDED_ENV.length] ?? "";
      const separator = rawArgs.indexOf("--");
      expect(separator).toBeGreaterThan(0);
      calls.push({
        rules: rawArgs.slice(0, separator),
        program: rawArgs[separator + 1] ?? "",
        args: rawArgs.slice(separator + 2),
        env,
        fd3: (lines[index + 2] ?? "").slice(3),
        fd4: (lines[index + 3] ?? "").slice(3),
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
    if (args[index]?.startsWith("-") === true) continue;
    return args[index] ?? "";
  }
  return "";
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function shellProgram(lines: string[]): string {
  return ["#!/bin/sh", ...lines, ""].join("\n");
}

function realConfineExec(): string {
  return `exec ${shellQuote(REAL_CONFINE)} "$@"`;
}

function whenCommand(command: string, body: string[]): string[] {
  return [
    'for arg in "$@"; do',
    `  if [ "$arg" = ${shellQuote(command)} ]; then`,
    ...body.map((line) => `    ${line}`),
    "  fi",
    "done",
  ];
}

function fixtureGitCommand(dir: string, args: string): string {
  return [
    "env",
    "-u",
    "GIT_DIR",
    "-u",
    "GIT_COMMON_DIR",
    "-u",
    "GIT_INDEX_FILE",
    "-u",
    "GIT_OBJECT_DIRECTORY",
    "-u",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "git",
    "-C",
    shellQuote(dir),
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    args,
  ].join(" ");
}

async function withConfineProgram<T>(program: string, run: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(externalRoot, "confine-wrap-"));
  const wrapper = join(dir, "desk-confine-wrap");
  await writeFile(wrapper, program, { mode: 0o755 });
  confineState.recorder = wrapper;
  try {
    return await run();
  } finally {
    confineState.recorder = "";
    await rm(dir, { recursive: true, force: true });
  }
}

async function divergedFixture(): Promise<{
  name: string;
  dir: string;
  base: string;
  remote: string;
  local: string;
}> {
  const { name, dir } = await projectDir();
  await initRepo(dir, "main");
  await writeFile(join(dir, "base.txt"), "base\n");
  commit(dir, "base");
  const base = commitOid(dir);
  gitOk(dir, ["checkout", "-q", "-b", "other"]);
  await writeFile(join(dir, "remote.txt"), "remote\n");
  commit(dir, "remote");
  const remote = commitOid(dir);
  gitOk(dir, ["checkout", "-q", "main"]);
  await writeFile(join(dir, "local.txt"), "local\n");
  commit(dir, "local");
  const local = commitOid(dir);
  gitOk(dir, ["remote", "add", "origin", "https://example.com/repo.git"]);
  gitOk(dir, ["config", "--unset-all", "remote.origin.fetch"]);
  return { name, dir, base, remote, local };
}

async function committedRepo(): Promise<{ name: string; dir: string; oid: string }> {
  const { name, dir } = await projectDir();
  await initRepo(dir, "main");
  await writeFile(join(dir, "a.txt"), "one\n");
  commit(dir, "first");
  return { name, dir, oid: commitOid(dir) };
}

function setFetchSpecs(dir: string, specs: string[]): void {
  git(dir, ["config", "--unset-all", "remote.origin.fetch"]);
  for (const spec of specs) gitOk(dir, ["config", "--add", "remote.origin.fetch", spec]);
}

function trackMain(dir: string): void {
  gitOk(dir, ["config", "branch.main.remote", "origin"]);
  gitOk(dir, ["config", "branch.main.merge", "refs/heads/main"]);
}

describe("repository presence", () => {
  it("answers none when the project has no .git", async () => {
    const { name, dir } = await projectDir();
    expect(await inspect(name)).toEqual({ state: "none" });
    expect(existsSync(join(dir, ".git"))).toBe(false);
  });

  it("answers none for a .git file", async () => {
    const { name, dir } = await projectDir();
    await writeFile(join(dir, ".git"), "gitdir: /somewhere/else\n");
    expect(await inspect(name)).toEqual({ state: "none" });
    expect(lstatSync(join(dir, ".git")).isFile()).toBe(true);
  });

  it("answers none for a .git symbolic link", async () => {
    const { name, dir } = await projectDir();
    const target = join(externalRoot, `git-link-target-${counter}`);
    await mkdir(target);
    await symlink(target, join(dir, ".git"));
    expect(await inspect(name)).toEqual({ state: "none" });
    expect(lstatSync(join(dir, ".git")).isSymbolicLink()).toBe(true);
  });
});

describe("HEAD and the empty repository", () => {
  it("reports an unborn branch and counts new files", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "trunk");
    expect(await inspect(name)).toEqual({
      state: "ready",
      branch: "trunk",
      upstream: null,
      ahead: null,
      behind: null,
      remotes: [],
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
      commit: null,
    });
    // Before the first commit every path is new.
    await writeFile(join(dir, "staged.txt"), "staged\n");
    gitOk(dir, ["add", "staged.txt"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "trunk",
      changes: { modified: 0, added: 1, deleted: 0, conflicts: 0 },
      commit: null,
    });
  });

  it("counts a staged and an untracked file before the first commit", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "staged.txt"), "staged\n");
    gitOk(dir, ["add", "staged.txt"]);
    await writeFile(join(dir, "untracked.txt"), "untracked\n");
    expect(existsSync(join(dir, ".git", "index"))).toBe(true);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "main",
      changes: { modified: 0, added: 2, deleted: 0, conflicts: 0 },
      commit: null,
    });
  });

  it("counts new files before the first commit without an index", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "first.txt"), "first\n");
    await writeFile(join(dir, "second.txt"), "second\n");
    expect(existsSync(join(dir, ".git", "index"))).toBe(false);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "main",
      changes: { modified: 0, added: 2, deleted: 0, conflicts: 0 },
      commit: null,
    });
  });

  it("treats an empty branch ref as no commit, like Git", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await mkdir(join(dir, ".git", "refs", "heads"), { recursive: true });
    await writeFile(join(dir, ".git", "refs", "heads", "main"), "");
    expect(gitOk(dir, ["status", "--porcelain=v2", "--branch"])).toContain("branch.oid (initial)");
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "main",
      remotes: [],
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
      commit: null,
    });
  });

  it("answers unavailable when HEAD is missing", async () => {
    const { name, dir } = await projectDir();
    await mkdir(join(dir, ".git"));
    const warns: string[] = [];
    const log: GitSummaryLog = { warn: (message) => warns.push(message) };
    expect(await inspect(name, log)).toEqual({ state: "unavailable" });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("HEAD");
    expect(warns[0]).not.toContain(dir);
  });

  it("answers unavailable when HEAD is malformed", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, ".git", "HEAD"), "not a reference\n");
    expect(await inspect(name)).toEqual({ state: "unavailable" });
  });

  it("reports a detached HEAD with its commit", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    const oid = commitOid(dir);
    gitOk(dir, ["checkout", "-q", "--detach", "HEAD"]);
    const result = await inspect(name);
    expect(result).toMatchObject({
      state: "ready",
      branch: null,
      upstream: null,
      ahead: null,
      behind: null,
      remotes: [],
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
      commit: { hash: oid, subject: "first" },
    });
  });

  it("reports commits and no remote", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "Initial subject");
    const oid = commitOid(dir);
    const seconds = Number(gitOk(dir, ["log", "-1", "--format=%ct"]).trim());
    const result = await inspect(name);
    expect(result).toEqual({
      state: "ready",
      branch: "main",
      upstream: null,
      ahead: null,
      behind: null,
      remotes: [],
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
      commit: {
        hash: oid,
        shortHash: gitOk(dir, ["log", "-1", "--format=%h"]).trim(),
        committedAt: seconds * 1000,
        subject: "Initial subject",
      },
    });
  });

  it("answers unavailable when the index is missing on a committed branch", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    await unlink(join(dir, ".git", "index"));
    expect(await inspect(name)).toEqual({ state: "unavailable" });
  });

  it("answers unavailable for a split index on a committed branch", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["update-index", "--split-index"]);
    expect(await inspect(name)).toEqual({ state: "unavailable" });
  });

  it("treats a missing .git/config as no remotes and no upstream", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    await unlink(join(dir, ".git", "config"));
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "main",
      upstream: null,
      remotes: [],
      commit: { subject: "first" },
    });
  });

  it("answers unavailable when .git/config is a symbolic link", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    const target = join(externalRoot, `config-target-${counter}`);
    await writeFile(target, '[remote "origin"]\n\turl = https://example.com/x.git\n');
    await unlink(join(dir, ".git", "config"));
    await symlink(target, join(dir, ".git", "config"));
    expect(await inspect(name)).toEqual({ state: "unavailable" });
  });

  it("answers unavailable when .git/shallow is a symbolic link", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    const target = join(externalRoot, `shallow-target-${counter}`);
    await writeFile(target, `${"0".repeat(40)}\n`);
    await symlink(target, join(dir, ".git", "shallow"));
    expect(await inspect(name)).toEqual({ state: "unavailable" });
  });

  it("answers unavailable when .git/shallow is too large", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    const shallow = join(dir, ".git", "shallow");
    await writeFile(shallow, `${"0".repeat(40)}\n`);
    await truncate(shallow, 16 * 1024 * 1024 + 1);
    expect(await inspect(name)).toEqual({ state: "unavailable" });
  });

  it("answers unavailable when .git/config is too large", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    await writeFile(join(dir, ".git", "config"), "#".repeat(1024 * 1024 + 1));
    expect(await inspect(name)).toEqual({ state: "unavailable" });
  });
});

describe("remotes and URLs", () => {
  it("reports a remote without upstream and strips credentials from https", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, [
      "remote",
      "add",
      "origin",
      "https://user:token@github.com/nemo/research.git?x=1#frag",
    ]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: null,
      ahead: null,
      behind: null,
      remotes: [
        {
          name: "origin",
          label: "github.com/nemo/research",
          href: "https://github.com/nemo/research",
        },
      ],
    });
  });

  it("formats every remote URL shape without leaking credentials", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["remote", "add", "origin", "https://github.com/nemo/research.git"]);
    const longPath = `https://example.com/${"a".repeat(250)}`;
    const cases: { url: string; label: string | null; href: string | null }[] = [
      {
        url: "https://user:token@github.com:443/nemo/research.git?x=1#frag",
        label: "github.com/nemo/research",
        href: "https://github.com/nemo/research",
      },
      {
        url: "http://host:8080/repo/",
        label: "host:8080/repo",
        href: "http://host:8080/repo",
      },
      {
        url: "https://github.com/",
        label: "github.com",
        href: "https://github.com",
      },
      {
        url: "ssh://git@github.com:2222/nemo/research",
        label: "github.com:2222/nemo/research",
        href: null,
      },
      {
        url: "ssh://git@github.com/nemo/research.git",
        label: "github.com/nemo/research.git",
        href: null,
      },
      {
        url: "git@github.com:nemo/research.git",
        label: "github.com:nemo/research.git",
        href: null,
      },
      {
        url: "github.com:nemo/research.git",
        label: "github.com:nemo/research.git",
        href: null,
      },
      {
        url: "git://github.com/nemo/research.git",
        label: "github.com/nemo/research.git",
        href: null,
      },
      {
        url: "file:///srv/repos/research.git",
        label: "/srv/repos/research.git",
        href: null,
      },
      {
        url: "/srv/repos/research.git",
        label: "/srv/repos/research.git",
        href: null,
      },
      {
        url: "ftp://example.com/repo.git",
        label: null,
        href: null,
      },
      {
        url: "svn+ssh://example.com/repo",
        label: null,
        href: null,
      },
      {
        url: "https://",
        label: null,
        href: null,
      },
      {
        url: "https://example.com/a\nb",
        label: null,
        href: null,
      },
      {
        url: longPath,
        label: `example.com/${"a".repeat(250)}`.slice(0, 200),
        href: longPath,
      },
    ];
    for (const testCase of cases) {
      gitOk(dir, ["config", "remote.origin.url", testCase.url]);
      expect(await inspect(name)).toMatchObject({
        state: "ready",
        remotes: [{ name: "origin", label: testCase.label, href: testCase.href }],
      });
    }
  });

  it("lists two remotes by name without an upstream, rebuilding labels and links", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["remote", "add", "origin", "https://user:secret@example.com/a.git?x=1"]);
    gitOk(dir, ["remote", "add", "mirror", "https://example.com/b.git"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: null,
      ahead: null,
      behind: null,
      remotes: [
        { name: "mirror", label: "example.com/b", href: "https://example.com/b" },
        { name: "origin", label: "example.com/a", href: "https://example.com/a" },
      ],
    });
  });

  it("shows the first configured URL when a remote has two", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["remote", "add", "origin", "https://first.example/one.git"]);
    gitOk(dir, ["remote", "set-url", "--add", "origin", "https://second.example/two.git"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      remotes: [
        {
          name: "origin",
          label: "first.example/one",
          href: "https://first.example/one",
        },
      ],
    });
  });

  it("gives a remote whose first URL is empty no address and omits it", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["remote", "add", "origin", "https://second.example/two.git"]);
    gitOk(dir, ["config", "--unset-all", "remote.origin.url"]);
    gitOk(dir, ["config", "--add", "remote.origin.url", ""]);
    gitOk(dir, ["config", "--add", "remote.origin.url", "https://second.example/two.git"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: null,
      remotes: [],
    });
  });

  it("lists the tracked remote first and the others by name", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["remote", "add", "origin", "https://user:secret@example.com/a.git"]);
    gitOk(dir, ["remote", "add", "mirror", "https://example.com/b.git"]);
    gitOk(dir, ["config", "branch.main.remote", "origin"]);
    gitOk(dir, ["config", "branch.main.merge", "refs/heads/main"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "origin/main",
      ahead: null,
      behind: null,
      remotes: [
        {
          name: "origin",
          label: "example.com/a",
          href: "https://example.com/a",
        },
        { name: "mirror", label: "example.com/b", href: "https://example.com/b" },
      ],
    });
  });

  it("does not use an invalid upstream ref name in a path", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["remote", "add", "origin", "https://example.com/a.git"]);
    gitOk(dir, ["config", "branch.main.remote", "../../outside"]);
    gitOk(dir, ["config", "branch.main.merge", "refs/heads/main"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "../../outside/main",
      ahead: null,
      behind: null,
    });
  });
});

describe("upstream ahead and behind", () => {
  it("reports up to date against the remote-tracking branch", async () => {
    const { name, bare } = await trackingFixture();
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "main",
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
      remotes: [{ name: "origin", label: bare, href: null }],
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
      commit: { subject: "initial" },
    });
  });

  it("honours a shallow clone's boundary when counting", async () => {
    const sourceParent = await mkdtemp(join(externalRoot, "shallow-source-"));
    const source = join(sourceParent, "source");
    await mkdir(source);
    await initRepo(source, "main");
    await writeFile(join(source, "a.txt"), "one\n");
    commit(source, "first");
    await writeFile(join(source, "b.txt"), "two\n");
    commit(source, "second");

    const { name, dir } = await projectDir();
    gitOk(externalRoot, ["clone", "-q", "--depth", "1", `file://${source}`, dir]);
    expect(existsSync(join(dir, ".git", "shallow"))).toBe(true);
    await writeFile(join(dir, "local.txt"), "local\n");
    commit(dir, "local");
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "main",
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
    });
  });

  it("reports ahead", async () => {
    const { name, dir } = await trackingFixture();
    await writeFile(join(dir, "ahead.txt"), "ahead\n");
    commit(dir, "ahead");
    expect(await inspect(name)).toMatchObject({ ahead: 1, behind: 0, upstream: "origin/main" });
  });

  it("reports behind", async () => {
    const { name, dir, bare } = await trackingFixture();
    await remoteCommit(bare, "remote-behind");
    gitOk(dir, ["fetch", "-q", "origin"]);
    expect(await inspect(name)).toMatchObject({ ahead: 0, behind: 1, upstream: "origin/main" });
  });

  it("reports diverged", async () => {
    const { name, dir, bare } = await trackingFixture();
    await writeFile(join(dir, "local.txt"), "local\n");
    commit(dir, "local");
    await remoteCommit(bare, "remote-diverged");
    gitOk(dir, ["fetch", "-q", "origin"]);
    expect(await inspect(name)).toMatchObject({ ahead: 1, behind: 1, upstream: "origin/main" });
  });

  it("reports null counts when the upstream ref is missing", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "first");
    gitOk(dir, ["remote", "add", "origin", "https://example.com/a.git"]);
    gitOk(dir, ["config", "branch.main.remote", "origin"]);
    gitOk(dir, ["config", "branch.main.merge", "refs/heads/missing"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "origin/missing",
      ahead: null,
      behind: null,
    });
  });

  it("follows a custom fetch mapping instead of a stale conventional ref", async () => {
    const { name, dir, bare } = await trackingFixture();
    const initial = commitOid(dir);
    const remoteOid = await remoteCommit(bare, "remote-custom");
    gitOk(dir, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/mirror/*"]);
    gitOk(dir, ["fetch", "-q", "origin"]);
    expect(gitOk(dir, ["rev-parse", "refs/remotes/origin/main"]).trim()).toBe(initial);
    expect(gitOk(dir, ["rev-parse", "refs/remotes/mirror/main"]).trim()).toBe(remoteOid);
    await writeFile(join(dir, "local-custom.txt"), "local\n");
    commit(dir, "local-custom");
    expect(gitOk(dir, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).trim()).toBe(
      "1\t1",
    );
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "origin/main",
      ahead: 1,
      behind: 1,
    });
  });

  it("leaves counts null when the remote has no fetch refspec", async () => {
    const { name, dir, remote } = await divergedFixture();
    gitOk(dir, ["update-ref", "refs/remotes/origin/main", remote]);
    trackMain(dir);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "origin/main",
      ahead: null,
      behind: null,
      remotes: [
        {
          name: "origin",
          label: "example.com/repo",
          href: "https://example.com/repo",
        },
      ],
    });
  });

  it("uses the first matching fetch refspec", async () => {
    const { name, dir, base, remote } = await divergedFixture();
    gitOk(dir, ["update-ref", "refs/remotes/first/main", base]);
    gitOk(dir, ["update-ref", "refs/remotes/second/main", remote]);
    trackMain(dir);
    setFetchSpecs(dir, [
      "+refs/heads/*:refs/remotes/first/*",
      "+refs/heads/*:refs/remotes/second/*",
    ]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
    });
    setFetchSpecs(dir, [
      "+refs/heads/*:refs/remotes/second/*",
      "+refs/heads/*:refs/remotes/first/*",
    ]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "origin/main",
      ahead: 1,
      behind: 1,
    });
  });

  it("reads an unqualified fetch destination under refs/heads", async () => {
    const { name, dir, local } = await divergedFixture();
    gitOk(dir, ["update-ref", "refs/heads/mirror/main", local]);
    trackMain(dir);
    setFetchSpecs(dir, ["+refs/heads/*:mirror/*"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
    });
  });

  it("matches Git's ahead and behind counts for valid fetch refspecs", async () => {
    const { name, dir, base, remote, local } = await divergedFixture();
    gitOk(dir, ["update-ref", "refs/remotes/origin/main", base]);
    gitOk(dir, ["update-ref", "refs/remotes/mapped/main", remote]);
    gitOk(dir, ["update-ref", "refs/heads/mirror/main", local]);
    gitOk(dir, ["update-ref", "refs/remotes/origin/fixed", base]);
    gitOk(dir, ["update-ref", "refs/remotes/prefix/main", local]);
    trackMain(dir);
    const cases = [
      ["+refs/heads/*:refs/remotes/origin/*"],
      ["+refs/heads/*:refs/remotes/mapped/*"],
      ["+refs/heads/*:mirror/*"],
      ["refs/heads/main:refs/remotes/origin/fixed"],
      ["+refs/heads/main*:refs/remotes/prefix/main*"],
      ["^refs/heads/other", "+refs/heads/*:refs/remotes/origin/*"],
      ["refs/heads/main", "+refs/heads/*:refs/remotes/origin/*"],
    ];
    for (const specs of cases) {
      setFetchSpecs(dir, specs);
      const counts = gitOk(dir, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"])
        .trim()
        .split(/\s+/)
        .map(Number);
      expect(counts, `Git counts for ${specs.join(", ")}`).toHaveLength(2);
      const [ahead, behind] = counts as [number, number];
      expect(await inspect(name), `Desk counts for ${specs.join(", ")}`).toMatchObject({
        state: "ready",
        upstream: "origin/main",
        ahead,
        behind,
      });
    }
  });
});

describe("work tree changes", () => {
  it("counts modified, untracked, staged, and deleted paths", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    await writeFile(join(dir, "del-unstaged.txt"), "gone\n");
    await writeFile(join(dir, "del-staged.txt"), "gone too\n");
    await mkdir(join(dir, "sub"), { recursive: true });
    await writeFile(join(dir, "sub", "b.txt"), "keep\n");
    commit(dir, "base");

    await writeFile(join(dir, "a.txt"), "two\n");
    await writeFile(join(dir, "untracked.txt"), "new\n");
    await writeFile(join(dir, "staged.txt"), "new staged\n");
    gitOk(dir, ["add", "--", "staged.txt"]);
    await unlink(join(dir, "del-unstaged.txt"));
    await unlink(join(dir, "del-staged.txt"));
    gitOk(dir, ["add", "-A", "--", "del-staged.txt"]);

    expect(await inspect(name)).toMatchObject({
      state: "ready",
      changes: { modified: 1, added: 2, deleted: 2, conflicts: 0 },
    });
  });

  it("counts a path changed in both the index and the work tree once", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "both.txt"), "base\n");
    commit(dir, "base");
    await writeFile(join(dir, "both.txt"), "staged\n");
    gitOk(dir, ["add", "--", "both.txt"]);
    await writeFile(join(dir, "both.txt"), "worktree\n");
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      changes: { modified: 1, added: 0, deleted: 0, conflicts: 0 },
    });
  });

  it("counts an intent-to-add file as added", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "base");
    await writeFile(join(dir, "new.txt"), "new\n");
    gitOk(dir, ["add", "-N", "--", "new.txt"]);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      changes: { modified: 0, added: 1, deleted: 0, conflicts: 0 },
    });
  });

  it("parses non-UTF-8 paths as bytes", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "base");
    const rawName = Buffer.concat([
      Buffer.from(`${dir}/`),
      Buffer.from("bad-", "latin1"),
      Buffer.from([0xff]),
    ]);
    await writeFile(rawName, "data\n");
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      changes: { modified: 0, added: 1, deleted: 0, conflicts: 0 },
    });
  });

  it("counts an unmerged path once as a conflict", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "c.txt"), "base\n");
    commit(dir, "base");
    gitOk(dir, ["checkout", "-q", "-b", "side"]);
    await writeFile(join(dir, "c.txt"), "side\n");
    commit(dir, "side");
    gitOk(dir, ["checkout", "-q", "main"]);
    await writeFile(join(dir, "c.txt"), "main\n");
    commit(dir, "main");
    const merge = git(dir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "merge",
      "side",
    ]);
    expect(merge.status).not.toBe(0);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      branch: "main",
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 1 },
    });
  });

  it("never counts the project's .git directory as untracked", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "base");
    await writeFile(join(dir, ".git", "extra-untracked"), "inside git\n");
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
    });
  });
});

describe("the private repository's configuration", () => {
  it("copies core.filemode=false so a mode change stays clean", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "script.sh"), "#!/bin/sh\n");
    commit(dir, "base");
    gitOk(dir, ["config", "core.filemode", "false"]);
    await chmod(join(dir, "script.sh"), 0o755);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
    });
  });

  it("copies core.autocrlf=true so a CRLF file stays clean", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    gitOk(dir, ["config", "core.autocrlf", "true"]);
    await writeFile(join(dir, "crlf.txt"), "one\r\ntwo\r\n");
    commit(dir, "base");
    expect(readFileSync(join(dir, "crlf.txt"), "utf8")).toBe("one\r\ntwo\r\n");
    expect(gitOk(dir, ["show", "HEAD:crlf.txt"])).toBe("one\ntwo\n");
    const touched = new Date(Date.now() + 5_000);
    await utimes(join(dir, "crlf.txt"), touched, touched);
    expect(await inspect(name)).toMatchObject({
      state: "ready",
      changes: { modified: 0, added: 0, deleted: 0, conflicts: 0 },
    });
  });
});

describe("hostile repositories", () => {
  it("runs no project-defined command and writes nothing", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "base");

    const hookMarker = markerPath("hook");
    const fsmonitorMarker = markerPath("fsmonitor");
    const includeMarker = markerPath("include");
    const filterMarker = markerPath("filter");
    const pagerMarker = markerPath("pager");
    const includeFile = join(externalRoot, "included-config");
    await writeFile(includeFile, `[core]\n\tfsmonitor = touch "${includeMarker}"\n`);

    await writeFile(
      join(dir, ".git", "config"),
      [
        "[core]",
        "\trepositoryformatversion = 0",
        "\tfilemode = true",
        "\tbare = false",
        "\thooksPath = .git/hooks",
        `\tfsmonitor = touch "${fsmonitorMarker}"`,
        `\tpager = touch "${pagerMarker}"`,
        '[filter "evil"]',
        `\tclean = touch "${filterMarker}"; cat`,
        `\tsmudge = touch "${filterMarker}"; cat`,
        `\tprocess = touch "${filterMarker}"; cat`,
        "[include]",
        `\tpath = ${includeFile}`,
        "",
      ].join("\n"),
    );
    await mkdir(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(
      join(dir, ".git", "hooks", "post-index-change"),
      `#!/bin/sh\ntouch "${hookMarker}"\n`,
      { mode: 0o755 },
    );
    await writeFile(join(dir, ".gitattributes"), "* filter=evil\n");
    await writeFile(join(dir, "a.txt"), "changed\n");

    const before = treeBytes(join(dir, ".git"));
    const markersBefore = readdirSync(markers).length;
    const result = await inspect(name);
    expect(result.state).toBe("ready");
    expect(result).toMatchObject({ state: "ready", commit: { subject: "base" } });
    for (const marker of [hookMarker, fsmonitorMarker, includeMarker, filterMarker, pagerMarker]) {
      expect(existsSync(marker), `marker ${marker} was written`).toBe(false);
    }
    expect(readdirSync(markers)).toHaveLength(markersBefore);
    expect(treeBytes(join(dir, ".git"))).toEqual(before);
  });

  it("ignores a .git/commondir that points outside the project", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "A commit");

    const otherParent = await mkdtemp(join(externalRoot, "other-"));
    const other = join(otherParent, "other");
    await mkdir(other);
    await initRepo(other, "main");
    await writeFile(join(other, "b.txt"), "b\n");
    commit(other, "B secret");

    await writeFile(join(dir, ".git", "commondir"), `${join(other, ".git")}\n`);
    const result = await inspect(name);
    expect(result).toMatchObject({
      state: "ready",
      branch: "main",
      commit: { subject: "A commit" },
    });
  });

  it("does not follow objects/info/alternates outside the project", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "main");
    await writeFile(join(dir, "a.txt"), "one\n");
    commit(dir, "A commit");

    const otherParent = await mkdtemp(join(externalRoot, "alternate-"));
    const other = join(otherParent, "other");
    await mkdir(other);
    await initRepo(other, "main");
    await writeFile(join(other, "b.txt"), "b\n");
    commit(other, "OUTSIDE SECRET");
    const otherHead = commitOid(other);

    await writeFile(join(dir, ".git", "HEAD"), `${otherHead}\n`);
    await mkdir(join(dir, ".git", "objects", "info"), { recursive: true });
    await writeFile(
      join(dir, ".git", "objects", "info", "alternates"),
      `${join(other, ".git", "objects")}\n`,
    );
    const result = await inspect(name);
    expect(JSON.stringify(result)).not.toContain("OUTSIDE SECRET");
    if (result.state === "ready") {
      expect(result.commit).toBeNull();
    } else {
      expect(result.state).toBe("unavailable");
    }
  });
});

describe("failed, moving and timed reads", () => {
  it("answers unavailable when the log command fails", async () => {
    const { name } = await committedRepo();
    const program = shellProgram([...whenCommand("log", ["exit 3"]), realConfineExec()]);
    const warns: string[] = [];
    const result = await withConfineProgram(program, () =>
      inspect(name, { warn: (message) => warns.push(message) }),
    );
    expect(result).toEqual({ state: "unavailable" });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("log");
    expect(warns[0]).toContain("exit 3");
  });

  it("answers unavailable when log output exceeds the cap", async () => {
    const { name } = await committedRepo();
    const program = shellProgram([
      ...whenCommand("log", [
        `exec python3 -c 'import sys; sys.stdout.buffer.write(b"x" * (8 * 1024 * 1024 + 1))'`,
      ]),
      realConfineExec(),
    ]);
    const warns: string[] = [];
    const result = await withConfineProgram(program, () =>
      inspect(name, { warn: (message) => warns.push(message) }),
    );
    expect(result).toEqual({ state: "unavailable" });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("log");
    expect(warns[0]).toContain("output too large");
  });

  it("answers unavailable when log output is malformed", async () => {
    const { name } = await committedRepo();
    const program = shellProgram([
      ...whenCommand("log", [
        `exec python3 -c 'import sys; sys.stdout.buffer.write(b"0"*40 + bytes([0]) + b"0000000" + bytes([0]) + b"1" + bytes([0]) + b"fake")'`,
      ]),
      realConfineExec(),
    ]);
    const warns: string[] = [];
    const result = await withConfineProgram(program, () =>
      inspect(name, { warn: (message) => warns.push(message) }),
    );
    expect(result).toEqual({ state: "unavailable" });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("log");
    expect(warns[0]).toContain("malformed");
  });

  it("retries once when HEAD and the index move during the first attempt", async () => {
    const { name, dir, oid: initialOid } = await committedRepo();
    const stateDir = await mkdtemp(join(externalRoot, "move-state-"));
    const moved = join(stateDir, "moved");
    const program = shellProgram([
      ...whenCommand("config", [
        `if [ ! -f ${shellQuote(moved)} ]; then`,
        `  : > ${shellQuote(moved)}`,
        `  ${fixtureGitCommand(dir, 'commit -q --allow-empty -m "moved during read"')} >/dev/null 2>&1 || exit 9`,
        "fi",
      ]),
      realConfineExec(),
    ]);
    const result = await withConfineProgram(program, () => inspect(name));
    const movedOid = commitOid(dir);
    expect(movedOid).not.toBe(initialOid);
    expect(existsSync(moved)).toBe(true);
    expect(result).toMatchObject({
      state: "ready",
      branch: "main",
      commit: { hash: movedOid, subject: "moved during read" },
    });
  });

  it("answers unavailable when HEAD and the index move on both attempts", async () => {
    const { name, dir, oid: initialOid } = await committedRepo();
    const stateDir = await mkdtemp(join(externalRoot, "move-log-"));
    const calls = join(stateDir, "calls");
    const program = shellProgram([
      ...whenCommand("config", [
        `echo x >> ${shellQuote(calls)}`,
        `${fixtureGitCommand(dir, 'commit -q --allow-empty -m "moved during read"')} >/dev/null 2>&1 || exit 9`,
      ]),
      realConfineExec(),
    ]);
    const warns: string[] = [];
    const result = await withConfineProgram(program, () =>
      inspect(name, { warn: (message) => warns.push(message) }),
    );
    expect(commitOid(dir)).not.toBe(initialOid);
    const attempts = (await readFile(calls, "utf8")).trim().split("\n").length;
    expect(attempts).toBe(2);
    expect(result).toEqual({ state: "unavailable" });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("repository");
    expect(warns[0]).toContain("changed during the read");
    expect(warns[0]).not.toContain(dir);
  });

  it("applies one deadline to the whole read", async () => {
    const { name } = await committedRepo();
    const program = shellProgram([
      `exec python3 -c 'import os,sys,time; time.sleep(1); os.execv(sys.argv[1], [sys.argv[1], *sys.argv[2:]])' ${shellQuote(REAL_CONFINE)} "$@"`,
    ]);
    const warns: string[] = [];
    const started = Date.now();
    const result = await withConfineProgram(program, () =>
      inspect(name, { log: { warn: (message) => warns.push(message) }, timeoutMs: 300 }),
    );
    const elapsed = Date.now() - started;
    expect(result).toEqual({ state: "unavailable" });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/^git summary: \S+ failed \(.*timed out.*\)$/);
    expect(elapsed).toBeLessThan(900);
  });

  it("warns without a path when the private repository cannot be removed", async () => {
    const { name } = await committedRepo();
    const stateDir = await mkdtemp(join(externalRoot, "remove-state-"));
    const privateFile = join(stateDir, "private");
    const program = shellProgram([
      ...whenCommand("log", [
        'for value in "$@"; do',
        '  case "$value" in',
        "    --git-dir=*)",
        `      d=$(printf '%s' "$value" | sed 's/^--git-dir=//')`,
        `      printf '%s' "$d" > ${shellQuote(privateFile)}`,
        '      chmod 0555 "$d"',
        "      ;;",
        "  esac",
        "done",
      ]),
      realConfineExec(),
    ]);
    const warns: string[] = [];
    let privateDir = "";
    try {
      const result = await withConfineProgram(program, () =>
        inspect(name, { warn: (message) => warns.push(message) }),
      );
      expect(result).toMatchObject({ state: "ready" });
      expect(existsSync(privateFile)).toBe(true);
      privateDir = await readFile(privateFile, "utf8");
      expect(privateDir).toContain("desk-git-status-");
      expect(warns).toEqual(["git summary: the private repository was not removed"]);
    } finally {
      if (privateDir !== "") {
        await chmod(privateDir, 0o755).catch(() => {});
        await rm(privateDir, { recursive: true, force: true });
      }
    }
  });
});

describe("the status Git command line", () => {
  it("pins the commands, descriptors, rules, and environment", async () => {
    const { name, dir } = await trackingFixture();
    const project = statSync(dir, { bigint: true });
    const projectEntry = `${project.dev}:${project.ino}:directory`;
    const calls = await recordGitCalls(async () => {
      const result = await inspect(name);
      expect(result.state).toBe("ready");
    });
    expect(calls.length).toBeGreaterThanOrEqual(4);
    const commands = calls.map((call) => subcommand(call.args));
    expect(new Set(commands)).toEqual(new Set(["config", "status", "log", "rev-list"]));
    const realWorkTree = realpathSync(dir);
    const gitDir = resolve(dir, ".git");

    for (const call of calls) {
      const command = subcommand(call.args);
      expect(call.program, `the helper is not Git on ${command}`).toBe("git");
      const gitDirArg = call.args.find((arg) => arg.startsWith("--git-dir="));
      expect(gitDirArg, `missing --git-dir on ${command}`).toBeDefined();
      const privateDir = String(gitDirArg).slice("--git-dir=".length);
      expect(privateDir).toMatch(/[/\\]desk-git-status-/);
      expect(existsSync(privateDir)).toBe(false);
      expect(call.args).toContain(`--work-tree=${realWorkTree}`);
      expect(call.args).toContain(`safe.directory=${realWorkTree}`);
      expect(call.args).toContain(`safe.directory=${privateDir}`);

      const systemRules = ["/usr", "/lib", "/lib64", "/bin", "/sbin"]
        .filter((path) => existsSync(path))
        .flatMap((path) => ["--rx", path]);
      const expectedRules = [
        ...systemRules,
        "--ro-fd",
        "3",
        "--rw",
        privateDir,
        "--rw",
        "/dev/null",
        ...(existsSync("/dev/urandom") ? ["--ro", "/dev/urandom"] : []),
        ...(existsSync("/etc/localtime") ? ["--ro", "/etc/localtime"] : []),
      ];
      expect(call.rules, `unexpected rules on ${command}`).toEqual(expectedRules);

      const fdValues: string[] = [];
      for (let index = 0; index < call.rules.length; index += 1) {
        if (call.rules[index] === "--ro-fd") fdValues.push(call.rules[index + 1] ?? "");
      }
      expect(fdValues, `exactly one --ro-fd on ${command}`).toHaveLength(1);
      expect(fdValues[0]).toBe("3");
      expect(call.fd3, `fd 3 is not the project directory on ${command}`).toBe(projectEntry);
      for (const rule of call.rules) {
        expect(rule.includes(dir) || rule.includes(realWorkTree)).toBe(false);
      }

      expect(call.env.GIT_DIR).toBe(privateDir);
      expect(call.env.GIT_COMMON_DIR).toBe(privateDir);
      expect(call.env.GIT_INDEX_FILE).toBe(join(privateDir, "index"));
      expect(call.env.GIT_OBJECT_DIRECTORY).toBe(join(privateDir, "objects"));
      expect(call.env.GIT_ALTERNATE_OBJECT_DIRECTORIES).toBe(join(gitDir, "objects"));
      expect(call.env.GIT_NO_LAZY_FETCH).toBe("1");
      expect(call.env.GIT_CONFIG_NOSYSTEM).toBe("1");
      expect(call.env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      expect(call.env.GIT_ATTR_NOSYSTEM).toBe("1");
      expect(call.env.GIT_PAGER).toBe("cat");
      expect(call.env.GIT_EDITOR).toBe(":");
      expect(call.env.GIT_TERMINAL_PROMPT).toBe("0");
      expect(call.env.GIT_OPTIONAL_LOCKS).toBe("0");
      expect(call.env.PWD).toBe(realWorkTree);

      if (command === "config") {
        expect(call.args).toContain("--file");
        expect(call.args).toContain("/proc/self/fd/4");
        expect(call.args).toContain("--no-includes");
        expect(call.args).toContain("--null");
        expect(call.args).toContain("--get-regexp");
        expect(call.fd4.endsWith(":regular file")).toBe(true);
      } else {
        expect(call.fd4).toBe("missing");
      }
      if (command === "status") {
        for (const flag of [
          "--porcelain=v2",
          "--branch",
          "--no-renames",
          "-z",
          "--ignore-submodules=all",
          "--untracked-files=all",
        ]) {
          expect(call.args).toContain(flag);
        }
      }
      if (command === "log") {
        expect(call.args).toContain("--no-show-signature");
        expect(call.args.some((arg) => arg.startsWith("--format="))).toBe(true);
      }
      if (command === "rev-list") {
        expect(call.args).toContain("--left-right");
        expect(call.args).toContain("--count");
      }
      for (const flag of [
        "core.hooksPath=/dev/null",
        "commit.gpgsign=false",
        "gc.auto=0",
        "maintenance.auto=false",
        "core.fsmonitor=false",
        "core.untrackedCache=false",
        "core.editor=:",
        "commit.verbose=false",
      ]) {
        expect(call.args, `missing ${flag} on ${command}`).toContain(flag);
      }
    }
  });

  it("runs config and status but no log for an unborn branch", async () => {
    const { name, dir } = await projectDir();
    await initRepo(dir, "trunk");
    const calls = await recordGitCalls(async () => {
      expect((await inspect(name)).state).toBe("ready");
    });
    const commands = calls.map((call) => subcommand(call.args));
    expect(commands).toEqual(["config", "status"]);
  });
});
