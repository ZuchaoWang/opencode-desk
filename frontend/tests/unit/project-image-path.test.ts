import { describe, expect, it } from "vitest";
import { resolveProjectImagePath } from "../../src/utils/project-image-path";

describe("resolveProjectImagePath", () => {
  it("resolves a relative path against the project root without a folder", () => {
    expect(resolveProjectImagePath("picture.png")).toBe("picture.png");
    expect(resolveProjectImagePath("chart.png", "")).toBe("chart.png");
  });

  it("resolves a relative path against the given folder", () => {
    expect(resolveProjectImagePath("local.png", "notes")).toBe("notes/local.png");
    expect(resolveProjectImagePath("local.png", "notes/daily")).toBe("notes/daily/local.png");
  });

  it("treats a leading slash as the project root", () => {
    expect(resolveProjectImagePath("/picture.png", "notes")).toBe("picture.png");
    expect(resolveProjectImagePath("/notes/picture.png", "other/deep")).toBe("notes/picture.png");
  });

  it("applies dot and dot-dot segments without leaving the project", () => {
    expect(resolveProjectImagePath("./chart.png", "notes")).toBe("notes/chart.png");
    expect(resolveProjectImagePath("../picture.png", "notes")).toBe("picture.png");
    expect(resolveProjectImagePath("../picture.png", "notes/daily")).toBe("notes/picture.png");
    expect(resolveProjectImagePath("sub/../chart.png", "notes")).toBe("notes/chart.png");
  });

  it("refuses a path that leaves the project", () => {
    expect(resolveProjectImagePath("../picture.png")).toBeNull();
    expect(resolveProjectImagePath("../../picture.png", "notes")).toBeNull();
    expect(resolveProjectImagePath("/../picture.png")).toBeNull();
    expect(resolveProjectImagePath("..")).toBeNull();
  });

  it("drops a query string and a fragment", () => {
    expect(resolveProjectImagePath("chart.png?v=1")).toBe("chart.png");
    expect(resolveProjectImagePath("chart.png#top")).toBe("chart.png");
    expect(resolveProjectImagePath("chart.png?x=1#top", "notes")).toBe("notes/chart.png");
    expect(resolveProjectImagePath("?only=query")).toBeNull();
    expect(resolveProjectImagePath("#only-fragment")).toBeNull();
  });

  it("decodes percent-encoding", () => {
    expect(resolveProjectImagePath("my%20chart.png")).toBe("my chart.png");
    expect(resolveProjectImagePath("notes%2Fchart.png")).toBe("notes/chart.png");
    expect(resolveProjectImagePath("%2e%2e/picture.png", "notes")).toBe("picture.png");
    // An encoded `?` or `#` stays part of the file name.
    expect(resolveProjectImagePath("what%3F.png")).toBe("what?.png");
    expect(resolveProjectImagePath("sharp%23.png")).toBe("sharp#.png");
  });

  it("refuses a backslash, an empty source, and a protocol-relative source", () => {
    expect(resolveProjectImagePath("notes\\chart.png")).toBeNull();
    expect(resolveProjectImagePath("notes%5Cchart.png")).toBeNull();
    expect(resolveProjectImagePath("")).toBeNull();
    expect(resolveProjectImagePath("//example.com/chart.png")).toBeNull();
    expect(resolveProjectImagePath("%2F%2Fexample.com/chart.png")).toBeNull();
  });

  it("does not treat an absolute URL as a project path", () => {
    expect(resolveProjectImagePath("http://example.com/chart.png")).toBeNull();
    expect(resolveProjectImagePath("https://example.com/chart.png", "notes")).toBeNull();
    expect(resolveProjectImagePath("data:image/png;base64,AAAA")).toBeNull();
  });
});
