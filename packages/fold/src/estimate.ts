// How many words does the user know, counting the ones never tested?
//
// Four estimators, all pure and deterministic. latentEstimate (bottom of the file) is
// the default: it reads every answer on every tested word, right or wrong, at any
// mastery level. The other three see one bit per word (active or better, or not):
//
// 1. bandEstimate: the method from Taylor's own progress page. Split ranks into bands
//    of 500, take the known share in each band, shrink it toward neighboring bands when
//    the sample is small, apply it to the whole band. This is also how paper vocabulary
//    size tests (VST) score: sample per frequency band, multiply up.
// 2. logisticEstimate: fit P(known | rank) = sigmoid(a + b * ln(rank / pivot)) over all
//    tested words at once, with a weak prior, then add up the curve over the untested
//    words. A Rasch-style item model whose item difficulty is log frequency.
// 3. anchoredEstimate: bands pulled toward that curve (the previous default).
//
// packages/fold/scripts/compare-estimators.ts compares them on simulated learners, and
// docs/journey.md has the results.

export interface TestedWord {
  /** 1-based frequency rank in the corpus. */
  rank: number;
  known: boolean;
}

export interface Estimate {
  method: "logistic" | "bands" | "anchored" | "latent";
  /** Expected number of known words among ranks 1..total. */
  known: number;
  /** 90% interval. */
  low: number;
  high: number;
  /** Standard deviation behind the interval, before clamping to what's possible. */
  sd: number;
  /** Words tested so far, and how many of those are known. */
  tested: number;
  testedKnown: number;
  total: number;
}

export interface LogisticFit {
  /** Intercept: logit of P(known) at rank = pivot. */
  a: number;
  /** Slope per unit of ln(rank). Negative: rarer words are less likely known. */
  b: number;
  pivot: number;
  /** Posterior covariance of (a, b) from the Laplace approximation. */
  cov: [[number, number], [number, number]];
}

export interface LogisticEstimate extends Estimate {
  method: "logistic";
  fit: LogisticFit;
  /** Rank at which P(known) crosses 50%, clamped to [1, total]. */
  halfRank: number;
}

const Z90 = 1.6449;

const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

/**
 * Weakly informative prior. The intercept is vague (sd 2.5 on the logit scale at the
 * pivot rank). The slope is centred on -1.5 per unit of ln(rank), sd 1: roughly
 * "95% of the top 100 words, 10% of words near rank 8,000", the usual learner shape,
 * but wide enough that a few dozen answers override it. Without a prior the fit
 * diverges when every tested word is known, which is exactly what happens early on.
 */
export const DEFAULT_PRIOR = { a: { mean: 0, sd: 2.5 }, b: { mean: -1.5, sd: 1 } };

/**
 * The latent estimate's prior. Tighter on the intercept (sd 1.5, not 2.5): with a few
 * dozen words, all of them common and all right, a vague intercept let the curve fly up
 * and called a B1 learner C1 (6,500 words after a 25-word placement). Simulation agrees:
 * mean error 244 vs 250 words. Centred on half-rank = pivot unless a level says otherwise.
 */
export const LATENT_PRIOR = { a: { mean: 0, sd: 1.5 }, b: { mean: -1.5, sd: 1 } };

/**
 * A prior for a learner believed to know about `target` of the `total` words, e.g. the
 * middle of their placement level's band (2,250 for B1 = ranks 1,501-3,000). The
 * intercept's mean is solved so the prior curve adds up to `target`; its sd (default
 * 0.6, roughly "within a level") lets a few hundred answers move it anywhere.
 */
export function levelPrior(target: number, total: number, pivot = total / 4, sd = 0.6) {
  const b = LATENT_PRIOR.b;
  const count = (a: number) => {
    let n = 0;
    for (let r = 1; r <= total; r++) n += sigmoid(a + b.mean * Math.log(r / pivot));
    return n;
  };
  let lo = -15, hi = 15;
  for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (count(mid) < target) lo = mid; else hi = mid; }
  return { a: { mean: (lo + hi) / 2, sd }, b };
}

export interface LogisticOptions {
  total: number;
  /** Rank the intercept is measured at. Default total / 4 (2,000 of 8,000). */
  pivot?: number;
  prior?: typeof DEFAULT_PRIOR;
}

/** MAP fit by Newton's method. The log posterior is concave, so it converges from zero. */
export function fitLogistic(words: readonly TestedWord[], opts: LogisticOptions): LogisticFit {
  const pivot = opts.pivot ?? opts.total / 4;
  const prior = opts.prior ?? DEFAULT_PRIOR;
  const xs = words.map((w) => Math.log(w.rank / pivot));
  const pa = 1 / prior.a.sd ** 2, pb = 1 / prior.b.sd ** 2;
  // Log posterior, up to a constant. Used to damp Newton steps that overshoot.
  const logPost = (a: number, b: number) => {
    let lp = -0.5 * ((a - prior.a.mean) ** 2 * pa + (b - prior.b.mean) ** 2 * pb);
    for (let i = 0; i < words.length; i++) {
      const z = a + b * xs[i];
      // log sigmoid(z) or log sigmoid(-z), computed stably
      const s = words[i].known ? z : -z;
      lp += s >= 0 ? -Math.log1p(Math.exp(-s)) : s - Math.log1p(Math.exp(s));
    }
    return lp;
  };
  let a = prior.a.mean, b = prior.b.mean;
  let haa = 0, hab = 0, hbb = 0;
  let current = logPost(a, b);
  for (let iter = 0; iter < 100; iter++) {
    let ga = -(a - prior.a.mean) * pa, gb = -(b - prior.b.mean) * pb;
    haa = pa; hab = 0; hbb = pb; // negative Hessian
    for (let i = 0; i < words.length; i++) {
      const x = xs[i], p = sigmoid(a + b * x), y = words[i].known ? 1 : 0, w = p * (1 - p);
      ga += y - p; gb += (y - p) * x;
      haa += w; hab += w * x; hbb += w * x * x;
    }
    const det = haa * hbb - hab * hab;
    let da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det;
    // Plain Newton can overshoot when the data sit far from the pivot. Halve until the posterior rises.
    let next = logPost(a + da, b + db);
    for (let k = 0; k < 30 && !(next >= current); k++) { da /= 2; db /= 2; next = logPost(a + da, b + db); }
    a += da; b += db; current = next;
    if (Math.abs(da) + Math.abs(db) < 1e-10) break;
  }
  // Recompute the curvature at the optimum for the covariance.
  haa = pa; hab = 0; hbb = pb;
  for (let i = 0; i < words.length; i++) {
    const x = xs[i], p = sigmoid(a + b * x), w = p * (1 - p);
    haa += w; hab += w * x; hbb += w * x * x;
  }
  const det = haa * hbb - hab * hab;
  return { a, b, pivot, cov: [[hbb / det, -hab / det], [-hab / det, haa / det]] };
}

/** P(known) for a word of this rank under the fit. */
export function pKnown(fit: LogisticFit, rank: number): number {
  return sigmoid(fit.a + fit.b * Math.log(rank / fit.pivot));
}

function check(words: readonly TestedWord[], total: number) {
  const seen = new Set<number>();
  for (const w of words) {
    if (!Number.isInteger(w.rank) || w.rank < 1 || w.rank > total) throw new RangeError(`rank ${w.rank} outside 1..${total}`);
    if (seen.has(w.rank)) throw new RangeError(`rank ${w.rank} listed twice`);
    seen.add(w.rank);
  }
  return seen;
}

/**
 * Known words = tested words that are known (counted exactly) + the curve summed over
 * untested ranks. The interval combines uncertainty in the curve (delta method on the
 * Laplace covariance) with the coin-flip spread of the untested words themselves.
 * Returns null when nothing has been tested: then there is only the prior to report.
 */
export function logisticEstimate(words: readonly TestedWord[], opts: LogisticOptions): LogisticEstimate | null {
  if (words.length === 0) return null;
  const { total } = opts;
  const tested = check(words, total);
  const fit = fitLogistic(words, opts);
  const testedKnown = words.filter((w) => w.known).length;
  let mean = testedKnown, bern = 0, ga = 0, gb = 0;
  for (let r = 1; r <= total; r++) {
    if (tested.has(r)) continue;
    const x = Math.log(r / fit.pivot), p = sigmoid(fit.a + fit.b * x), w = p * (1 - p);
    mean += p; bern += w; ga += w; gb += w * x;
  }
  const [[caa, cab], [, cbb]] = fit.cov;
  const sd = Math.sqrt(ga * ga * caa + 2 * ga * gb * cab + gb * gb * cbb + bern);
  const maxKnown = total - (words.length - testedKnown);
  const halfRank = fit.b < 0 ? Math.min(total, Math.max(1, fit.pivot * Math.exp(-fit.a / fit.b))) : fit.a >= 0 ? total : 1;
  return {
    method: "logistic", fit, halfRank,
    known: mean, sd,
    low: Math.max(testedKnown, mean - Z90 * sd),
    high: Math.min(maxKnown, mean + Z90 * sd),
    tested: words.length, testedKnown, total,
  };
}

export interface BandOptions {
  total: number;
  bandSize?: number;
  /** Pseudo-observations pulling each band toward its neighbors. */
  priorStrength?: number;
}

export interface BandRow {
  from: number;
  to: number;
  tested: number;
  known: number;
  /** Smoothed known share used for the band, 0..1. */
  share: number;
}

/**
 * Taylor's original band method, generalised to any corpus size. Each band's share is
 * (known + k * prior) / (tested + k), where prior is the mean raw share of the band and
 * its two neighbors, or the nearest tested band's share times 0.8 when none of those has
 * data. The whole band (tested words included) gets that share.
 */
export function bandEstimate(words: readonly TestedWord[], opts: BandOptions): (Estimate & { method: "bands"; bands: BandRow[] }) | null {
  if (words.length === 0) return null;
  const { total } = opts;
  check(words, total);
  const size = opts.bandSize ?? 500, k = opts.priorStrength ?? 4;
  const nb = Math.ceil(total / size);
  const T = new Array<number>(nb).fill(0), K = new Array<number>(nb).fill(0);
  for (const w of words) {
    const i = Math.floor((w.rank - 1) / size);
    T[i]++; if (w.known) K[i]++;
  }
  const raw = T.map((t, i) => (t ? K[i] / t : null));
  let est = 0, variance = 0;
  const bands: BandRow[] = [];
  for (let i = 0; i < nb; i++) {
    const width = Math.min(size, total - i * size);
    const near = [i - 1, i, i + 1].filter((j) => j >= 0 && j < nb && raw[j] !== null).map((j) => raw[j]!);
    let prior: number | null = near.length ? near.reduce((s, v) => s + v, 0) / near.length : null;
    for (let d = 1; prior === null && d < nb; d++) {
      const j = [i - d, i + d].find((j) => j >= 0 && j < nb && raw[j] !== null);
      if (j !== undefined) prior = raw[j]! * 0.8;
    }
    const p = (K[i] + k * (prior ?? 0)) / (T[i] + k);
    est += p * width;
    variance += (p * (1 - p)) / (T[i] + k) * width * width;
    bands.push({ from: i * size + 1, to: i * size + width, tested: T[i], known: K[i], share: p });
  }
  const sd = Math.sqrt(variance), testedKnown = K.reduce((s, v) => s + v, 0);
  return {
    method: "bands", bands, known: est, sd,
    low: Math.max(0, est - Z90 * sd), high: Math.min(total, est + Z90 * sd),
    tested: words.length, testedKnown, total,
  };
}

/** Observed known share per band, for plotting next to the fitted curve. */
export function observedBands(words: readonly TestedWord[], total: number, bandSize = 500) {
  return bandEstimate(words, { total, bandSize, priorStrength: 0 })?.bands.map(({ from, to, tested, known }) => ({ from, to, tested, known })) ?? [];
}

export interface AnchoredEstimate extends Estimate {
  method: "anchored";
  fit: LogisticFit;
  halfRank: number;
  bands: (BandRow & { curve: number })[];
}

/**
 * The default: bands anchored to the curve. Each band's share is
 * (known + k * curve) / (tested + k), where curve is the fitted P(known) averaged over
 * the band. With few answers in a band the curve decides (it pools every answer at
 * every rank); with many, the band's own answers do, so a learner whose real shape
 * isn't a smooth S (a plateau of cognates, a sharp cliff) is still estimated well.
 * Tested words count exactly; the share applies to untested words only.
 *
 * On simulated learners this matched or beat both parents in every case we tried
 * (test/estimate.test.ts, docs/journey.md). The 90% interval adds three parts: the
 * band samples, the curve's uncertainty (delta method, correlated across bands) and
 * the coin-flip spread of the untested words, and is never narrower than the curve's own.
 */
export function anchoredEstimate(words: readonly TestedWord[], opts: LogisticOptions & { bandSize?: number; priorStrength?: number }): AnchoredEstimate | null {
  const lg = logisticEstimate(words, opts);
  if (!lg) return null;
  const { total } = opts, { fit } = lg;
  const size = opts.bandSize ?? 500, k = opts.priorStrength ?? 4;
  const known = new Map(words.map((w) => [w.rank, w.known]));
  let mean = 0, sampleVar = 0, bern = 0, ga = 0, gb = 0;
  const bands: AnchoredEstimate["bands"] = [];
  for (let from = 1; from <= total; from += size) {
    const to = Math.min(total, from + size - 1), width = to - from + 1;
    let T = 0, K = 0, curve = 0, da = 0, db = 0;
    for (let r = from; r <= to; r++) {
      const x = Math.log(r / fit.pivot), p = sigmoid(fit.a + fit.b * x);
      curve += p; da += p * (1 - p); db += p * (1 - p) * x;
      const y = known.get(r);
      if (y !== undefined) { T++; if (y) K++; }
    }
    curve /= width; da /= width; db /= width;
    const share = (K + k * curve) / (T + k), untested = width - T;
    mean += K + share * untested;
    bern += share * (1 - share) * untested;
    if (T > 0) {
      const raw = Math.min(Math.max(K / T, 0.5 / T), 1 - 0.5 / T); // keep 0/T and T/T from claiming zero variance
      sampleVar += (untested * T / (T + k)) ** 2 * raw * (1 - raw) / T;
    }
    const wCurve = (untested * k) / (T + k);
    ga += wCurve * da; gb += wCurve * db;
    bands.push({ from, to, tested: T, known: K, share, curve });
  }
  const [[caa, cab], [, cbb]] = fit.cov;
  // Never claim more certainty than the curve alone: the band terms alone ran a little
  // narrow in simulation (76-90% coverage for a nominal 90%); taking the larger sd fixes that.
  const sd = Math.max(lg.sd, Math.sqrt(sampleVar + ga * ga * caa + 2 * ga * gb * cab + gb * gb * cbb + bern));
  const maxKnown = total - (lg.tested - lg.testedKnown);
  return {
    method: "anchored", fit, halfRank: lg.halfRank, bands,
    known: mean, sd,
    low: Math.max(lg.testedKnown, mean - Z90 * sd),
    high: Math.min(maxKnown, mean + Z90 * sd),
    tested: lg.tested, testedKnown: lg.testedKnown, total,
  };
}

// ---------------------------------------------------------------------------------------
// The latent-knowledge estimate: every answer, at every level, right or wrong.
//
// The estimators above see one bit per word: active or better, or not. That throws away
// most of what the ledger says. A word answered right five times and a word guessed
// right once both read "known"; a word missed once after four right answers reads
// "unknown". Here each word is either known or not (hidden), and answers are noisy
// evidence about it: a known word is answered right with probability 1 - slip, an
// unknown one with probability guess. That is the slip/guess item model from cognitive
// diagnosis (DINA). Whether a word is known follows the same curve as before,
// P(known | rank) = sigmoid(a + b * ln(rank / pivot)), with the same prior.
//
// Fit by EM. E step: for each tested word, q = P(known | its answers, its rank). M step:
// refit the curve to those soft labels, then slip and guess as weighted shares with Beta
// priors, so one answer per word still works (the priors carry it). Estimate = sum of q over tested words + the curve
// over untested ones. The interval comes from a Laplace approximation (numeric
// curvature of the log posterior) and the delta method. docs/journey.md has the
// comparison by simulation that picked this over the band and logistic estimators.
// ---------------------------------------------------------------------------------------

export interface AnsweredWord {
  /** 1-based frequency rank in the corpus. */
  rank: number;
  /** Graded answers on this word, and how many were right. */
  attempts: number;
  correct: number;
}

export interface LatentOptions extends LogisticOptions {
  /** Beta priors on the answer noise. Defaults: slip ~ Beta(4, 40) (mode 7%), guess ~ Beta(4, 24) (mode 12%), each worth ~40 answers, so a handful of answers can't talk the model into "every miss was a slip". */
  slipPrior?: [number, number];
  guessPrior?: [number, number];
  /**
   * Hold slip and guess at their prior modes instead of learning them from the answers.
   * Learning them did better in simulation (it copes with a lenient or harsh grader).
   * One side effect: extra misses on words you otherwise get right raise the slip rate,
   * which makes misses elsewhere slightly less damning.
   */
  fixedNoise?: boolean;
  bandSize?: number;
}

export interface LatentBand {
  from: number;
  to: number;
  tested: number;
  /** Tested words by what the answers say: P(known) at least 0.5, below it, and the sum of P(known). */
  known: number;
  missed: number;
  expectedKnown: number;
  /** Mean of the fitted curve over the band: the share assumed for its untested words. */
  curve: number;
}

export interface LatentEstimate extends Estimate {
  method: "latent";
  fit: LogisticFit;
  halfRank: number;
  slip: number;
  guess: number;
  /** P(known) per tested word, in input order. */
  posterior: number[];
  bands: LatentBand[];
}

export function latentEstimate(words: readonly AnsweredWord[], opts: LatentOptions): LatentEstimate | null {
  if (words.length === 0) return null;
  const { total } = opts;
  check(words.map((w) => ({ rank: w.rank, known: true })), total);
  for (const w of words) {
    if (!(Number.isInteger(w.attempts) && w.attempts >= 1 && Number.isInteger(w.correct) && w.correct >= 0 && w.correct <= w.attempts)) {
      throw new RangeError(`rank ${w.rank}: ${w.correct} right of ${w.attempts}`);
    }
  }
  const pivot = opts.pivot ?? total / 4;
  const prior = opts.prior ?? LATENT_PRIOR;
  const [sa, sb] = opts.slipPrior ?? [4, 40], [ga, gb] = opts.guessPrior ?? [4, 24];
  const pa = 1 / prior.a.sd ** 2, pb = 1 / prior.b.sd ** 2;
  const n = words.length;
  const xs = words.map((w) => Math.log(w.rank / pivot));

  let a = prior.a.mean, b = prior.b.mean;
  let slip = (sa - 1) / (sa + sb - 2), guess = (ga - 1) / (ga + gb - 2);
  const q = new Array<number>(n).fill(0.5);
  // log P(answers | known) - log P(answers | unknown)
  const lr = (i: number, s: number, g: number) =>
    words[i].correct * (Math.log(1 - s) - Math.log(g)) + (words[i].attempts - words[i].correct) * (Math.log(s) - Math.log(1 - g));

  for (let iter = 0; iter < 1000; iter++) {
    const prev = [a, b, slip, guess];
    // E step: P(known | answers, rank). Prior log-odds from the curve plus the answers' evidence.
    for (let i = 0; i < n; i++) q[i] = sigmoid(a + b * xs[i] + lr(i, slip, guess));
    // M step, curve: soft-label logistic regression with the prior.
    for (let k = 0; k < 20; k++) {
      let gA = -(a - prior.a.mean) * pa, gB = -(b - prior.b.mean) * pb, hAA = pa, hAB = 0, hBB = pb;
      for (let i = 0; i < n; i++) {
        const x = xs[i], p = sigmoid(a + b * x), w = p * (1 - p), r = q[i] - p;
        gA += r; gB += r * x; hAA += w; hAB += w * x; hBB += w * x * x;
      }
      const det = hAA * hBB - hAB * hAB, dA = (hBB * gA - hAB * gB) / det, dB = (hAA * gB - hAB * gA) / det;
      a += dA; b += dB;
      if (Math.abs(dA) + Math.abs(dB) < 1e-12) break;
    }
    // M step, rates: MAP under the Beta priors.
    let wrongK = 0, triesK = 0, rightU = 0, triesU = 0;
    for (let i = 0; i < n; i++) {
      const { attempts: t, correct: c } = words[i];
      wrongK += q[i] * (t - c); triesK += q[i] * t; rightU += (1 - q[i]) * c; triesU += (1 - q[i]) * t;
    }
    // Clamped so a known word is always answered right more often than an unknown one.
    if (!opts.fixedNoise) slip = Math.min(Math.max((wrongK + sa - 1) / (triesK + sa + sb - 2), 1e-4), 0.45);
    if (!opts.fixedNoise) guess = Math.min(Math.max((rightU + ga - 1) / (triesU + ga + gb - 2), 1e-4), 0.45);
    if ([a, b, slip, guess].reduce((d, v, j) => d + Math.abs(v - prev[j]), 0) < 1e-9) break;
  }

  // Laplace approximation: curvature of the log posterior in (a, b), slip and guess held
  // at their estimates. Per word, -d²/dz² log P(answers | z) = p(1-p) - q(1-q).
  let hAA = pa, hAB = 0, hBB = pb;
  for (let i = 0; i < n; i++) {
    const x = xs[i], p = sigmoid(a + b * x), w = Math.max(0, p * (1 - p) - q[i] * (1 - q[i]));
    hAA += w; hAB += w * x; hBB += w * x * x;
  }
  const det = hAA * hBB - hAB * hAB;
  const fit: LogisticFit = { a, b, pivot, cov: [[hBB / det, -hAB / det], [-hAB / det, hAA / det]] };

  // Known words = q over tested words + the curve over untested ones. Variance: the coin
  // flips of every word, plus the curve's uncertainty through every word it touches
  // (delta method: d q / d z = q(1-q) for tested words, p(1-p) for untested).
  const byRank = new Map(words.map((w, i) => [w.rank, i]));
  let mean = 0, bern = 0, gA = 0, gB = 0;
  for (let r = 1; r <= total; r++) {
    const i = byRank.get(r), x = Math.log(r / pivot);
    const v = i === undefined ? sigmoid(a + b * x) : q[i], dv = v * (1 - v);
    mean += v; bern += dv; gA += dv; gB += dv * x;
  }
  const [[caa, cab], [, cbb]] = fit.cov;
  const sd = Math.sqrt(bern + gA * gA * caa + 2 * gA * gB * cab + gB * gB * cbb);

  const size = opts.bandSize ?? 500;
  const bands: LatentBand[] = [];
  let testedKnown = 0;
  for (let from = 1; from <= total; from += size) {
    const to = Math.min(total, from + size - 1);
    const band: LatentBand = { from, to, tested: 0, known: 0, missed: 0, expectedKnown: 0, curve: 0 };
    for (let r = from; r <= to; r++) {
      band.curve += pKnown(fit, r);
      const i = byRank.get(r);
      if (i === undefined) continue;
      band.tested++; band.expectedKnown += q[i];
      if (q[i] >= 0.5) band.known++; else band.missed++;
    }
    band.curve /= to - from + 1;
    testedKnown += band.known;
    bands.push(band);
  }
  const halfRank = b < 0 ? Math.min(total, Math.max(1, pivot * Math.exp(-a / b))) : a >= 0 ? total : 1;
  return {
    method: "latent", fit, halfRank, slip, guess, posterior: [...q], bands,
    known: mean, sd,
    low: Math.max(0, mean - Z90 * sd),
    high: Math.min(total, mean + Z90 * sd),
    tested: n, testedKnown, total,
  };
}
