// Pure helpers for the per-user OpenCode env file
// (<home>/.config/opencode/opencode-env). The supervisor reads that file at
// every launch of the user's `opencode serve` and adds its variables to the
// child's environment; the format and the redaction rule are described in
// docs/implementation/deploy.md §3. No process or filesystem access lives
// here, so the unit tests in backend/tests/common/ can drive it directly.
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
  "OPENCODE_PASSWORD",
  "OPENCODE_DISABLE_AUTOUPDATE",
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

// Merge file entries under the supervisor's environment: the supervisor's own
// variables always win, and a name used twice in the file takes the last
// value. Returns the merged environment and the reserved names the file
// attempted to set, in first-seen order, for one warning each.
export function mergeEnv(base, entries, reservedNames = RESERVED_NAMES) {
  const reserved = [];
  const applied = new Map();
  for (const { name, value } of entries) {
    if (reservedNames.includes(name)) {
      if (!reserved.includes(name)) reserved.push(name);
      continue;
    }
    if (name in base) continue;
    applied.set(name, value);
  }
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
