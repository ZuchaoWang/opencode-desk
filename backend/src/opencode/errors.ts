// Failures of calls to the native OpenCode API. `kind` separates the cases a
// caller can react to; `status` and `tag` carry the native error envelope
// (`{ "_tag": "...Error", "message": "..." }`) when the server answered.
export type OpenCodeErrorKind = "http" | "network" | "timeout";

function defaultMessage(
  kind: OpenCodeErrorKind,
  options: { status?: number | undefined; tag?: string | undefined },
): string {
  const tag = options.tag === undefined ? "" : ` (${options.tag})`;
  switch (kind) {
    case "http":
      return `the OpenCode server answered with status ${options.status ?? "unknown"}${tag}`;
    case "network":
      return `the OpenCode server could not be reached${tag}`;
    case "timeout":
      return "the OpenCode server did not answer in time";
  }
}

export class OpenCodeError extends Error {
  readonly kind: OpenCodeErrorKind;
  readonly status: number | undefined;
  readonly tag: string | undefined;

  constructor(
    kind: OpenCodeErrorKind,
    options: {
      status?: number | undefined;
      tag?: string | undefined;
      message?: string | undefined;
    } = {},
  ) {
    super(options.message ?? defaultMessage(kind, options));
    this.name = "OpenCodeError";
    this.kind = kind;
    this.status = options.status;
    this.tag = options.tag;
  }
}
