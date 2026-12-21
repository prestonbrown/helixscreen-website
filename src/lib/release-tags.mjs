// Release tag ordering, shared by the deploy's firmware staging and the /flash/ page.

/**
 * Orders release tags like `v1.2.0-beta.1`: negative when @p a is older than @p b,
 * zero when equal, positive when newer. A release sorts after its own prereleases,
 * and prerelease parts compare numerically where both are numbers (beta.10 > beta.9).
 */
export function compareTags(a, b) {
  const parse = (tag) => {
    const m = String(tag).match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
    if (!m) throw new Error(`not a release tag: ${JSON.stringify(tag)}`);
    return { core: m.slice(1, 4).map(Number), pre: m[4] ? m[4].split('.') : [] };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn && Number(p) !== Number(q)) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}
