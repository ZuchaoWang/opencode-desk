// Pure helpers for the env files behind each user's OpenCode server: the
// image's /opt/opencode-desk/docker/runtime.env and the user's
// <home>/.config/opencode/opencode-env. The supervisor reads both at every
// launch of the user's `opencode serve`, the user's file over the image's,
// and adds their variables to the child's environment; the format and the
// redaction rule are described in docs/implementation/deploy.md §3. No
// process or filesystem access lives here, so the unit tests in
// backend/tests/common/ can drive it directly.
//
// File format: one KEY=VALUE per line; `#` comment lines and blank lines are
// ignored; an optional leading `export ` and matching surrounding quotes are
// stripped; values are never expanded. A line that is not a valid assignment
// is a configuration error reported with its line number, never its content.

// The supervisor's own variables: a file entry for one of these is ignored
// with one warning. Kept in sync with the environment #launch builds.
export const RESERVED_NAMES = [
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "TMPDIR",
  "OPENCODE_PASSWORD",
  "OPENCODE_DISABLE_AUTOUPDATE",
  "BASH_ENV",
  "PATH",
  "LANG",
];

const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Parse the file's text into name/value pairs. On the first invalid line,
// return its number and what is wrong with it; the caller logs that and
// treats it like a startup failure of the program.
export function parseEnvFile(text) {
  const entries = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "").trim();
    if (line === "" || line.startsWith("#")) continue;
    const rest = line.startsWith("export ") ? line.slice("export ".length) : line;
    const equals = rest.indexOf("=");
    if (equals <= 0) return { entries: [], error: { line: i + 1, kind: "assignment" } };
    const name = rest.slice(0, equals);
    if (!NAME_PATTERN.test(name)) return { entries: [], error: { line: i + 1, kind: "name" } };
    let value = rest.slice(equals + 1).trim();
    const quote = value.at(0);
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    }
    entries.push({ name, value });
  }
  return { entries, error: null };
}

// Layer the files' entries under the supervisor's environment. layers is
// ordered lowest precedence first: a later file's variable replaces an
// earlier file's, and the supervisor's own variables always win over both.
// Returns the merged environment and, in first-seen order, one { file, name }
// per reserved name each file attempted to set, for one warning each.
export function layerEnv(base, layers, ownedNames = RESERVED_NAMES) {
  const reserved = [];
  const applied = new Map();
  for (const layer of layers) {
    for (const { name, value } of layer.entries) {
      if (ownedNames.includes(name)) {
        if (!reserved.some((attempt) => attempt.file === layer.file && attempt.name === name)) {
          reserved.push({ file: layer.file, name });
        }
        continue;
      }
      applied.set(name, value);
    }
  }
  for (const name of applied.keys()) if (name in base) applied.delete(name);
  return { env: { ...base, ...Object.fromEntries(applied) }, reserved };
}

// The values the supervisor must keep out of its own output: entries whose
// name carries key, token, secret, or password and whose value is at least 8
// characters. Matched as literals by redactLine.
export function credentialValues(entries) {
  const values = [];
  for (const { name, value } of entries) {
    if (value.length >= 8 && /KEY|TOKEN|SECRET|PASSWORD/i.test(name) && !values.includes(value)) {
      values.push(value);
    }
  }
  return values;
}

// Defensive: children should never print their environment, but a stray echo
// of a password must not reach the container log either. The fixed KEY=
// patterns run first, then every value loaded from that child's env file,
// replaced as a literal with [redacted].
const SECRET_PATTERNS = [/OPENCODE_PASSWORD=\S+/g, /DESK_OPENCODE_PASSWORDS=\S+/g];

export function redactLine(line, secretValues = []) {
  let out = line;
  for (const pattern of SECRET_PATTERNS)
    out = out.replace(pattern, (m) => `${m.split("=")[0]}=[redacted]`);
  for (const value of secretValues) {
    if (value) out = out.replaceAll(value, "[redacted]");
  }
  return out;
}
