import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface CachedConversionOptions {
  previewRoot: string;
  userId: string;
  projectId: string;
  // Project-relative path of the source file.
  sourcePath: string;
  sourceMtimeMs: number;
  sourceSize: number;
}

export interface CachedConversion {
  pdfPath: string;
  exists: boolean;
}

// The cache key covers the source path, its modification time, and its size, so
// an edit invalidates the previous PDF. Artifacts are disposable and live under
// the temporary preview root.
export function cachedConversion(options: CachedConversionOptions): CachedConversion {
  const key = createHash("sha256").update(options.sourcePath).digest("hex");
  const mtime = Math.floor(options.sourceMtimeMs);
  const pdfPath = join(
    options.previewRoot,
    `user-${options.userId}`,
    options.projectId,
    `${key}-${mtime}-${options.sourceSize}.pdf`,
  );
  return { pdfPath, exists: existsSync(pdfPath) };
}
