import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { validateFact } from "../src/index.js";

const base = { itemId: "es:vocab:saber:verb", skill: "recall" };

describe("validateFact: AI-facing detail", () => {
  it("accepts a full fact: slot, UD features, a corpus item for confusedWith, confidence", () => {
    assert.equal(validateFact({ ...base, slot: 1, features: { Tense: "Pres", Person: "2" }, confusedWith: "es:vocab:conocer:verb", confidence: 0.8 }), null);
  });
  it("refuses a confusedWith that isn't a corpus item, or is the item itself", () => {
    assert.match(validateFact({ ...base, confusedWith: "es:vocab:nope:verb" })!, /confusedWith/);
    assert.match(validateFact({ ...base, confusedWith: base.itemId })!, /own item/);
  });
  it("refuses features that aren't UD-style string pairs", () => {
    assert.match(validateFact({ ...base, features: { tense: "Imp" } })!, /Universal Dependencies/);
    assert.match(validateFact({ ...base, features: { Tense: 3 as unknown as string } })!, /Universal Dependencies/);
    assert.equal(validateFact({ ...base, features: { "Number[psor]": "Sing" } }), null);
  });
  it("refuses a negative or fractional slot and a confidence outside 0..1", () => {
    assert.match(validateFact({ ...base, slot: -1 })!, /slot/);
    assert.match(validateFact({ ...base, slot: 1.5 })!, /slot/);
    assert.match(validateFact({ ...base, confidence: 1.2 })!, /confidence/);
  });
});
