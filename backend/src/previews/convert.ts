import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { errorCodes } from "@desk/contract";
import {
  confineArguments,
  confineProgram,
  sofficeConfinementRules,
} from "../common/confinement.js";
import { DeskError } from "../common/errors.js";

const execFileAsync = promisify(execFile);

// Office formats LibreOffice converts for the preview panel.
export const CONVERTIBLE: Record<string, string> = {
  ".docx": "docx",
  ".doc": "docx",
  ".pptx": "pptx",
  ".ppt": "pptx",
  ".xlsx": "xlsx",
  ".xls": "xlsx",
};

export const CONVERT_TIMEOUT_MS = 60_000;

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
const CSV_EXTENSIONS = new Set([".csv", ".tsv"]);
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".log",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".conf",
]);

export type PreviewKind = "pdf" | "markdown" | "image" | "csv" | "text" | "office" | "none";

// What the browser can render for a file name. `office` needs a PDF conversion;
// `none` cannot be previewed at all.
export function previewKind(name: string): PreviewKind {
  const extension = extname(name).toLowerCase();
  if (extension === "") return "none";
  if (extension === ".pdf") return "pdf";
  if (MARKDOWN_EXTENSIONS.has(extension)) return "markdown";
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (CSV_EXTENSIONS.has(extension)) return "csv";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  if (extension in CONVERTIBLE) return "office";
  return "none";
}

// A fresh profile starts with LibreOffice's own defaults, whose macro
// security is "High". This file goes further before the first start: it sets
// DisableMacrosExecution=true and the highest level. It is the fresh profile's
// only configuration, removed with the temporary directory after the
// conversion.
export const MACRO_SECURITY_XCU = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
</oor:items>
`;

function conversionFailed(): DeskError {
  return new DeskError(422, errorCodes.conversionFailed, "this document could not be converted");
}

// A scrubbed environment for the converter: no inherited secrets, no real
// HOME, and a private temporary home for LibreOffice itself.
function converterEnvironment(home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    TMPDIR: home,
    LANG: "C",
    LC_ALL: "C",
    SAL_USE_VCLPLUGIN: "svp",
  };
}

async function fileInfo(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

// Converts one Office document to PDF in `outputDir` and returns the produced
// path. LibreOffice works on a copy inside a private temporary directory, with
// a fresh profile directory that sets DisableMacrosExecution=true, a scrubbed
// environment, and is killed after the timeout. The source may be a verified
// descriptor's `/proc/self/fd` path; its extension then travels in the
// options, because the descriptor path itself has none.
export async function convertToPdf(
  sourcePath: string,
  outputDir: string,
  options: { timeoutMs?: number; extension?: string } = {},
): Promise<string> {
  const extension = (options.extension ?? extname(sourcePath)).toLowerCase();
  if (!(extension in CONVERTIBLE)) throw conversionFailed();
  const timeoutMs = options.timeoutMs ?? CONVERT_TIMEOUT_MS;

  let tempDir: string | undefined;
  try {
    tempDir = await mkdtemp(join(tmpdir(), "desk-convert-"));
    await chmod(tempDir, 0o700);
    const profileDir = join(tempDir, "profile");
    await mkdir(profileDir, { mode: 0o700 });
    await chmod(profileDir, 0o700);
    const profileUserDir = join(profileDir, "user");
    await mkdir(profileUserDir, { mode: 0o700 });
    await writeFile(join(profileUserDir, "registrymodifications.xcu"), MACRO_SECURITY_XCU, {
      mode: 0o600,
    });

    // A unique copy name keeps two concurrent conversions in one output
    // directory from writing the same intermediate PDF.
    const copyName = `source-${randomBytes(6).toString("hex")}${extension}`;
    const copyPath = join(tempDir, copyName);
    await copyFile(sourcePath, copyPath);

    // LibreOffice writes the PDF into the conversion's own private directory;
    // Desk moves it into the preview cache, so the helper never gets that
    // directory.
    const convertedDir = join(tempDir, "out");
    await mkdir(convertedDir, { mode: 0o700 });
    await mkdir(outputDir, { recursive: true, mode: 0o700 });
    const profileUrl = pathToFileURL(profileDir).href;
    const args = [
      "--headless",
      "--norestore",
      `-env:UserInstallation=${profileUrl}`,
      "--convert-to",
      "pdf",
      "--outdir",
      convertedDir,
      copyPath,
    ];
    const command = [
      confineProgram(),
      ...confineArguments(sofficeConfinementRules(tempDir)),
      "soffice",
      ...args,
    ];
    await execFileAsync(command[0]!, command.slice(1), {
      cwd: tempDir,
      env: converterEnvironment(tempDir),
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    });

    const producedName = `${basename(copyPath, extension)}.pdf`;
    const produced = join(convertedDir, producedName);
    const info = await fileInfo(produced);
    if (info === null || !info.isFile()) throw conversionFailed();
    const target = join(outputDir, producedName);
    try {
      await rename(produced, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      // The preview cache can sit on another filesystem; the copy is the same
      // file the rename would have placed there.
      await copyFile(produced, target);
      await rm(produced, { force: true });
    }
    return target;
  } catch (error) {
    if (error instanceof DeskError) throw error;
    throw conversionFailed();
  } finally {
    if (tempDir !== undefined) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
