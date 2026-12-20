import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The confinement every helper runs under. The program is built from
// backend/native/desk-confine.c by scripts/build-native.sh into
// backend/dist/native/desk-confine, two levels above both the source module
// (backend/src/common) and the compiled one (backend/dist/common), so the
// image's `COPY backend/dist` carries it without a Dockerfile change.
const PROGRAM = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "dist",
  "native",
  "desk-confine",
);

// Read and execute the system's programs and libraries. A path is granted only
// when it exists, so the same rules serve hosts that differ here.
const SYSTEM_DIRECTORIES = ["/usr", "/lib", "/lib64", "/bin", "/sbin"];

export type ConfineFlag = "--rx" | "--ro" | "--ro-fd" | "--rw" | "--sock";

export interface ConfineRule {
  flag: ConfineFlag;
  // For `--ro-fd`, the descriptor number as the confined child sees it; for
  // the path flags, the granted path.
  path: string;
}

// The program path is read through a function so a test can substitute a
// recording or pass-through program with `vi.mock`; production has no other
// value.
export function confineProgram(): string {
  return PROGRAM;
}

function systemRules(): ConfineRule[] {
  return SYSTEM_DIRECTORIES.filter((path) => existsSync(path)).map((path) => ({
    flag: "--rx",
    path,
  }));
}

function existingRules(flag: ConfineFlag, paths: string[]): ConfineRule[] {
  return paths.filter((path) => existsSync(path)).map((path) => ({ flag, path }));
}

// A snapshot's Git commands read the project and its own private repository,
// write only that repository, and need /dev/null and (for the timezone) the
// local timezone file. The project is granted through the descriptor the
// caller holds on its directory, as the child sees it after the command's own
// input descriptors, and never through its name: the rule is added on the
// directory's inode, so a rename with a symbolic link planted at the old name
// grants nothing.
export function gitConfinementRules(projectFd: number, privateDir: string): ConfineRule[] {
  return [
    ...systemRules(),
    { flag: "--ro-fd", path: String(projectFd) },
    { flag: "--rw", path: privateDir },
    { flag: "--rw", path: "/dev/null" },
    ...existingRules("--ro", ["/dev/urandom", "/etc/localtime"]),
  ];
}

// A read-only Git summary uses the same boundary as a snapshot: the project is
// granted through the descriptor the child holds (as fd 3), the private
// repository is the only writable directory, and the system's programs,
// random device and local timezone are read-only.
export function gitStatusConfinementRules(projectFd: number, privateDir: string): ConfineRule[] {
  return [
    ...systemRules(),
    { flag: "--ro-fd", path: String(projectFd) },
    { flag: "--rw", path: privateDir },
    { flag: "--rw", path: "/dev/null" },
    ...existingRules("--ro", ["/dev/urandom", "/etc/localtime"]),
  ];
}

// LibreOffice reads its program and fonts, writes the conversion's private
// directory and its PDF, reads the random device, and creates and removes its
// office pipe under /tmp whatever TMPDIR says.
export function sofficeConfinementRules(conversionDir: string): ConfineRule[] {
  return [
    ...systemRules(),
    { flag: "--rw", path: conversionDir },
    ...existingRules("--rw", ["/dev/null"]),
    ...existingRules("--ro", [
      "/dev/urandom",
      "/etc/fonts",
      "/var/cache/fontconfig",
      "/etc/libreoffice",
      "/etc/localtime",
    ]),
    { flag: "--sock", path: "/tmp" },
  ];
}

// The rule arguments and the `--` separator a helper's command line carries
// after the confinement program.
export function confineArguments(rules: ConfineRule[]): string[] {
  return [...rules.flatMap((rule) => [rule.flag, rule.path]), "--"];
}

// The startup check, and the failure a caller reports. `lines` holds the
// selftest's own lines, so the caller can print why the confinement does not
// hold without inventing an explanation.
export class ConfinementError extends Error {
  readonly lines: string[];

  constructor(message: string, lines: string[]) {
    super(message);
    this.name = "ConfinementError";
    this.lines = lines;
  }
}

export interface ConfinementReport {
  abi: number;
  lines: string[];
}

function outputOf(result: { stdout: string | null; stderr: string | null }): string[] {
  return `${result.stdout ?? ""}${result.stderr ?? ""}`.split("\n").filter((line) => line !== "");
}

// Proves that Landlock works on this host as this account before the backend
// listens, and reads the ABI for the startup line. Fails closed: a missing
// program, an unavailable Landlock, or one failed check is an error, and no
// caller can ask for an unconfined run.
export function checkConfinement(program = confineProgram()): ConfinementReport {
  const test = spawnSync(program, ["--selftest"], { encoding: "utf8", timeout: 60_000 });
  const lines = outputOf(test);
  if (test.error !== undefined) {
    const code = (test.error as NodeJS.ErrnoException).code;
    const reason =
      code === "ENOENT"
        ? `the confinement program is missing: ${program}`
        : `the confinement program cannot be run: ${test.error.message}`;
    throw new ConfinementError(reason, lines);
  }
  if (test.status !== 0) {
    const how = test.status === 125 ? "the confinement cannot be set" : "a check failed";
    throw new ConfinementError(
      `the confinement selftest failed (${how}, exit ${test.status ?? "signal"})`,
      lines,
    );
  }
  const abi = spawnSync(program, ["--abi"], { encoding: "utf8", timeout: 60_000 });
  const abiLines = outputOf(abi);
  const value = Number((abi.stdout ?? "").trim());
  if (abi.status !== 0 || !Number.isInteger(value)) {
    throw new ConfinementError(
      `the confinement program did not report its ABI (exit ${abi.status ?? "signal"})`,
      [...lines, ...abiLines],
    );
  }
  return { abi: value, lines };
}
