// The workspace anchor at the Git boundary: a snapshot never runs on a
// directory it did not open itself, so a link planted at a project's name —
// statically or while snapshots run — sends nothing to the link's target, and
// a workspace whose own entry is a link is refused wholesale.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema } from "@desk/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userContext } from "../../src/common/config.js";
import { gitEnvironment } from "../../src/git/env.js";
import { catchUp, type SnapshotLog, snapshot } from "../../src/git/snapshot.js";

const FIXED_FLAGS = [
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

function git(cwd: string, args: string[]) {
  return spawnSync("git", [...FIXED_FLAGS, ...args], {
    cwd,
    env: gitEnvironment(),
    encoding: "utf8",
  });
}

// The bytes of one project-controlled blob, so the assertions can prove no
// outside content became an object.
function blobId(content: string): string {
  const result = spawnSync("git", [...FIXED_FLAGS, "hash-object", "--no-filters", "--stdin"], {
    cwd: workspace,
    input: content,
    env: gitEnvironment(),
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error("hash-object failed");
  return String(result.stdout).trim();
}

function objectIds(repository: string): string[] {
  const objects = join(repository, ".git", "objects");
  const ids: string[] = [];
  for (const fan of readdirSync(objects)) {
    if (!/^[0-9a-f]{2}$/.test(fan)) continue;
    for (const rest of readdirSync(join(objects, fan))) ids.push(fan + rest);
  }
  return ids.sort();
}

function commitCount(cwd: string): number {
  const result = git(cwd, ["rev-list", "--count", "HEAD"]);
  return result.status === 0 ? Number(String(result.stdout).trim()) : 0;
}

function recorder(): SnapshotLog & { infos: string[]; warns: string[] } {
  const infos: string[] = [];
  const warns: string[] = [];
  return {
    infos,
    warns,
    info: (message) => infos.push(message),
    warn: (message) => warns.push(message),
    debug: () => {},
  };
}

// Lines whose snapshot met the swapped name: a refused open, a step that
// failed against the link, or a skipped project. These decide whether a run
// ran inside the window; a stable run carries none of them.
function windowLines(lines: string[]): string[] {
  return lines.filter(
    (line) =>
      line.includes("not a directory") ||
      line.includes("failed for") ||
      line.includes("update-index failed") ||
      line.includes("write-tree failed") ||
      line.includes("rev-parse failed") ||
      line.includes("ls-files failed"),
  );
}

let workspace: string;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "desk-anchor-git-"));
});

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("snapshot with a link at the project's name", () => {
  it("refuses the project with one warning and creates nothing in the target", async () => {
    const outside = join(workspace, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.txt"), "outside\n");
    const real = join(workspace, "proj.real");
    await mkdir(real);
    await writeFile(join(real, "a.txt"), "own\n");
    expect(await snapshot(real, "base")).toBe(true);
    expect(commitCount(real)).toBe(1);
    const objectsBefore = objectIds(real);

    // The user's account can do this: rename the project and leave a link to
    // an outside directory at its name.
    await rename(real, join(workspace, "proj.moved"));
    const moved = join(workspace, "proj.moved");
    const name = join(workspace, "proj");
    await symlink(outside, name);
    const lines = recorder();
    expect(await snapshot(name, "swapped", lines)).toBe(false);
    // One warning, and it names no path.
    expect(lines.warns).toHaveLength(1);
    expect(lines.warns.join("\n")).not.toContain(workspace);
    // Nothing was created or committed in the target, and the moved project
    // keeps exactly the objects it had.
    expect(existsSync(join(outside, ".git"))).toBe(false);
    expect(existsSync(join(outside, "a.txt"))).toBe(false);
    expect(commitCount(outside)).toBe(0);
    expect(objectIds(moved)).toEqual(objectsBefore);
  });
});

// The window at the snapshot level: the project's name is swapped between the
// real directory and a link to an outside directory for the whole run, while
// snapshots are taken one after another. The asserted facts are the ones the
// controller measured: no object and no stat data from the outside directory
// in either repository, no repository created in it, and a snapshot that ran
// inside the window (its own log shows the refusal or the failed step) never
// published. The printed window count only proves the loop was live: a zero
// count means every snapshot ran on the stable name, and the run would have
// proved nothing.
const SWAP_PROJECT = `
const fs = require("node:fs");
const [entry, aside, target, count] = process.argv.slice(1);
let swaps = 0;
let stopped = false;
let linked = false;
let burst = 0;
const deadline = Date.now() + 120000;
process.on("SIGTERM", () => { stopped = true; });
function flip() {
  linked = !linked;
  if (linked) {
    fs.renameSync(entry, aside);
    fs.symlinkSync(target, entry);
  } else {
    fs.unlinkSync(entry);
    fs.renameSync(aside, entry);
  }
  swaps += 1;
}
function finalize() {
  try { if (fs.lstatSync(entry).isSymbolicLink()) fs.unlinkSync(entry); } catch {}
  if (!fs.existsSync(entry)) { try { fs.renameSync(aside, entry); } catch {} }
  fs.writeFileSync(count, String(swaps));
  process.exit(0);
}
setImmediate(function tick() {
  if (stopped || Date.now() > deadline) { finalize(); return; }
  if (burst === 0) { try { flip(); } catch {} }
  burst = (burst + 1) % 25;
  setImmediate(tick);
});
process.stdout.write("armed\\n");
`;

describe("the snapshot window while the project's name is swapped", () => {
  it("publishes nothing from the target and leaves both repositories clean", async () => {
    const outside = join(workspace, "window-outside");
    await mkdir(outside);
    const OUTSIDE_A = "outside a content\n";
    const PLANTED = "planted content\n";
    await writeFile(join(outside, "a.txt"), OUTSIDE_A);
    await writeFile(join(outside, "planted.txt"), PLANTED);

    const project = join(workspace, "window-proj");
    await mkdir(project);
    await writeFile(join(project, "a.txt"), "local a content\n");
    // The user's own Git gives the project history and an index with local
    // stat data; Desk never writes that index.
    expect(git(project, ["init", "-q"]).status).toBe(0);
    expect(git(project, ["add", "-A"]).status).toBe(0);
    expect(
      git(project, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "-q",
        "-m",
        "base",
        "--allow-empty",
      ]).status,
    ).toBe(0);
    expect(commitCount(project)).toBe(1);
    const indexBefore = readFileSync(join(project, ".git", "index"));

    const outsideABlob = blobId(OUTSIDE_A);
    const plantedBlob = blobId(PLANTED);

    const aside = `${project}.race-aside`;
    const countPath = `${project}.race-count`;
    await rm(aside, { force: true, recursive: true });
    const child = spawn(
      process.execPath,
      ["-e", SWAP_PROJECT, project, aside, outside, countPath],
      {
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    await new Promise<void>((armed, failed) => {
      child.stdout?.once("data", () => {
        child.removeAllListeners("exit");
        armed();
      });
      child.once("error", failed);
    });

    let windowCount = 0;
    try {
      for (let round = 0; round < 25; round += 1) {
        const log = recorder();
        const committed = await snapshot(project, `window ${round}`, log);
        const windowed = windowLines([...log.warns]).length > 0;
        if (windowed) windowCount += 1;
        // A snapshot that met the link never published: the controller's
        // measured outcome for a project with history.
        if (windowed) {
          expect(log.infos).toEqual([]);
          expect(committed).toBe(false);
        }
        // Whatever the timing, a commit never carries outside content.
        if (log.infos.length > 0) {
          const files = String(git(project, ["ls-tree", "-r", "--name-only", "HEAD"]).stdout);
          expect(files).not.toContain("planted.txt");
        }
      }
    } finally {
      await new Promise<void>((done) => {
        child.once("exit", () => done());
        child.kill("SIGTERM");
      });
    }
    const swaps = Number(readFileSync(countPath, "utf8"));
    console.log(`snapshot window: 25 snapshots, ${windowCount} window hits, ${swaps} swaps`);

    // The project's name is back on the real directory.
    expect(existsSync(join(project, "a.txt"))).toBe(true);
    // No object of the outside files sits in either repository, and the
    // outside directory never became one.
    const ids = objectIds(project);
    expect(ids).not.toContain(outsideABlob);
    expect(ids).not.toContain(plantedBlob);
    expect(existsSync(join(outside, ".git"))).toBe(false);
    expect(existsSync(join(outside, "a.txt"))).toBe(true);
    expect(existsSync(join(outside, "planted.txt"))).toBe(true);
    // The project's own index is byte for byte what the user's Git wrote:
    // no stat data from the outside ever reached it.
    expect(readFileSync(join(project, ".git", "index"))).toEqual(indexBefore);
    expect(commitCount(project)).toBeGreaterThanOrEqual(1);
    // A zero count means every snapshot ran on the stable name: the loop was
    // not live and the run proves nothing.
    expect(windowCount).toBeGreaterThan(0);
    expect(swaps).toBeGreaterThan(0);
  });
});

// The startup catch-up on a workspace whose entry is a link: one warning, and
// nothing is snapshotted anywhere.
describe("catchUp with an unreadable or linked project entry", () => {
  it("skips the broken entries with a warning and snapshots the rest", async () => {
    const homeRoot = await mkdtemp(join(tmpdir(), "desk-anchor-catchup-"));
    try {
      const config: AppConfig = appConfigSchema.parse({
        homeRoot,
        users: [
          {
            username: "alice",
            id: "01",
            passwordHash: "scrypt$32768$8$1$c2FsdA==$aGFzaA==",
            uid: 1001,
            gid: 2001,
            opencodeUrl: "http://127.0.0.1:4096",
          },
        ],
      });
      const alice = userContext(config, config.users[0] as (typeof config.users)[number]);

      // A normal project with something to commit.
      const ok = join(alice.workspace, "ok");
      await mkdir(ok, { recursive: true });
      await writeFile(join(ok, "a.txt"), "one\n");
      expect(await snapshot(ok, "base")).toBe(true);
      await writeFile(join(ok, "b.txt"), "two\n");

      // One project the process cannot open, and one whose entry is a link
      // to an outside directory. Neither may abort the pass.
      const locked = join(alice.workspace, "locked");
      await mkdir(locked, { recursive: true });
      await chmod(locked, 0o000);
      const outside = join(homeRoot, "outside");
      await mkdir(outside, { recursive: true });
      await writeFile(join(outside, "secret.txt"), "outside\n");
      await symlink(outside, join(alice.workspace, "linked"));

      const log = recorder();
      await catchUp(alice, log);
      try {
        // The unreadable and the linked entries were warned about, by name,
        // without a path; the pass went on and committed the normal project.
        expect(log.warns).toContain("catch-up: cannot read locked (EACCES)");
        expect(log.warns).toContain("catch-up: cannot read linked (ENOTDIR)");
        expect(log.warns.join("\n")).not.toContain(homeRoot);
        expect(commitCount(ok)).toBe(2);
        // Nothing from the link's target was recorded anywhere.
        expect(existsSync(join(outside, ".git"))).toBe(false);
        // The process can work with the locked project again.
        await chmod(locked, 0o755);
      } finally {
        await chmod(locked, 0o755);
      }
    } finally {
      await rm(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

describe("catchUp with a linked workspace", () => {
  it("warns once and snapshots nothing", async () => {
    const homeRoot = await mkdtemp(join(tmpdir(), "desk-anchor-homes-"));
    try {
      const config: AppConfig = appConfigSchema.parse({
        homeRoot,
        users: [
          {
            username: "alice",
            id: "01",
            passwordHash: "scrypt$32768$8$1$c2FsdA==$aGFzaA==",
            uid: 1001,
            gid: 2001,
            opencodeUrl: "http://127.0.0.1:4096",
          },
          {
            username: "bob",
            id: "02",
            passwordHash: "scrypt$32768$8$1$c2FsdA==$aGFzaA==",
            uid: 1002,
            gid: 2002,
            opencodeUrl: "http://127.0.0.1:4097",
          },
        ],
      });
      const alice = userContext(config, config.users[0] as (typeof config.users)[number]);
      const bob = userContext(config, config.users[1] as (typeof config.users)[number]);
      const dirty = join(alice.workspace, "dirty");
      await mkdir(dirty, { recursive: true });
      await writeFile(join(dirty, "a.txt"), "one\n");
      expect(await snapshot(dirty, "base")).toBe(true);
      const commitsBefore = commitCount(dirty);

      const bobTarget = join(bob.workspace, "outside");
      await mkdir(bobTarget, { recursive: true });
      await writeFile(join(bobTarget, "b.txt"), "bob\n");

      // Alice's account renamed her workspace and left a link to Bob's.
      await rename(alice.workspace, `${alice.workspace}.real`);
      await symlink(bob.workspace, alice.workspace);
      const movedDirty = join(`${alice.workspace}.real`, "dirty");
      try {
        const log = recorder();
        await catchUp(alice, log);
        // One warning, naming no path. A link at the workspace entry is not a
        // workspace, and the warning says so.
        expect(log.warns).toHaveLength(1);
        expect(log.warns.join("\n")).not.toContain(homeRoot);
        expect(log.warns.join("\n")).toMatch(/not a directory/);
        // Nothing was snapshotted through the link: the moved project kept
        // its history, and nothing appeared in Bob's workspace.
        expect(commitCount(movedDirty)).toBe(commitsBefore);
        expect(existsSync(join(bob.workspace, ".git"))).toBe(false);
        expect(existsSync(join(bobTarget, ".git"))).toBe(false);
        expect(existsSync(`${alice.workspace}.real`)).toBe(true);
      } finally {
        await rm(alice.workspace, { force: true, recursive: true });
        await rename(`${alice.workspace}.real`, alice.workspace);
      }
    } finally {
      await rm(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
