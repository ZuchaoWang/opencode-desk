import {
  type AppConfig,
  errorCodes,
  loginRequestSchema,
  loginResponseSchema,
  meResponseSchema,
  type OpencodeState,
  type UserConfig,
} from "@desk/contract";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { type UserContext, userContext } from "../common/config.js";
import { DeskError } from "../common/errors.js";
import { jsonError } from "../common/http.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { createTokenSigner, type TokenSigner } from "./tokens.js";

declare module "fastify" {
  interface FastifyRequest {
    // Set by the auth guard for every protected /api route. Never exposed to
    // the browser: handlers read config fields and shape them into DTOs.
    user: UserContext;
  }
}

export interface AuthPluginOptions {
  tokenSecret: Buffer;
  config: AppConfig;
  // Per-user OpenCode control passwords (`{ "<userId>": "<password>" }`).
  // Task 4 uses them to probe each user's server; this task never logs them.
  passwords: Record<string, string>;
  // The user's OpenCode readiness, read from the same tracker the send gate
  // uses (Task 4).
  stateFor: (user: UserContext) => OpencodeState;
}

// Browser-visible identity for a user, with the user's OpenCode state.
export function meResponse(user: UserConfig, state: OpencodeState) {
  return meResponseSchema.parse({
    user: { id: user.id, username: user.username },
    opencode: { state },
  });
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_FAILURES = 10;
// Upper bound on tracked keys. A key whose window has expired is dropped the
// next time it is touched, but a username tried once and never again would
// stay forever: spraying distinct usernames grows the map without a cap.
const RATE_MAX_KEYS = 10_000;

// In-memory sliding window keyed by `ip + username`; no dependency, no store.
// Past `maxKeys` the least recently updated key is dropped, so one failed
// login can evict at most one tracked attacker.
export class LoginRateLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(private readonly maxKeys = RATE_MAX_KEYS) {}

  get size(): number {
    return this.failures.size;
  }

  private recent(key: string): number[] {
    const cutoff = Date.now() - RATE_WINDOW_MS;
    const recent = (this.failures.get(key) ?? []).filter((at) => at > cutoff);
    if (recent.length === 0) {
      this.failures.delete(key);
    } else {
      this.failures.set(key, recent);
    }
    return recent;
  }

  isBlocked(ip: string, username: string): boolean {
    return this.recent(`${ip}\n${username}`).length >= RATE_MAX_FAILURES;
  }

  recordFailure(ip: string, username: string): void {
    const key = `${ip}\n${username}`;
    const recent = this.recent(key);
    recent.push(Date.now());
    // Re-insert so the key counts as most recently updated.
    this.failures.delete(key);
    this.failures.set(key, recent);
    if (this.failures.size > this.maxKeys) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
  }
}

// Registers the public auth routes and guards every other /api route with a
// bearer token. buildApp calls it directly (not via app.register) so the guard
// and the `request.user` decoration apply to the whole application without
// pulling in fastify-plugin.
export const authPlugin: FastifyPluginAsync<AuthPluginOptions> = async (app, opts) => {
  const signer: TokenSigner = createTokenSigner(opts.tokenSecret);
  const rateLimiter = new LoginRateLimiter();
  // Verifying against this hash for unknown usernames keeps the response time
  // independent of whether the username exists. The value never leaves here.
  const dummyHash = await hashPassword("opencode desk timing equalizer");

  app.decorateRequest("user");

  app.addHook("onRequest", async (request, reply): Promise<FastifyReply | undefined> => {
    const pathname = (request.raw.url ?? "/").split("?")[0] ?? "/";
    if (!pathname.startsWith("/api/")) return undefined;
    if (pathname === "/api/health") return undefined;
    if (pathname === "/api/auth/login" && request.method === "POST") return undefined;
    const header = request.headers.authorization;
    if (typeof header !== "string" || !header.startsWith("Bearer ")) {
      return jsonError(reply, 401, errorCodes.unauthorized, "authentication required");
    }
    const payload = signer.verify(header.slice("Bearer ".length));
    const user = payload
      ? opts.config.users.find((candidate) => candidate.id === payload.sub)
      : undefined;
    if (!user) {
      return jsonError(
        reply,
        401,
        errorCodes.unauthorized,
        "the session token is invalid or expired",
      );
    }
    request.user = userContext(opts.config, user);
    return undefined;
  });

  app.post("/api/auth/login", async (request) => {
    const { username, password } = loginRequestSchema.parse(request.body);
    if (rateLimiter.isBlocked(request.ip, username)) {
      throw new DeskError(
        429,
        errorCodes.tooManyRequests,
        "too many failed logins; wait a minute and try again",
      );
    }
    const user = opts.config.users.find((candidate) => candidate.username === username);
    const ok = await verifyPassword(user?.passwordHash ?? dummyHash, password);
    if (!user || !ok) {
      rateLimiter.recordFailure(request.ip, username);
      throw new DeskError(401, errorCodes.unauthorized, "the username or password is incorrect");
    }
    return loginResponseSchema.parse({
      token: signer.sign(user.id),
      user: { id: user.id, username: user.username },
    });
  });

  app.get("/api/auth/session", async (request) =>
    meResponse(request.user.config, opts.stateFor(request.user)),
  );
};
