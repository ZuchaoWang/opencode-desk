#!/usr/bin/env node
// Process supervisor for the OpenCode Desk container. Runs as root so it can
// start each service under its own Linux account:
//
//   desk          the application backend (uid 1000)
//   opencode-<id> one foreground `opencode serve` per user (uid <uid>)
//
// The per-server control passwords arrive in DESK_OPENCODE_PASSWORDS and are
// passed to exactly one child each. They are never written to a file and are
// redacted from anything a child prints.
//
// Each OpenCode server also reads /opt/opencode-desk/docker/runtime.env (the
// image's own variables) and <home>/.config/opencode/opencode-env at every
// launch (see docker/opencode-env.mjs) and adds their variables to that
// child's environment, the user's file over the image's and the supervisor's
// own variables over both. A broken file counts like a startup failure of
// that program, and file values whose name carries key, token, secret, or
// password are redacted from anything the child prints.
//
// Each OpenCode server also runs with a runtime directory of its own,
// /run/user/<uid>, as XDG_RUNTIME_DIR and TMPDIR: the tools an agent runs keep
// fixed-name state under the temp directory, and one /tmp shared by two
// accounts made the second one fail.
//
// Restart policy: a program that exits within the startup window counts one
// startup failure; after MAX_STARTUP_FAILURES consecutive startup failures it
// is marked failed and not started again. A program that exits after the
// startup window is always restarted. When the backend is marked failed the
// supervisor exits non-zero so Docker's restart policy restarts the container.
import { spawn } from "node:child_process";
import { chmodSync, chownSync, mkdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { credentialValues, layerEnv, parseEnvFile, redactLine } from "./opencode-env.mjs";

const APP = "/opt/opencode-desk";
// The image's own variables, layered under each user's env file; both are
// read at every launch of an OpenCode server.
const IMAGE_ENV_FILE = `${APP}/docker/runtime.env`;
// Each account's runtime directory, where the XDG base directory
// specification puts files that need not outlive a login. It is that
// server's XDG_RUNTIME_DIR and TMPDIR, and every tool the agent runs inherits
// both: tools keep fixed-name state under the temp directory (playwright-cli
// its socket directory and one file per page), and with one /tmp for two
// accounts the second one met the first one's files and failed with EACCES.
// The parent is root's, so no account can create or swap an entry there
// before the supervisor does; nothing below the directory is ever chowned,
// because the account may replace anything inside it with a link.
const RUNTIME_ROOT = "/run/user";
const STARTUP_WINDOW_MS = 30_000;
const MAX_STARTUP_FAILURES = 5;
const RESTART_DELAY_MS = 1_000;
const STOP_GRACE_MS = 10_000;

const log = (message) => process.stdout.write(`[supervisor] ${message}\n`);

// Makes an account's runtime directory: owned by the account and closed to
// every other. Called at every launch, since a new container starts without
// it. Throws when the directory cannot be made.
function ensureRuntimeDir(uid) {
  const dir = `${RUNTIME_ROOT}/${uid}`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chownSync(dir, uid, uid);
  chmodSync(dir, 0o700);
  return dir;
}

function programsFromEnv() {
  const users = JSON.parse(process.env.DESK_USERS_JSON ?? '{ "users": [] }');
  const passwords = JSON.parse(process.env.DESK_OPENCODE_PASSWORDS ?? "{}");
  const list = [
    {
      name: "desk",
      critical: true,
      command: "setpriv",
      args: [
        "--reuid=1000",
        "--regid=1000",
        "--init-groups",
        "--inh-caps=-all",
        "--",
        "node",
        `${APP}/backend/dist/main.js`,
      ],
      // Secrets travel in the child's environment, never in argv: /proc/<pid>/cmdline
      // is readable by every account in the container. setpriv inherits and passes
      // this environment through to the program it execs.
      env: {
        HOME: "/home/desk",
        DESK_CONFIG: process.env.DESK_CONFIG ?? "/etc/opencode-desk/config.json",
        DESK_OPENCODE_PASSWORDS: JSON.stringify(passwords),
        DESK_LOG_LEVEL: process.env.DESK_LOG_LEVEL ?? "info",
        // The image sets this ENV; the explicit env list below means it must be
        // forwarded or the backend serves no UI.
        DESK_STATIC_DIR: process.env.DESK_STATIC_DIR ?? `${APP}/frontend/dist`,
      },
    },
  ];
  for (const user of users.users) {
    const password = passwords[user.id];
    if (!password) {
      log(`no control password for user ${user.id}; its OpenCode server is not started`);
      continue;
    }
    const home = `/home/user-${user.id}`;
    const runtimeDir = `${RUNTIME_ROOT}/${user.uid}`;
    const url = new URL(user.opencodeUrl);
    const port = url.port || "80";
    list.push({
      name: `opencode-${user.id}`,
      critical: false,
      runtimeUid: user.uid,
      command: "setpriv",
      args: [
        `--reuid=${user.uid}`,
        `--regid=${user.uid}`,
        "--init-groups",
        "--inh-caps=-all",
        "--",
        "sh",
        "-c",
        `umask 002 && exec opencode serve --hostname 127.0.0.1 --port ${port}`,
      ],
      // The control password lives here, in the child's environment, so it
      // never appears in a /proc/<pid>/cmdline.
      env: {
        HOME: home,
        XDG_CONFIG_HOME: `${home}/.config`,
        XDG_DATA_HOME: `${home}/.local/share`,
        XDG_STATE_HOME: `${home}/.local/state`,
        XDG_CACHE_HOME: `${home}/.cache`,
        XDG_RUNTIME_DIR: runtimeDir,
        TMPDIR: runtimeDir,
        OPENCODE_PASSWORD: password,
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        // Every non-interactive bash the agent runs sources this file, which
        // puts the account's nvm and pyenv on PATH (deploy.md §3.2).
        BASH_ENV: `${APP}/docker/shell-env.sh`,
      },
      // Provider credentials and model variables for this server arrive
      // through this file in the user's own home, over the image's
      // runtime.env; read at every launch.
      envFile: `${home}/.config/opencode/opencode-env`,
    });
  }
  return list;
}

// One line for an invalid env file, naming the file and the line number and
// never the line itself.
function envFileError(file, error) {
  const where = `line ${error.line}`;
  return error.kind === "name"
    ? `${file} ${where} has an invalid variable name`
    : `${file} ${where} is not KEY=VALUE`;
}

class Supervisor {
  constructor() {
    this.programs = programsFromEnv();
    this.states = new Map();
    this.stopping = false;
  }

  start() {
    for (const program of this.programs) {
      this.states.set(program.name, {
        startupFailures: 0,
        failed: false,
        child: null,
        startedAt: 0,
        timer: null,
      });
      this.#launch(program);
    }
    process.on("SIGTERM", () => this.shutdown());
    process.on("SIGINT", () => this.shutdown());
  }

  #launch(program) {
    const state = this.states.get(program.name);
    if (this.stopping || state.failed) return;
    state.timer = null;
    state.startedAt = Date.now();
    // The runtime directory comes first: the environment below names it.
    if (program.runtimeUid !== undefined) {
      try {
        ensureRuntimeDir(program.runtimeUid);
      } catch (error) {
        this.#onExit(program, null, null, `cannot prepare the runtime directory: ${error.message}`);
        return;
      }
    }
    // The child's environment: the supervisor's own variables, then the env
    // files under them, the image's runtime.env first and the user's
    // opencode-env over it. Both are read at every launch, so a change
    // applies at that server's next launch.
    let env = {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      LANG: "C.UTF-8",
      ...program.env,
    };
    let secrets = [];
    if (program.envFile) {
      // Two layers, lowest precedence first: the image's runtime.env, then
      // the user's opencode-env over it; the supervisor's own variables win
      // over both. A missing file is the ordinary case; any other read
      // failure or a malformed line counts as a startup failure of this
      // program, in the image as elsewhere.
      const layers = [];
      for (const file of [IMAGE_ENV_FILE, program.envFile]) {
        let text;
        try {
          text = readFileSync(file, "utf8");
        } catch (error) {
          if (error.code !== "ENOENT") {
            this.#onExit(program, null, null, `cannot read ${file}: ${error.message}`);
            return;
          }
          text = "";
        }
        const parsed = parseEnvFile(text);
        if (parsed.error) {
          this.#onExit(program, null, null, envFileError(file, parsed.error));
          return;
        }
        layers.push({ file, entries: parsed.entries });
      }
      const merged = layerEnv(env, layers);
      for (const { file, name } of merged.reserved)
        log(`${file} sets ${name}; the supervisor's own value wins`);
      env = merged.env;
      secrets = credentialValues(layers.flatMap((layer) => layer.entries));
    }
    log(`starting ${program.name}`);
    const child = spawn(program.command, program.args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    state.child = child;
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => {
        const out = stream === child.stdout ? process.stdout : process.stderr;
        out.write(`[${program.name}] ${redactLine(line, secrets)}\n`);
      });
    }
    // A spawn error (for example a missing setpriv) never fires "exit"; count
    // it as an instant exit so the program goes through the startup-failure
    // path instead of staying silently dead. The guard keeps "error" + "exit"
    // from counting one death twice.
    child.on("error", (error) => {
      if (state.child !== child) return;
      log(`${program.name} could not be started: ${error.message}`);
      this.#onExit(program, null, null, error.message);
    });
    child.on("exit", (code, signal) => {
      if (state.child !== child) return;
      this.#onExit(program, code, signal);
    });
  }

  #onExit(program, code, signal, errorNote) {
    const state = this.states.get(program.name);
    state.child = null;
    if (this.stopping) return;
    const withinStartupWindow = Date.now() - state.startedAt < STARTUP_WINDOW_MS;
    if (withinStartupWindow) state.startupFailures += 1;
    else state.startupFailures = 0;
    const reason = errorNote ?? (signal ? `signal ${signal}` : `code ${code ?? "?"}`);
    if (state.startupFailures >= MAX_STARTUP_FAILURES) {
      state.failed = true;
      log(
        `${program.name} failed ${state.startupFailures} times within ${STARTUP_WINDOW_MS / 1000}s of starting; giving up (${reason})`,
      );
      if (program.critical) process.exit(1);
      return;
    }
    if (withinStartupWindow) {
      log(
        `${program.name} exited during startup (${reason}); attempt ${state.startupFailures} of ${MAX_STARTUP_FAILURES}`,
      );
    } else {
      log(`${program.name} exited (${reason}); restarting`);
    }
    state.timer = setTimeout(() => this.#launch(program), RESTART_DELAY_MS);
  }

  shutdown() {
    if (this.stopping) return;
    this.stopping = true;
    log("stopping");
    for (const state of this.states.values()) {
      if (state.timer) clearTimeout(state.timer);
      state.child?.kill("SIGTERM");
    }
    const deadline = Date.now() + STOP_GRACE_MS;
    const tick = () => {
      const alive = [...this.states.values()].filter(
        (state) => state.child && state.child.exitCode === null,
      );
      if (alive.length === 0) {
        log("stopped");
        process.exit(0);
      }
      if (Date.now() > deadline) {
        for (const state of alive) state.child?.kill("SIGKILL");
      }
      setTimeout(tick, 200);
    };
    tick();
  }
}

new Supervisor().start();
