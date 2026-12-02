import type { ErrorCode } from "@desk/contract";
import type { ZodError } from "zod";

// Thrown by handlers; the app error handler maps it to `{ error, message }`.
export class DeskError extends Error {
  readonly status: number;
  readonly code: ErrorCode;

  constructor(status: number, code: ErrorCode, message: string) {
    super(message);
    this.name = "DeskError";
    this.status = status;
    this.code = code;
  }
}

// Thrown when the application configuration cannot be loaded or validated.
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

// One line, field paths only, never values: safe to log and to return to the
// browser on a 400.
export function formatZodError(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
    .join("; ");
}
