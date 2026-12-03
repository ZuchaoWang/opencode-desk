import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ConfinementError,
  checkConfinement,
  confineProgram,
} from "../../src/common/confinement.js";

// The confinement program is the boundary every helper runs behind. These
// tests prove the program itself on this host: the ABI, its own selftest, the
// file rights, the /proc boundary, the missing-path failure, the socket rule,
// and the seccomp complement. `python3` was measured to run under these rules
// (it reads only paths under /usr and the granted directories), so it drives
// the probes; Git drives the environment probe because that is the helper the
// boundary exists for.
const PROGRAM = confineProgram();
const abiCheck = spawnSync(PROGRAM, ["--abi"], { encoding: "utf8", timeout: 30_000 });
const available = abiCheck.status === 0;
if (!available) {
  console.log(
    `desk-confine is not available on this host: --abi exited ${abiCheck.status ?? "by signal"} (${(abiCheck.stderr ?? "").trim() || "no message"}); skipping its tests`,
  );
}

const SYSTEM_RULES = ["/usr", "/lib", "/lib64", "/bin", "/sbin"]
  .filter((path) => existsSync(path))
  .flatMap((path) => ["--rx", path]);

let workspace: string;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "desk-confine-test-"));
});

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

interface RunOptions {
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeout?: number;
}

function run(ruleArgs: string[], command: string, args: string[], options: RunOptions = {}) {
  return spawnSync(PROGRAM, [...SYSTEM_RULES, ...ruleArgs, "--", command, ...args], {
    encoding: "utf8",
    timeout: options.timeout ?? 30_000,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.input === undefined ? {} : { input: options.input }),
  });
}

function python(ruleArgs: string[], code: string) {
  return run(ruleArgs, "python3", ["-c", code]);
}

describe.skipIf(!available)("desk-confine", () => {
  it("reports a Landlock ABI", () => {
    const abi = Number((abiCheck.stdout ?? "").trim());
    expect(abiCheck.status).toBe(0);
    expect(Number.isInteger(abi)).toBe(true);
    expect(abi).toBeGreaterThanOrEqual(1);
  });

  it("passes its own selftest on this host", () => {
    const result = spawnSync(PROGRAM, ["--selftest"], { encoding: "utf8", timeout: 60_000 });
    expect(result.status, `${result.stdout ?? ""}${result.stderr ?? ""}`).toBe(0);
    expect(result.stdout).toContain("ok: a path outside the granted ones is refused");
    expect(result.stdout).toContain("ok: a process environment is refused");
  });

  it("reads a --ro path, writes a --rw path, and refuses a write under --ro", async () => {
    const ro = join(workspace, "rights-ro");
    const rw = join(workspace, "rights-rw");
    await mkdir(ro);
    await mkdir(rw);
    await writeFile(join(ro, "readable.txt"), "inside\n");
    const rules = ["--ro", ro, "--rw", rw, "--rw", "/dev/null"];

    const read = python(
      rules,
      `print(open(${JSON.stringify(join(ro, "readable.txt"))}).read(), end="")`,
    );
    expect(read.status, read.stderr ?? "").toBe(0);
    expect(read.stdout).toBe("inside\n");

    const write = python(
      rules,
      `open(${JSON.stringify(join(rw, "written.txt"))}, "w").write("outside\\n")`,
    );
    expect(write.status, write.stderr ?? "").toBe(0);
    expect(await readFile(join(rw, "written.txt"), "utf8")).toBe("outside\n");

    const refused = python(
      rules,
      `open(${JSON.stringify(join(ro, "refused.txt"))}, "w").write("x")`,
    );
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("Permission denied");
    expect(existsSync(join(ro, "refused.txt"))).toBe(false);
  });

  it("cannot read a file outside every granted path", async () => {
    const ro = join(workspace, "read-ro");
    const rw = join(workspace, "read-rw");
    const outside = join(workspace, "outside.txt");
    await mkdir(ro);
    await mkdir(rw);
    await writeFile(outside, "not granted\n");

    const result = python(
      ["--ro", ro, "--rw", rw, "--rw", "/dev/null"],
      `open(${JSON.stringify(outside)}).read()`,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Permission denied");
  });

  it("cannot read another process's environment, while the same command unconfined can", async () => {
    const ro = join(workspace, "env-ro");
    const rw = join(workspace, "env-rw");
    await mkdir(ro);
    await mkdir(rw);
    const sibling = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const pid = sibling.pid;
      expect(pid).toBeDefined();
      const target = `/proc/${pid}/environ`;
      const rules = ["--ro", ro, "--rw", rw, "--rw", "/dev/null"];

      // The control: without the confinement the process environment is
      // readable through the same Git command.
      const control = spawnSync("git", ["hash-object", target], { encoding: "utf8" });
      expect(control.status, control.stderr ?? "").toBe(0);

      const confined = run(rules, "git", ["hash-object", target]);
      expect(confined.status).toBe(128);
      expect(confined.stderr).toContain("Permission denied");

      // Git's own hash-object treats a /proc file's zero size as an empty
      // file and reads no bytes, so the status above is the control for the
      // refusal. A shell redirect makes the read explicit: unconfined it
      // hashes the environment, confined the open is refused.
      const controlBytes = spawnSync("sh", ["-c", `git hash-object --stdin < ${target}`], {
        encoding: "utf8",
      });
      expect(controlBytes.status, controlBytes.stderr ?? "").toBe(0);
      expect((controlBytes.stdout ?? "").trim()).toMatch(/^[0-9a-f]{40,64}$/);
      const confinedBytes = run(rules, "sh", ["-c", `git hash-object --stdin < ${target}`]);
      expect(confinedBytes.status).not.toBe(0);
      expect(confinedBytes.stderr).toContain("Permission denied");
    } finally {
      sibling.kill("SIGKILL");
    }
  });

  it("does not start the program when a granted path does not exist", async () => {
    const rw = join(workspace, "missing-rw");
    const marker = join(rw, "ran");
    await mkdir(rw);
    const missing = join(workspace, "not-a-real-path");
    const result = run(["--rw", rw, "--rw", missing], "sh", [
      "-c",
      `echo ran > ${JSON.stringify(marker)}`,
    ]);
    expect(result.status).toBe(125);
    expect(existsSync(marker)).toBe(false);
    expect(result.stderr ?? "").not.toContain(missing);
  });

  it("lets --sock create and remove a socket but refuses a regular file there", async () => {
    const sockDir = join(workspace, "sock");
    await mkdir(sockDir);
    const socketPath = join(sockDir, "office-pipe");
    const rules = ["--sock", sockDir, "--rw", "/dev/null"];

    const created = python(
      rules,
      `import os, socket
s = socket.socket(socket.AF_UNIX)
s.bind(${JSON.stringify(socketPath)})
s.close()
os.unlink(${JSON.stringify(socketPath)})
print("ok")`,
    );
    expect(created.status, created.stderr ?? "").toBe(0);
    expect(existsSync(socketPath)).toBe(false);

    const regular = python(
      rules,
      `open(${JSON.stringify(join(sockDir, "regular.txt"))}, "w").write("x")`,
    );
    expect(regular.status).not.toBe(0);
    expect(regular.stderr).toContain("Permission denied");
    expect(existsSync(join(sockDir, "regular.txt"))).toBe(false);
  });

  it("answers EPERM for a call the system-call filter denies", () => {
    const result = python(
      ["--rw", workspace, "--rw", "/dev/null"],
      `import ctypes, os
libc = ctypes.CDLL(None, use_errno=True)
class IOV(ctypes.Structure):
    _fields_ = [("iov_base", ctypes.c_void_p), ("iov_len", ctypes.c_size_t)]
buf = ctypes.create_string_buffer(1)
iov = IOV(ctypes.cast(buf, ctypes.c_void_p), 1)
r = libc.process_vm_readv(os.getpid(), ctypes.byref(iov), 1, ctypes.byref(iov), 1, 0)
print(r, ctypes.get_errno())`,
    );
    expect(result.status, result.stderr ?? "").toBe(0);
    expect(result.stdout?.trim()).toBe("-1 1");
  });
});

describe("checkConfinement", () => {
  it("passes with the real program and reports its ABI", () => {
    if (!available) return;
    const report = checkConfinement();
    expect(report.abi).toBeGreaterThanOrEqual(1);
    expect(report.lines.join("\n")).toContain("ok: a path outside the granted ones is refused");
  });

  it("returns the selftest's lines and the failure to the caller", async () => {
    const fake = join(workspace, "failing-desk-confine");
    await writeFile(
      fake,
      [
        "#!/bin/sh",
        'echo "ok: a fake check passed"',
        'echo "FAILED: a fake check failed" >&2',
        "exit 1",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    let failure: unknown;
    try {
      checkConfinement(fake);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ConfinementError);
    const error = failure as ConfinementError;
    expect(error.message).toContain("failed");
    expect(error.lines).toContain("ok: a fake check passed");
    expect(error.lines).toContain("FAILED: a fake check failed");
  });

  it("says the program is missing when it cannot be started", () => {
    const missing = join(workspace, "no-such-desk-confine");
    expect(() => checkConfinement(missing)).toThrow(ConfinementError);
    try {
      checkConfinement(missing);
    } catch (error) {
      expect((error as ConfinementError).message).toContain("missing");
    }
  });
});
