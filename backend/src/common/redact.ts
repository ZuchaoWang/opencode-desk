// Scrubbing of provider error text before it reaches the browser. A
// provider failure can carry a URL with a key, a credential fragment or a
// file path; the browser still needs the reason ("rate limit reached") to
// decide whether to wait or call the operator, so the text passes through
// this best-effort filter instead of being dropped. The full text stays in
// OpenCode's own logs; Desk logs neither the raw nor the scrubbed text.
//
// The scrub is a mitigation, not a guarantee, and is documented as such in
// docs/implementation/api.md.

// Any unbroken run of 40+ id-like characters: raw keys of the common
// vendors that carry no recognizable prefix.
const LONG_RUN = /[A-Za-z0-9_.-]{40,}/g;

// Recognized key prefixes and everything that follows them.
const PREFIXED =
  /\b(?:sk-ant-|sk-|ghp_|gho_|ghu_|ghs_|ggh_|github_pat_|AKIA|AIza|xai-)[A-Za-z0-9_.-]*/g;

// `Bearer <token>`; the scheme word stays so the reader sees what failed.
const BEARER = /\bBearer\s+[^\s,;]+/gi;

// `"<name>": "<value>"` for the names that always hold secrets; the name
// and the quotes survive so the fragment stays readable JSON.
const JSON_PAIR = /("(?:key|apikey|api_key|token|secret|password)"\s*:\s*)"[^"]*"/gi;

// `<name> = <value>` / `<name>: <value>` without quotes. The name and
// separator survive.
const PAIR = /((?:key|apikey|api_key|token|secret|password)\s*[=:]\s*)(?:'[^']*'|[^\s,;}]+)/gi;

const URL = /https?:\/\/\S+/g;

export function redactForBrowser(text: string): string | null {
  let out = text.replace(/\s+/g, " ").trim();
  out = out.replace(URL, "[link]");
  out = out.replace(BEARER, "Bearer [redacted]");
  out = out.replace(PREFIXED, "[redacted]");
  out = out.replace(JSON_PAIR, '$1"[redacted]"');
  out = out.replace(PAIR, "$1[redacted]");
  out = out.replace(LONG_RUN, "[redacted]");
  if (out.length > 300) out = `${out.slice(0, 299)}…`;
  return out === "" ? null : out;
}
