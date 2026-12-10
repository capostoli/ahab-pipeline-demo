// Seeded random numbers. The same seed always gives the same synthetic world.

export function createRng(seed) {
  let state = seed >>> 0;

  // mulberry32
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const normal = () => {
    const u = Math.max(next(), 1e-12);
    const v = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

  const poisson = (lambda) => {
    if (lambda <= 0) return 0;
    if (lambda > 30) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal()));
    const limit = Math.exp(-lambda);
    let k = 0;
    let p = 1;
    do {
      k += 1;
      p *= next();
    } while (p > limit);
    return k - 1;
  };

  const HEX = '0123456789abcdef';

  return {
    next,
    normal,
    poisson,
    uniform: (lo = 0, hi = 1) => lo + (hi - lo) * next(),
    bernoulli: (p) => next() < p,
    exponential: (mean) => -mean * Math.log(1 - next()),
    /** Lognormal value with mean 1. */
    lognormalUnitMean: (sigma) => Math.exp(sigma * normal() - (sigma * sigma) / 2),
    pickWeighted: (items, weightOf) => {
      let total = 0;
      for (const item of items) total += weightOf(item);
      let target = next() * total;
      for (const item of items) {
        target -= weightOf(item);
        if (target <= 0) return item;
      }
      return items[items.length - 1];
    },
    hex: (length) => {
      let out = '';
      for (let i = 0; i < length; i += 1) out += HEX[Math.floor(next() * 16)];
      return out;
    },
  };
}

export const sigmoid = (x) => 1 / (1 + Math.exp(-x));
