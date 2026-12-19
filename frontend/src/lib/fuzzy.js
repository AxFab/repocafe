// Small fuzzy matcher for the command palette: every query character must appear in order.
// Higher score = better. Consecutive runs, matches at word starts (after / - _ . or a space, or a
// camelCase hump) and a match at the very start score extra; gaps cost a little.

const BOUNDARY = /[\s/\-_.]/;

export function fuzzyScore(query, text) {
  const q = query.toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();

  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = t.indexOf(ch, ti);
    if (found === -1) return null;
    const atBoundary =
      found === 0 || BOUNDARY.test(text[found - 1]) || (text[found] !== t[found] && text[found - 1] === t[found - 1]);
    score += 1;
    if (found === prev + 1) score += 3;
    if (atBoundary) score += 4;
    if (found === 0) score += 2;
    score -= Math.min(found - ti, 5) * 0.2;
    prev = found;
    ti = found + 1;
  }
  return score - text.length * 0.01; // shorter wins ties
}

/** Best score of `query` over several fields of an item (earlier fields weigh more). */
export function bestScore(query, fields) {
  let best = null;
  fields.forEach((field, i) => {
    if (!field) return;
    const s = fuzzyScore(query, field);
    if (s === null) return;
    const weighted = s - i * 1.5;
    if (best === null || weighted > best) best = weighted;
  });
  return best;
}
