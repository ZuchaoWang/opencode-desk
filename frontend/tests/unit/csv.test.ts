import { describe, expect, it } from "vitest";
import { parseCsv } from "../../src/utils/csv";

describe("parseCsv", () => {
  it("parses the brief's example with quoted fields and escaped quotes", () => {
    expect(parseCsv('a,b\n"x,y","q""q"\n')).toEqual([
      ["a", "b"],
      ["x,y", 'q"q'],
    ]);
  });

  it("splits rows on CRLF, LF, and CR", () => {
    expect(parseCsv("a,b\r\nc,d\ne,f\rg,h")).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
      ["g", "h"],
    ]);
  });

  it("keeps empty fields", () => {
    expect(parseCsv("a,,b\n,c")).toEqual([
      ["a", "", "b"],
      ["", "c"],
    ]);
  });

  it("keeps a trailing empty field", () => {
    expect(parseCsv("a,\n")).toEqual([["a", ""]]);
  });

  it("reads a newline inside a quoted field as content", () => {
    expect(parseCsv('"a\nb",c')).toEqual([["a\nb", "c"]]);
  });

  it("reads a separator inside a quoted field as content", () => {
    expect(parseCsv('"a,b",c')).toEqual([["a,b", "c"]]);
  });

  it("reads doubled quotes inside a quoted field as one quote", () => {
    expect(parseCsv('"he said ""hi""",x')).toEqual([['he said "hi"', "x"]]);
  });

  it("parses tab-separated values when asked", () => {
    expect(parseCsv("a\tb\nc\td", "\t")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("returns no rows for empty text", () => {
    expect(parseCsv("")).toEqual([]);
  });

  it("returns the row of a single field without a newline", () => {
    expect(parseCsv("only")).toEqual([["only"]]);
  });
});
