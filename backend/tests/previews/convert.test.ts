import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeskError } from "../../src/common/errors.js";
import { CONVERT_TIMEOUT_MS, convertToPdf, previewKind } from "../../src/previews/convert.js";

// A fake `soffice` is a script on PATH, which the real confinement would not
// let run. The tests that fake it substitute a pass-through program that drops
// its own arguments up to `--`; the real LibreOffice rules are proven by the
// packaged-deployment check. The "LibreOffice installed" test below uses the
// real program.
const confineState = vi.hoisted(() => ({ program: "" }));
vi.mock("../../src/common/confinement.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/common/confinement.js")>();
  return {
    ...actual,
    confineProgram: () =>
      confineState.program === "" ? actual.confineProgram() : confineState.program,
  };
});

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const DOCX = join(FIXTURES, "minimal.docx");

const cleanup: string[] = [];
const savedPath = process.env.PATH;

afterEach(async () => {
  confineState.program = "";
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  delete process.env.DESK_TEST_SECRET;
  for (const dir of cleanup.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanup.push(dir);
  return dir;
}

// Builds an executable named `soffice` whose whole body is `body`. The script
// runs under the scrubbed environment the converter builds, so it only relies
// on `env` finding Node through PATH.
async function fakeSoffice(body: string): Promise<string> {
  const dir = await tempDir("desk-fake-soffice-");
  await writeFile(join(dir, "soffice"), `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  // The pass-through records every argument it was given, so a test can pin
  // the rule list the conversion builds, before it drops the list and runs the
  // fake `soffice`.
  const passThrough = join(dir, "desk-confine-passthrough");
  const recorded = join(dir, "confine-args.log");
  await writeFile(
    passThrough,
    [
      "#!/bin/sh",
      `{ for arg in "$@"; do printf '%s\\n' "$arg"; done; } >> '${recorded}'`,
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "--" ]; then',
      "    shift",
      '    exec "$@"',
      "  fi",
      "  shift",
      "done",
      "exit 125",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  confineState.program = passThrough;
  return dir;
}

async function expectDeskError(promise: Promise<unknown>, status: number, code: string) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(DeskError);
    expect((error as DeskError).status).toBe(status);
    expect((error as DeskError).code).toBe(code);
    return;
  }
  throw new Error("expected the conversion to fail");
}

describe("previewKind", () => {
  it.each([
    ["report.pdf", "pdf"],
    ["REPORT.PDF", "pdf"],
    ["notes.md", "markdown"],
    ["screenshot.PNG", "image"],
    ["photo.jpeg", "image"],
    ["data.csv", "csv"],
    ["readme.txt", "text"],
    ["deck.pptx", "office"],
    ["budget.xls", "office"],
    ["archive.zip", "none"],
    ["program.exe", "none"],
    ["no-extension", "none"],
  ])("classifies %j as %s", (name, kind) => {
    expect(previewKind(name)).toBe(kind);
  });
});

describe("convertToPdf", () => {
  it("documents the 60 s production timeout", () => {
    expect(CONVERT_TIMEOUT_MS).toBe(60_000);
  });

  it("runs soffice once on a private copy with a scrubbed environment", async () => {
    const logPath = join(await tempDir("desk-convert-log-"), "log.json");
    const binDir = await fakeSoffice(`
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const outdir = args[args.indexOf("--outdir") + 1];
const source = args[args.length - 1];
const profileArg = args.find((arg) => arg.startsWith("-env:UserInstallation="));
const profileUrl = profileArg ? profileArg.slice("-env:UserInstallation=".length) : "";
const profilePath = profileUrl.startsWith("file://")
  ? decodeURIComponent(profileUrl.slice("file://".length))
  : null;
let profileMode = null;
try { profileMode = fs.statSync(profilePath).mode & 0o777; } catch {}
let profileConfig = null;
try { profileConfig = fs.readFileSync(path.join(profilePath, "user", "registrymodifications.xcu"), "utf8"); } catch {}
fs.writeFileSync(${JSON.stringify(logPath)}, JSON.stringify({
  args,
  env: process.env,
  cwd: process.cwd(),
  profilePath,
  profileMode,
  profileConfig,
  sourcePath: source,
  sourceSha256: require("node:crypto").createHash("sha256").update(fs.readFileSync(source)).digest("hex"),
}));
const base = path.basename(source, path.extname(source));
fs.writeFileSync(path.join(outdir, base + ".pdf"), "%PDF-1.4\\nfake\\n");
`);
    const outdir = await tempDir("desk-convert-out-");
    const fixtureSha = createHash("sha256").update(readFileSync(DOCX)).digest("hex");
    process.env.PATH = `${binDir}:${savedPath ?? ""}`;
    process.env.DESK_TEST_SECRET = "must not reach the converter";
    const realHome = process.env.HOME;

    const pdf = await convertToPdf(DOCX, outdir);

    expect(dirname(pdf)).toBe(outdir);
    expect(pdf.endsWith(".pdf")).toBe(true);
    expect(readFileSync(pdf).subarray(0, 5).toString()).toBe("%PDF-");

    const log = JSON.parse(readFileSync(logPath, "utf8")) as {
      args: string[];
      env: Record<string, string | undefined>;
      cwd: string;
      profilePath: string;
      profileMode: number;
      profileConfig: string;
      sourcePath: string;
      sourceSha256: string;
    };
    expect(log.args).toContain("--headless");
    expect(log.args).toContain("--norestore");
    expect(log.args).toContain("--convert-to");
    expect(log.args[log.args.indexOf("--convert-to") + 1]).toBe("pdf");
    // LibreOffice writes into the conversion's own temporary directory; Desk
    // moves the PDF into the preview cache afterwards.
    expect(log.args[log.args.indexOf("--outdir") + 1]).toBe(join(log.cwd, "out"));
    expect(log.args).toContain(`-env:UserInstallation=file://${log.profilePath}`);
    // The converter works on a copy inside a private temporary directory.
    expect(log.sourcePath).not.toBe(DOCX);
    expect(log.cwd.startsWith(tmpdir())).toBe(true);
    expect(log.sourceSha256).toBe(fixtureSha);
    // The profile directory is private, carries the macro hardening before
    // LibreOffice starts, and is removed afterwards.
    expect(log.profileMode).toBe(0o700);
    expect(log.profileConfig).toContain('oor:name="DisableMacrosExecution"');
    expect(log.profileConfig).toContain("<value>true</value>");
    expect(log.profileConfig).toContain('oor:name="MacroSecurityLevel"');
    expect(log.profileConfig).toContain("<value>3</value>");
    expect(existsSync(log.profilePath)).toBe(false);
    // The environment is built from scratch: no inherited variables, no real HOME.
    expect(log.env.DESK_TEST_SECRET).toBeUndefined();
    expect(log.env.HOME).not.toBe(realHome);
    expect(log.env.HOME?.startsWith(tmpdir())).toBe(true);
    expect(existsSync(log.env.HOME ?? "")).toBe(false);
  });

  it("passes the exact LibreOffice confinement rules to the program", async () => {
    const logPath = join(await tempDir("desk-convert-rules-log-"), "log.json");
    const binDir = await fakeSoffice(`
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const outdir = args[args.indexOf("--outdir") + 1];
const source = args[args.length - 1];
fs.writeFileSync(${JSON.stringify(logPath)}, JSON.stringify({ cwd: process.cwd() }));
fs.writeFileSync(path.join(outdir, path.basename(source, path.extname(source)) + ".pdf"), "%PDF-1.4\\nfake\\n");
`);
    const outdir = await tempDir("desk-convert-out-");
    process.env.PATH = `${binDir}:${savedPath ?? ""}`;

    await convertToPdf(DOCX, outdir);

    const log = JSON.parse(readFileSync(logPath, "utf8")) as { cwd: string };
    const recorded = readFileSync(join(binDir, "confine-args.log"), "utf8").split("\n");
    const separator = recorded.indexOf("--");
    expect(separator, `no separator in: ${recorded.join(" ")}`).toBeGreaterThan(0);

    const expected: string[] = [];
    for (const dir of ["/usr", "/lib", "/lib64", "/bin", "/sbin"]) {
      if (existsSync(dir)) expected.push("--rx", dir);
    }
    expected.push("--rw", log.cwd, "--rw", "/dev/null");
    for (const path of [
      "/dev/urandom",
      "/etc/fonts",
      "/var/cache/fontconfig",
      "/etc/libreoffice",
      "/etc/localtime",
    ]) {
      if (existsSync(path)) expected.push("--ro", path);
    }
    expected.push("--sock", "/tmp");

    expect(recorded.slice(0, separator)).toEqual(expected);
    expect(recorded[separator + 1]).toBe("soffice");
  });

  it("reports conversion_failed when soffice is not on PATH", async () => {
    const emptyBin = await tempDir("desk-no-soffice-");
    const outdir = await tempDir("desk-convert-out-");
    process.env.PATH = emptyBin;

    await expectDeskError(convertToPdf(DOCX, outdir), 422, "conversion_failed");
  });

  it("stops a conversion past the timeout and removes its temporary directory", async () => {
    const logPath = join(await tempDir("desk-convert-timeout-log-"), "log.json");
    const binDir = await fakeSoffice(`
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(logPath)}, JSON.stringify({ cwd: process.cwd() }));
setTimeout(() => {}, 5000);
`);
    const outdir = await tempDir("desk-convert-out-");
    process.env.PATH = `${binDir}:${savedPath ?? ""}`;
    const started = Date.now();

    await expectDeskError(convertToPdf(DOCX, outdir, { timeoutMs: 400 }), 422, "conversion_failed");
    expect(Date.now() - started).toBeLessThan(4000);

    const log = JSON.parse(readFileSync(logPath, "utf8")) as { cwd: string };
    expect(log.cwd.startsWith(tmpdir())).toBe(true);
    expect(existsSync(log.cwd)).toBe(false);
  });
});

const hasSoffice = spawnSync("soffice", ["--version"], { encoding: "utf8" }).status === 0;

describe.skipIf(!hasSoffice)("with LibreOffice installed", () => {
  it("converts the minimal .docx fixture to a real PDF", async () => {
    const outdir = await tempDir("desk-convert-real-");
    const pdf = await convertToPdf(DOCX, outdir);
    expect(readFileSync(pdf).subarray(0, 5).toString()).toBe("%PDF-");
    expect(dirname(pdf)).toBe(outdir);
  });
});
