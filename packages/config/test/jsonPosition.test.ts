import { describe, expect, it } from "vitest";
import { jsonErrorOffset } from "../src/jsonPosition.js";

/** V8's own position for a syntax error, when its message gives one. */
function v8Position(text: string): number | undefined {
  try {
    JSON.parse(text);
  } catch (error) {
    const m = /position (\d+)/.exec((error as Error).message);
    return m ? Number(m[1]) : undefined;
  }
  throw new Error(`expected ${JSON.stringify(text)} to be invalid JSON`);
}

const VALID = [
  "{}",
  "[]",
  ' { "a" : [ 1 , -2.5e+3 , 0 , 0.0 , 1E-7 , true , false , null ] } ',
  '"\\" \\\\ \\/ \\b \\f \\n \\r \\t \\u00e9 é"',
  "\r\n{\r\n\t\"nested\": {\"deep\": [[[]]]}\r\n}\r\n",
  "0",
  "-0",
];

const INVALID = [
  '{"a":1,}',
  '{"a":1 "b":2}',
  "{ broken",
  '{"a": "x',
  '{"a":1}}',
  '{"a": 01}',
  '{"a": "tab\there"}',
  '{"a":1} x',
  "[1,]",
  "[1 2]",
  "[",
  "",
  " ",
  '{"a" 1}',
  '{"a":}',
  '{"a": 1.}',
  '{"a": 1e}',
  '{"a": -}',
  '{"a": "\\q"}',
  '{"a": "\\u12G4"}',
  '{"a": tru}',
  '{"a": nul',
  "{'a': 1}",
  '{"a": sk-or-123}',
  "﻿{}",
  '{"a": +1}',
  '{"a": .5}',
  '{"a": NaN}',
  '{"a": Infinity}',
  '{"a": undefined}',
  "// comment\n{}",
  '{"a": 1, // comment\n}',
];

describe("jsonErrorOffset", () => {
  it("finds nothing wrong in valid JSON", () => {
    for (const text of VALID) {
      expect(() => JSON.parse(text), text).not.toThrow();
      expect(jsonErrorOffset(text), text).toBeUndefined();
    }
  });

  it("agrees with V8 wherever V8 names a position", () => {
    let compared = 0;
    for (const text of INVALID) {
      const v8 = v8Position(text);
      const ours = jsonErrorOffset(text);
      expect(ours, JSON.stringify(text)).toBeTypeOf("number");
      if (v8 === undefined) continue;
      expect(ours, JSON.stringify(text)).toBe(v8);
      compared++;
    }
    // The comparison must not pass vacuously on a Node whose messages carry no positions.
    expect(compared).toBeGreaterThan(10);
  });

  it("points at the token V8 names but does not place", () => {
    expect(jsonErrorOffset('{"a": sk-or-123}')).toBe(6);
    expect(jsonErrorOffset("{'a': 1}")).toBe(1);
    expect(jsonErrorOffset('{"a": tru}')).toBe(9);
    expect(jsonErrorOffset("﻿{}")).toBe(0);
  });

  it("gives up quietly on nesting deeper than the stack", () => {
    expect(jsonErrorOffset("[".repeat(1_000_000))).toBeUndefined();
  });
});
