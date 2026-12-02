// The send path is the one place where a request can fail without an answer:
// the backend answers 502 `uncertain` when OpenCode did not confirm a message.
// These decisions are pure so the recovery rules are testable without a
// browser, a server, or a store.

export type SendState = "idle" | "sending" | "uncertain" | "failed";

export type SendOutcome =
  // OpenCode accepted the message (202). The draft may be cleared.
  | { kind: "accepted" }
  // A probe proved the message was accepted even though the send did not
  // answer 202. The draft is not cleared, but the conversation is refreshed.
  | { kind: "delivered" }
  // The message was proven not accepted. Send again with the same client ids.
  | { kind: "retry" }
  // The probe could not tell. Keep the draft and say the result is unknown.
  | { kind: "unknown"; message: string }
  | { kind: "failed"; message: string };

// A POST to create a conversation or deliver a message.
export function classifyPost(status: number, code: string): "accepted" | "uncertain" | "failed" {
  if (status === 202) return "accepted";
  if (status === 502 && code === "uncertain") return "uncertain";
  return "failed";
}

// The follow-up GET that decides an uncertain send: the conversation exists
// with the message in its messages or pending list (accepted), exists without
// it (retry), or does not exist (retry). Any other answer stays unknown.
export function classifyProbe(
  status: number,
  messagePresent: boolean,
): "accepted" | "retry" | "unknown" {
  if (status === 200) return messagePresent ? "accepted" : "retry";
  if (status === 404) return "retry";
  return "unknown";
}

export function nextSendState(outcome: SendOutcome): SendState {
  switch (outcome.kind) {
    case "accepted":
    case "delivered":
    case "retry":
      return "idle";
    case "unknown":
      return "uncertain";
    case "failed":
      return "failed";
  }
}
