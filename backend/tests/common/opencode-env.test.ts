// The pure helpers behind the per-user OpenCode env file; the supervisor
// applies them at every launch of a user's server. See
// docker/opencode-env.mjs and deploy.md §3.
import { describe, expect, it } from "vitest";
import {
  credentialValues,
  layerEnv,
  parseEnvFile,
  RESERVED_NAMES,
  redactLine,
} from "../../../docker/opencode-env.mjs";

describe("parseEnvFile", () => {
  it("parses one KEY=VALUE per line", () => {
    expect(parseEnvFile("A=1\nB=two")).toEqual({
      entries: [
        { name: "A", value: "1" },
        { name: "B", value: "two" },
      ],
      error: null,
    });
  });

  it("ignores blank lines and # comments, wherever they sit", () => {
    expect(parseEnvFile("\n   \n# a comment\n  # indented\nA=1\n")).toEqual({
      entries: [{ name: "A", value: "1" }],
      error: null,
    });
  });

  it("strips an optional leading export", () => {
    expect(parseEnvFile("export A=1\nexport B=2")).toEqual({
      entries: [
        { name: "A", value: "1" },
        { name: "B", value: "2" },
      ],
      error: null,
    });
  });

  it("strips matching surrounding quotes but keeps inner spacing", () => {
    expect(parseEnvFile(`A="two words"\nB='it's'\nC="dangled\nD="`)).toEqual({
      entries: [
        { name: "A", value: "two words" },
        { name: "B", value: "it's" },
        { name: "C", value: '"dangled' },
        { name: "D", value: '"' },
      ],
      error: null,
    });
  });

  it("never expands values", () => {
    // "$" + "{X}" builds the brace form without tripping noTemplateCurlyInString.
    const braceForm = `$${"{X}"}`;
    expect(parseEnvFile(`A=$HOME\nB=\`whoami\`\nC=${braceForm}`)).toEqual({
      entries: [
        { name: "A", value: "$HOME" },
        { name: "B", value: "`whoami`" },
        { name: "C", value: braceForm },
      ],
      error: null,
    });
  });

  it("accepts an empty value and strips CRLF line endings", () => {
    expect(parseEnvFile("A=\r\nB=2\r\n")).toEqual({
      entries: [
        { name: "A", value: "" },
        { name: "B", value: "2" },
      ],
      error: null,
    });
  });

  it("reports the physical line of a line that is not an assignment", () => {
    expect(parseEnvFile("A=1\nno equals sign here\nB=2")).toEqual({
      entries: [],
      error: { line: 2, kind: "assignment" },
    });
    expect(parseEnvFile("# comment\n=VALUE")).toEqual({
      entries: [],
      error: { line: 2, kind: "assignment" },
    });
  });

  it("reports the physical line of an invalid variable name", () => {
    for (const bad of ["1KEY=X", "KEY-NAME=X", "KEY =X", "KEY NAME=X"]) {
      expect(parseEnvFile(`A=1\n${bad}`)).toEqual({
        entries: [],
        error: { line: 2, kind: "name" },
      });
    }
  });
});

describe("layerEnv", () => {
  const base = { HOME: "/home/user-02", OPENCODE_PASSWORD: "supervisor-value" };
  const image = "/opt/opencode-desk/docker/runtime.env";
  const user = "/home/user-02/.config/opencode/opencode-env";

  it("adds the image file's and the user file's entries to the supervisor's environment", () => {
    const { env, reserved } = layerEnv(base, [
      { file: image, entries: [{ name: "NODE_PATH", value: "/usr/local/lib/node_modules" }] },
      { file: user, entries: [{ name: "ZHIPU_API_KEY", value: "k" }] },
    ]);
    expect(env).toEqual({
      HOME: "/home/user-02",
      OPENCODE_PASSWORD: "supervisor-value",
      NODE_PATH: "/usr/local/lib/node_modules",
      ZHIPU_API_KEY: "k",
    });
    expect(reserved).toEqual([]);
  });

  it("lets the user's file override the image file's variable", () => {
    const { env } = layerEnv(base, [
      { file: image, entries: [{ name: "NODE_PATH", value: "image-value" }] },
      { file: user, entries: [{ name: "NODE_PATH", value: "user-value" }] },
    ]);
    expect(env.NODE_PATH).toBe("user-value");
  });

  it("keeps the supervisor's value over both files and reports each file's reserved attempt once", () => {
    const { env, reserved } = layerEnv(base, [
      {
        file: image,
        entries: [
          { name: "PATH", value: "/image" },
          { name: "PATH", value: "/image-again" },
          { name: "LANG", value: "C" },
        ],
      },
      {
        file: user,
        entries: [
          { name: "PATH", value: "/elsewhere" },
          { name: "OPENCODE_PASSWORD", value: "file-value" },
        ],
      },
    ]);
    expect(env).toEqual(base);
    expect(reserved).toEqual([
      { file: image, name: "PATH" },
      { file: image, name: "LANG" },
      { file: user, name: "PATH" },
      { file: user, name: "OPENCODE_PASSWORD" },
    ]);
  });

  it("takes the last value for a name one file repeats", () => {
    const { env } = layerEnv(base, [
      {
        file: user,
        entries: [
          { name: "A", value: "first" },
          { name: "A", value: "second" },
        ],
      },
    ]);
    expect(env.A).toBe("second");
  });

  it("knows the supervisor's own variables", () => {
    for (const name of [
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
    ])
      expect(RESERVED_NAMES).toContain(name);
  });

  it("keeps the account's runtime directory over both files and reports each attempt", () => {
    const { env, reserved } = layerEnv(
      { ...base, XDG_RUNTIME_DIR: "/run/user/1002", TMPDIR: "/run/user/1002" },
      [
        { file: image, entries: [{ name: "TMPDIR", value: "/tmp" }] },
        { file: user, entries: [{ name: "XDG_RUNTIME_DIR", value: "/elsewhere" }] },
      ],
    );
    expect(env.XDG_RUNTIME_DIR).toBe("/run/user/1002");
    expect(env.TMPDIR).toBe("/run/user/1002");
    expect(reserved).toEqual([
      { file: image, name: "TMPDIR" },
      { file: user, name: "XDG_RUNTIME_DIR" },
    ]);
  });
});

describe("credentialValues", () => {
  it("picks key, token, secret, and password names case-insensitively", () => {
    expect(
      credentialValues([
        { name: "ZHIPU_API_KEY", value: "long-key-value" },
        { name: "copilot_token", value: "long-token-value" },
        { name: "MY_SECRET", value: "long-secret-value" },
        { name: "OPENCODE_PASSWORD", value: "long-password" },
      ]),
    ).toEqual(["long-key-value", "long-token-value", "long-secret-value", "long-password"]);
  });

  it("skips short values, other names, and duplicates", () => {
    expect(
      credentialValues([
        { name: "API_KEY", value: "short" },
        { name: "OC_MAIN_MODEL", value: "long-but-not-a-credential" },
        { name: "A_KEY", value: "same-value-twice" },
        { name: "B_TOKEN", value: "same-value-twice" },
      ]),
    ).toEqual(["same-value-twice"]);
  });
});

describe("redactLine", () => {
  it("keeps the fixed KEY= patterns redacted", () => {
    expect(redactLine("pw=OPENCODE_PASSWORD=abc123 end")).toBe(
      "pw=OPENCODE_PASSWORD=[redacted] end",
    );
    expect(redactLine("map DESK_OPENCODE_PASSWORDS={...}")).toBe(
      "map DESK_OPENCODE_PASSWORDS=[redacted]",
    );
  });

  it("replaces a credential value anywhere in the line", () => {
    const line = "error: fetch failed for dummy-credential-not-real with retry 1";
    expect(redactLine(line, ["dummy-credential-not-real"])).toBe(
      "error: fetch failed for [redacted] with retry 1",
    );
  });

  it("matches values that carry regular-expression characters", () => {
    expect(redactLine("token vX.Y*Z(1) bad", ["vX.Y*Z(1)"])).toBe("token [redacted] bad");
  });

  it("leaves ordinary values untouched", () => {
    expect(redactLine("started with model opencode-go/deepseek-v4.1-flash", [])).toBe(
      "started with model opencode-go/deepseek-v4.1-flash",
    );
  });

  it("redacts several values in one line", () => {
    expect(redactLine("A key-one B key-two", ["key-one", "key-two"])).toBe(
      "A [redacted] B [redacted]",
    );
  });
});
