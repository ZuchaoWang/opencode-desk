// Classification of a provider failure into the contract's closed vocabulary.
//
// The provider's own error text is a free-form string that can carry a URL
// with a key, a credential fragment, or a file path. Desk never forwards it:
// this module reads it once, picks a reason the user can act on, and the text
// is dropped. The full text stays in OpenCode's own log.
//
// The rules are ordered: the first matching family wins. A text no rule
// recognizes is `other`, which is correct — the browser still gets a sentence
// that names the next step, and nothing of the text crosses.
import type { TurnFailureReason } from "@desk/contract";

type Rule = { reason: TurnFailureReason; patterns: readonly RegExp[] };

// The text is lowercased before matching, so a provider's capitalization
// does not matter.
const RULES: readonly Rule[] = [
  {
    reason: "rate_limited",
    patterns: [
      /rate[-_ ]?limit/,
      /too many requests/,
      /\bthrottl(?:ed|ing)\b/,
      /\bslow down\b/,
      /\b429\b/,
    ],
  },
  {
    reason: "quota_exhausted",
    patterns: [
      /\bquota\b/,
      /\bbilling\b/,
      /insufficient (?:funds|credits?|balance|quota)/,
      /out of (?:credits?|funds)/,
      /credit balance/,
      /(?:usage|free) limit/,
      /payment required/,
      /\b402\b/,
    ],
  },
  {
    reason: "credential_rejected",
    patterns: [
      /\bunauthori[sz]ed\b/,
      /\bforbidden\b/,
      /invalid (?:api )?key/,
      /incorrect (?:api )?key/,
      /api[-_ ]?key[^.]{0,60}(?:invalid|expired|revoked|missing|not valid)/,
      /authenticat(?:ion|e)/,
      /permission denied/,
      /\bcredential/,
      /\b40[13]\b/,
    ],
  },
  {
    reason: "request_too_long",
    patterns: [
      /context (?:length|window)/,
      /maximum context/,
      /(?:prompt|request|input|message)[^.]{0,40}too (?:long|large)/,
      /token limit/,
      /exceeds the maximum/,
      /\b413\b/,
    ],
  },
  {
    reason: "model_unavailable",
    patterns: [
      /\bmodel\b[^.]{0,60}(?:not found|not available|unavailable|unsupported|not supported|does not exist)/,
      /no such model/,
      /unknown model/,
      /model_not_supported/,
    ],
  },
  {
    reason: "service_unavailable",
    patterns: [
      /overload/,
      /service unavailable/,
      /server (?:error|unavailable)/,
      /bad gateway/,
      /gateway timeout/,
      /temporarily unavailable/,
      /try again later/,
      /\b50[0234]\b/,
    ],
  },
  {
    reason: "timed_out",
    patterns: [/tim(?:e|ed)[-_ ]?out/, /timeout/, /deadline exceeded/, /etimedout/],
  },
];

// The reason for a native error record, or null when the record is absent.
// An empty message still classifies as `other`: a failure happened. A record
// whose message is not text is `other` as well: the native schema requires a
// string, and the classifier stays total if one ever arrives.
export function classifyFailure(
  error: { message?: unknown } | null | undefined,
): TurnFailureReason | null {
  if (error === null || error === undefined) return null;
  if (typeof error.message !== "string") return "other";
  const text = error.message.toLowerCase();
  for (const rule of RULES) {
    if (rule.patterns.some((pattern) => pattern.test(text))) return rule.reason;
  }
  return "other";
}
