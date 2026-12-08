import { describe, expect, it } from "vitest";
import { corpora } from "@dimelo/corpus";
import { bandStats, rankBands, schedule } from "../src/schedule.js";
import { foldSchedules, type SchedFact } from "../src/spacing.js";
import { DAY, fact, fakeCorpus, T0, w } from "./helpers.js";

const corpus = fakeCorpus(1000);
const kinds = (cards: { kind: string }[]) => cards.reduce<Record<string, number>>((m, c) => ({ ...m, [c.kind]: (m[c.kind] ?? 0) + 1 }), {});

describe("schedule: an empty ledger", () => {
  const plan = schedule(corpus, [], T0);

  it("fills a 20-card deck, mostly probes, with no duplicates", () => {
    expect(plan.cards).toHaveLength(20);
    expect(new Set(plan.cards.map((c) => c.itemId)).size).toBe(20);
    expect(plan.mix.quotas).toEqual({ review: 0, learn: 0, grammar: 2, probe: 18 }); // 12 probes + 6 spare slots nothing else wanted
  });

  it("spreads probes across rank bands instead of starting at word #1", () => {
    const bands = new Set(plan.cards.filter((c) => c.kind === "probe").map((c) => (c.why as { band: { from: number } }).band.from));
    expect(bands.size).toBeGreaterThanOrEqual(4);
  });

  it("bisects: the first probe in an untouched band is its middle word", () => {
    const first = plan.cards.find((c) => c.why.kind === "probe" && c.why.band.from === 65)!;
    expect(first.why).toMatchObject({ gap: { from: 65, to: 128 }, rank: 96 });
  });

  it("offers only grammar with no prerequisites", () => {
    expect(plan.cards.filter((c) => c.kind === "grammar").map((c) => c.itemId).sort()).toEqual(["es:gram:a", "es:gram:d"]);
  });

  it("is deterministic", () => {
    expect(schedule(corpus, [], T0)).toEqual(plan);
  });
});

describe("schedule: with history", () => {
  it("reviews what's due, not what isn't", () => {
    const facts = [fact(w(1), true, T0 - 10 * DAY), fact(w(2), true, T0 - DAY)]; // due at -6d and +3d
    const plan = schedule(corpus, facts, T0);
    const reviews = plan.cards.filter((c) => c.kind === "review").map((c) => c.itemId);
    expect(reviews).toEqual([w(1)]);
    expect(plan.cards[0].itemId).toBe(w(1)); // opens with an easy win
    expect(plan.cards.some((c) => c.itemId === w(2))).toBe(false);
  });

  it("learns missed words most-frequent first", () => {
    const facts = [fact(w(500), false, T0 - 60_000), fact(w(20), false, T0 - 50_000), fact(w(900), false, T0 - 40_000)];
    const learn = schedule(corpus, facts, T0).cards.filter((c) => c.kind === "learn").map((c) => c.itemId);
    expect(learn).toEqual([w(20), w(500), w(900)]);
  });

  it("gates grammar on prerequisites, vocab ones included", () => {
    let facts: SchedFact[] = [fact("es:gram:a", true, T0 - 2 * DAY)];
    let ids = schedule(corpus, facts, T0).cards.map((c) => c.itemId);
    expect(ids).toContain("es:gram:b");
    expect(ids).not.toContain("es:gram:c");
    facts = [...facts, fact("es:gram:b", true, T0 - DAY), fact(w(1), true, T0 - DAY)];
    ids = schedule(corpus, facts, T0).cards.map((c) => c.itemId);
    expect(ids).toContain("es:gram:c");
  });

  it("boosts the grammar point behind a recurring mistake", () => {
    const facts = [1, 2, 3].map((i) => fact(w(i * 7), false, T0 - i * 1000, { errorTags: ["es:gender:noun"] }));
    const plan = schedule(corpus, facts, T0, { size: 20 });
    expect(plan.recurringTags).toEqual(["es:gender:noun"]);
    const gram = plan.cards.filter((c) => c.kind === "grammar");
    expect(gram[0]).toMatchObject({ itemId: "es:gram:d", why: { boostedBy: ["es:gender:noun"] } });
  });

  it("replays: facts after `now` are ignored, so any past deck can be rebuilt", () => {
    const facts = [fact(w(1), true, T0 - DAY), fact(w(3), false, T0 + DAY)];
    expect(schedule(corpus, facts, T0)).toEqual(schedule(corpus, facts.slice(0, 1), T0));
  });

  it("never repeats an item, and honours exclude", () => {
    const plan = schedule(corpus, [], T0, { exclude: new Set([w(96)]) });
    expect(plan.cards.map((c) => c.itemId)).not.toContain(w(96));
  });

  it("uses the word-map estimate when given one", () => {
    const plan = schedule(corpus, [], T0, { pKnown: (r) => (r < 200 ? 0.99 : 0.5) });
    expect(plan.bands[0]).toMatchObject({ pSource: "estimate", pKnown: 0.99 });
    const probes = plan.cards.filter((c) => c.kind === "probe");
    expect(probes.some((c) => c.why.kind === "probe" && c.why.band.from === 1)).toBe(false);
  });
});

describe("schedule: the map fills like swiss cheese", () => {
  // A simulated learner who knows every word up to rank 300 and none past it.
  // Each day: one 20-card deck, answer truthfully, and ignore everything but probes.
  it("finds the boundary and probes it most, thins what's known, still samples past it", () => {
    const facts: SchedFact[] = [];
    for (let day = 0; day < 15; day++) {
      const now = T0 + day * DAY;
      const plan = schedule(corpus, facts, now);
      plan.cards.forEach((c, i) => {
        const rank = Number(/w(\d+)/.exec(c.itemId)?.[1] ?? 0);
        const known = c.itemId.startsWith("es:gram") || rank <= 300 || c.kind !== "probe";
        facts.push(fact(c.itemId, known, now + i * 60_000));
      });
    }
    const bands = bandStats(corpus, foldSchedules(facts));
    const share = bands.map((b) => b.seen / b.size);
    const boundary = bands.findIndex((b) => b.from <= 300 && b.to >= 300); // 257-512
    const seen = bands.map((b) => b.seen);
    expect(seen[boundary]).toBe(Math.max(...seen)); // the boundary gets the most probes
    // 0.06, not 0.05, since probing follows the latent estimate: it treats a right answer as
    // strong but not certain evidence, so the band just inside the boundary (129-256) is
    // thinned a day or two later (32% vs 37% of it seen after 15 days).
    expect(share[boundary]).toBeGreaterThanOrEqual(Math.max(...share) - 0.06);
    expect(share[0]).toBeLessThan(0.1); // clearly known: thinned
    expect(share.at(-1)!).toBeGreaterThan(0.02); // far past the boundary: still sampled
    expect(bands[0].pKnown).toBeGreaterThan(0.9);
    expect(bands.at(-1)!.pKnown).toBeLessThan(0.2);
  });
});

describe("schedule: the real Spanish corpus", () => {
  it("builds a valid deck quickly", () => {
    const es = corpora.es;
    const start = performance.now();
    const plan = schedule(es, [], T0);
    expect(performance.now() - start).toBeLessThan(500);
    expect(plan.cards).toHaveLength(20);
    expect(rankBands(8000)).toHaveLength(8);
    const ids = new Set([...es.vocab, ...es.grammar].map((i) => i.id));
    for (const c of plan.cards) expect(ids.has(c.itemId)).toBe(true);
  });
});
