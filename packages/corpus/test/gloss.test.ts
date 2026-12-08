import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { pickEnglish, stripBrackets } from "../src/gloss.js";
import type { Sense } from "../src/types.js";

const s = (gloss: string, ...qualifiers: string[]): Sense => ({ gloss, qualifiers });

describe("pickEnglish", () => {
  it("uses the first plain sense", () => assert.deepEqual(pickEnglish([s("house")]), ["house"]));
  it("skips senses that open with a narrowing parenthesis", () =>
    assert.deepEqual(pickEnglish([s("(of color) light, pale"), s("clear (easily understood)")]), ["clear"]));
  it("skips obsolete, vulgar and similar senses", () => {
    assert.deepEqual(pickEnglish([s("inheritance", "obsolete")]), []);
    assert.deepEqual(pickEnglish([s("shit", "vulgar"), s("mess")]), ["mess"]);
  });
  it("skips cross-references and heading senses", () => {
    assert.deepEqual(pickEnglish([s('plural of "casa"')]), []);
    assert.deepEqual(pickEnglish([s("Senses relating to literal movement."), s("to come")]), ["to come"]);
  });
  it("splits synonyms and drops grammar notes", () =>
    assert.deepEqual(pickEnglish([s("to talk; to speak; to communicate using words [+con (with), along with de]")]), [
      "to talk",
      "to speak",
      "to communicate using words",
    ]));
  it("drops inline usage notes and suffixes", () => {
    assert.deepEqual(pickEnglish([s("to go, can sometimes be translated with to come")]), ["to go"]);
    assert.deepEqual(pickEnglish([s("more, -er")]), ["more"]);
  });
  it("respects max", () => assert.deepEqual(pickEnglish([s("a; b; c; d")], 2), ["a", "b"]));
});

describe("stripBrackets", () => {
  it("removes nested parentheses and square-bracket notes", () =>
    assert.equal(stripBrackets("to hope [+direct object (for something)] (a lot)").trim(), "to hope"));
  it("removes an unbalanced trailing bracket", () => assert.equal(stripBrackets("to wait [+a que").trim(), "to wait"));
});
