// Turns a Markdown image source into the project-relative path to fetch, or
// null when the source is not a usable project path. A leading `/` resolves
// from the project root, otherwise the source resolves from `folder` (the
// project-relative folder of the Markdown file; empty or absent is the root).
// Query strings and fragments are dropped, percent-encoding is decoded, and a
// backslash, an empty source, a protocol-relative source and any absolute URL
// with a scheme are refused. A path that would leave the project is refused.

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function normalizeFolder(folder: string | undefined): string[] | null {
  if (folder === undefined || folder === "") return [];
  const stack: string[] = [];
  for (const segment of folder.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  return stack;
}

export function resolveProjectImagePath(source: string, folder?: string): string | null {
  if (source === "") return null;
  if (source.includes("\\")) return null;
  if (source.startsWith("//")) return null;
  if (SCHEME.test(source)) return null;

  // A query string or fragment starts at the first `?` or `#`. They are
  // dropped before decoding, so an encoded `%3F` or `%23` stays a filename
  // character.
  const queryAt = source.indexOf("?");
  const fragmentAt = source.indexOf("#");
  const end = Math.min(
    queryAt === -1 ? source.length : queryAt,
    fragmentAt === -1 ? source.length : fragmentAt,
  );
  const rawPath = source.slice(0, end);
  if (rawPath === "") return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    decoded = rawPath;
  }
  if (decoded === "") return null;
  if (decoded.includes("\\")) return null;
  if (decoded.startsWith("//")) return null;
  if (SCHEME.test(decoded)) return null;

  const fromRoot = decoded.startsWith("/");
  let stack: string[];
  if (fromRoot) {
    stack = [];
  } else {
    const base = normalizeFolder(folder);
    if (base === null) return null;
    stack = base;
  }

  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  if (stack.length === 0) return null;
  return stack.join("/");
}
