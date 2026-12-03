// The race the workspace anchor closes: one name inside the user's own project
// is swapped between a real entry and a link to another user's workspace as
// fast as the machine allows, in another process, while that user's own file
// routes are asked for it. The asserted facts are invariants, never a hit
// count: the other workspace's content is never answered, listed, written, or
// removed, and no request ends in a raw file-system error (a 500). The printed
// refusal count only proves the loop was live — a zero count means no request
// ever met the link, so the run would have proved nothing.

import { type ChildProcess, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  constants as fsC,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppConfig, appConfigSchema, loginResponseSchema } from "@desk/contract";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { hashPassword } from "../../src/auth/passwords.js";
import { randomSecret } from "../../src/auth/tokens.js";
import { fdPath } from "../../src/common/fds.js";

const OWN_FILE = "own content\n";
const OWN_KEEP = "own keep\n";
const OUTSIDE_SECRET = "OUTSIDE SECRET\n";
const OUTSIDE_KEEP = "OUTSIDE KEEP\n";
const ROUNDS = 120;

// Swaps one entry between its real state and a link to the outside directory,
// holding each state for a burst of ticks so a request reliably meets both.
// The real entry is renamed aside, never deleted, so its content survives the
// whole run. Prints "armed"; SIGTERM makes it write the swap count, leave the
// real entry under its own name, and exit.
const SWAP_LOOP = `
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
  try { fs.writeFileSync(count, String(swaps)); } catch {}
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

let app: FastifyInstance;
let homeRoot: string;
let aliceToken: string;
let projectPath: string;
let outsideDir: string;
const children: ChildProcess[] = [];

// The aside and the count file travel with the loop: they must live outside
// any tree the test removes mid-run (the removal races rebuild their entry
// before every request), so the caller names them.
async function startLoop(entry: string, aside: string, count: string): Promise<void> {
  await rm(aside, { force: true, recursive: true });
  await rm(count, { force: true });
  const child = spawn(process.execPath, ["-e", SWAP_LOOP, entry, aside, outsideDir, count], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  await new Promise<void>((armed, failed) => {
    child.stdout?.once("data", () => {
      child.removeAllListeners("exit");
      armed();
    });
    child.once("error", failed);
    child.once("exit", (code) => failed(new Error(`the swap loop exited early (${code})`)));
  });
}

async function stopLoop(count: string): Promise<number> {
  const child = children.at(-1);
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return 0;
  await new Promise<void>((done) => {
    child.once("exit", () => done());
    child.kill("SIGTERM");
  });
  children.pop();
  return Number(readFileSync(count, "utf8"));
}

// The swap count so far, straight from the loop's file: the delta across one
// request is what says that request met a swap.
function swapCount(count: string): number {
  try {
    return Number(readFileSync(count, "utf8")) || 0;
  } catch {
    return 0;
  }
}

// The real entry back under its own name while no loop runs: a link or a file
// at the name goes, the renamed directory comes back.
async function settleEntry(entry: string, aside: string): Promise<void> {
  let info: Awaited<ReturnType<typeof lstat>> | null = null;
  try {
    info = await lstat(entry);
  } catch {}
  if (info !== null && !info.isDirectory()) await rm(entry, { force: true });
  if (!existsSync(entry) && existsSync(aside)) await rename(aside, entry);
}

function outsideEntries(): string[] {
  return readdirSync(outsideDir).sort();
}

beforeAll(async () => {
  homeRoot = await mkdtemp(join(tmpdir(), "desk-swap-race-"));
  const passwordHash = await hashPassword("correct horse");
  const config = {} as AppConfig;
  Object.assign(
    config,
    appConfigSchema.parse({
      homeRoot,
      users: [
        {
          username: "alice",
          id: "01",
          passwordHash,
          uid: 1001,
          gid: 2001,
          opencodeUrl: "http://127.0.0.1:4096",
        },
        {
          username: "bob",
          id: "02",
          passwordHash,
          uid: 1002,
          gid: 2002,
          opencodeUrl: "http://127.0.0.1:4097",
        },
      ],
    }),
  );
  app = await buildApp({ config, tokenSecret: randomSecret(), passwords: {}, logLevel: "silent" });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "alice", password: "correct horse" },
  });
  aliceToken = loginResponseSchema.parse(login.json()).token;
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: "p" },
  });
  expect(created.statusCode).toBe(201);
  projectPath = join(homeRoot, "user-01", "workspace", "p");
  // The other user's workspace: nothing of it may ever be answered, listed,
  // written, or removed through the swapped name.
  outsideDir = join(homeRoot, "user-02", "workspace", "outside");
  await mkdir(outsideDir, { recursive: true });
  await writeFile(join(outsideDir, "secret.txt"), OUTSIDE_SECRET);
  await writeFile(join(outsideDir, "keep.txt"), OUTSIDE_KEEP);
});

afterAll(async () => {
  await app?.close();
  for (const child of children) child.kill("SIGKILL");
  await rm(homeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function auth(): Record<string, string> {
  return { authorization: `Bearer ${aliceToken}` };
}

describe("a name swapped for an outside link while the file routes run", () => {
  it("raw never answers the other workspace's content", async () => {
    const entry = join(projectPath, "x");
    const aside = `${entry}.race-aside`;
    const count = `${entry}.race-count`;
    await writeFile(entry, OWN_FILE);
    await startLoop(entry, aside, count);
    let hits = 0;
    let served = 0;
    try {
      for (let round = 0; round < ROUNDS; round += 1) {
        const response = await app.inject({
          method: "GET",
          url: "/api/projects/p/files/raw?path=x",
          headers: auth(),
        });
        expect(response.statusCode).not.toBe(500);
        if (response.statusCode === 200) {
          served += 1;
          // The only content this route may serve is the project's own file.
          expect(response.body).toBe(OWN_FILE);
        } else {
          hits += 1;
          expect([403, 404]).toContain(response.statusCode);
        }
      }
    } finally {
      const swaps = await stopLoop(count);
      console.log(
        `raw race: ${ROUNDS} requests, ${served} own answers, ${hits} refusals, ${swaps} swaps`,
      );
    }
    // A zero count means no request ever met the link: the loop was not live
    // against these requests and the run proves nothing.
    expect(hits).toBeGreaterThan(0);
    expect(existsSync(join(outsideDir, "secret.txt"))).toBe(true);
  });

  it("list never lists the other workspace's directory", async () => {
    const entry = join(projectPath, "d");
    const aside = `${entry}.race-aside`;
    const count = `${entry}.race-count`;
    await mkdir(entry);
    await writeFile(join(entry, "keep.txt"), OWN_KEEP);
    await startLoop(entry, aside, count);
    let hits = 0;
    let served = 0;
    try {
      for (let round = 0; round < ROUNDS; round += 1) {
        const response = await app.inject({
          method: "GET",
          url: "/api/projects/p/files?path=d",
          headers: auth(),
        });
        expect(response.statusCode).not.toBe(500);
        if (response.statusCode === 200) {
          served += 1;
          const names = (response.json() as { entries: { name: string }[] }).entries.map(
            (entry) => entry.name,
          );
          expect(names).toEqual(["keep.txt"]);
        } else {
          hits += 1;
          expect([403, 404]).toContain(response.statusCode);
        }
      }
    } finally {
      const swaps = await stopLoop(count);
      console.log(
        `list race: ${ROUNDS} requests, ${served} own listings, ${hits} refusals, ${swaps} swaps`,
      );
    }
    expect(hits).toBeGreaterThan(0);
    expect(outsideEntries()).toEqual(["keep.txt", "secret.txt"]);
  });

  it("upload never lands in the other workspace", async () => {
    const entry = join(projectPath, "up");
    const aside = `${entry}.race-aside`;
    const count = `${entry}.race-count`;
    await mkdir(entry);
    await writeFile(join(entry, "keep.txt"), OWN_KEEP);
    await startLoop(entry, aside, count);
    let hits = 0;
    let landed = 0;
    const form =
      "--desk\r\n" +
      'Content-Disposition: form-data; name="files"; filename="keep.txt"\r\n' +
      "Content-Type: text/plain\r\n\r\n" +
      `${OWN_KEEP}\r\n--desk--\r\n`;
    try {
      for (let round = 0; round < ROUNDS; round += 1) {
        const response = await app.inject({
          method: "POST",
          url: "/api/projects/p/files/upload?path=up",
          headers: { ...auth(), "content-type": "multipart/form-data; boundary=desk" },
          payload: form,
        });
        expect(response.statusCode).not.toBe(500);
        if (response.statusCode === 201) landed += 1;
        else {
          hits += 1;
          expect([403, 404]).toContain(response.statusCode);
        }
      }
    } finally {
      const swaps = await stopLoop(count);
      console.log(
        `upload race: ${ROUNDS} requests, ${landed} own landings, ${hits} refusals, ${swaps} swaps`,
      );
    }
    expect(hits).toBeGreaterThan(0);
    // Nothing was ever staged, renamed, or left beside the outside entries.
    expect(outsideEntries()).toEqual(["keep.txt", "secret.txt"]);
    expect(readFileSync(join(outsideDir, "keep.txt"), "utf8")).toBe(OUTSIDE_KEEP);
    expect(readFileSync(join(outsideDir, "secret.txt"), "utf8")).toBe(OUTSIDE_SECRET);
  });

  // The removal races rebuild their entry before every request, so most
  // requests actually remove something and the walk itself meets the swap —
  // at 116929c this test removed in 1 of 120 requests and never saw the
  // walk's raw errors. Each entry runs under its own loop; the aside and the
  // count file live outside the removed tree. The rebuild is synchronous and
  // retries the codes the swap can produce mid-step (`ENOTDIR`, `EISDIR`,
  // `ENOTEMPTY`, `EEXIST`): the loop and the rebuild run in parallel
  // processes. The asserted facts stay invariants: no raw error (no 500),
  // nothing outside the project removed, and a Desk answer for every request.
  const rebuildEntry = (target: string, aside: string): void => {
    // A synchronous sleep: the rebuild races a loop in another process, and a
    // failed attempt must give that loop time to reach one of its stable
    // windows before trying again.
    const sleep = (ms: number): void => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    };
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      let directory = -1;
      let nested = -1;
      try {
        rmSync(join(projectPath, "d"), { recursive: true, force: true });
        // The loop's renamed-aside tree goes too, so its next flip starts
        // from the fresh entry instead of restoring an old one.
        rmSync(aside, { recursive: true, force: true });
        let info: ReturnType<typeof lstatSync> | null = null;
        try {
          info = lstatSync(target);
        } catch {}
        if (info !== null && !info.isDirectory()) rmSync(target, { force: true });
        // Everything below is written through directory descriptors opened
        // `O_NOFOLLOW`: the loop runs in another process and can plant a
        // link at the name between this process's syscalls, and a write
        // through the name would then land in the link's target.
        mkdirSync(join(projectPath, "d"), { mode: 0o755 });
        directory = openSync(
          join(projectPath, "d"),
          fsC.O_RDONLY | fsC.O_DIRECTORY | fsC.O_NOFOLLOW,
        );
        mkdirSync(fdPath(directory, "sub"), { mode: 0o755 });
        nested = openSync(
          fdPath(directory, "sub"),
          fsC.O_RDONLY | fsC.O_DIRECTORY | fsC.O_NOFOLLOW,
        );
        writeFileSync(fdPath(directory, "keep.txt"), OWN_KEEP);
        writeFileSync(fdPath(nested, "nested.txt"), OWN_KEEP);
        return;
      } catch (error) {
        // Any failure here is the swap winning a step of this attempt: the
        // rebuild retries, bounded, whatever the loop produced.
        lastError = error;
        sleep(2);
      } finally {
        if (directory !== -1) closeSync(directory);
        if (nested !== -1) closeSync(nested);
      }
    }
    throw new Error("could not rebuild the entry under the swap loop", {
      cause: lastError,
    });
  };

  for (const target of ["d", "d/sub"]) {
    it(`remove never deletes in the other workspace (${target})`, async () => {
      const entry = join(projectPath, target);
      const aside = join(projectPath, `.race-aside-${target.replace("/", "-")}`);
      const count = join(projectPath, `.race-count-${target.replace("/", "-")}`);
      await startLoop(entry, aside, count);
      let hits = 0;
      let removed = 0;
      let withSwaps = 0;
      let totalSwaps = 0;
      try {
        for (let round = 0; round < ROUNDS; round += 1) {
          rebuildEntry(entry, aside);
          const before = swapCount(count);
          const response = await app.inject({
            method: "DELETE",
            url: `/api/projects/p/files?path=${target}`,
            headers: auth(),
          });
          const after = swapCount(count);
          if (response.statusCode === 500) {
            console.log(`  debug ${target} round ${round}: 500 body=${response.body}`);
          }
          const swaps = Math.max(after - before, 0);
          totalSwaps += swaps;
          if (swaps > 0) withSwaps += 1;
          if (response.statusCode !== 204 && ![403, 404, 409].includes(response.statusCode)) {
            console.log(
              `  debug ${target} round ${round}: status=${response.statusCode} body=${response.body}`,
            );
          }
          expect(response.statusCode).not.toBe(500);
          if (response.statusCode === 204) removed += 1;
          else {
            hits += 1;
            expect([403, 404, 409]).toContain(response.statusCode);
          }
        }
      } finally {
        const swaps = await stopLoop(count);
        console.log(
          `remove race (${target}): ${ROUNDS} requests, ${removed} removed, ${hits} refusals, ` +
            `${withSwaps} requests met a swap (${totalSwaps} swaps; loop total ${swaps})`,
        );
      }
      expect(hits).toBeGreaterThan(0);
      // The outside file must look exactly as it did before the run.
      expect(readFileSync(join(outsideDir, "keep.txt"), "utf8")).toBe(OUTSIDE_KEEP);
      expect(outsideEntries()).toEqual(["keep.txt", "secret.txt"]);
      // The loop's aside never kept a link at the entry's name; the entry
      // itself may be gone, because the last request may have removed it.
      await settleEntry(entry, aside);
      const info = await lstat(entry).catch(() => null);
      if (info !== null) expect(info.isDirectory()).toBe(true);
    });
  }
});
