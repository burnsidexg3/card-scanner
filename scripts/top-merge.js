// Classic Collection subsets ("30th-c" next to "30th", "cel25cc" next to "cel25") are sold as part of the main set, so the
// Top 10 shows them together: the subset's ranked cards are added to the main set's data/top file and the subset is marked
// `topIn: <main id>` in sets.json (the Top 10 menu hides it; All Sets still lists both, since they're numbered separately).
// Called at the end of scripts/build-top.js; also runs on its own: node scripts/top-merge.js
const fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, '..', 'data');

// The main set a subset belongs to: same release date, id = main id + "-c" / "cc" / "c".
function subsetParent(set, byId) {
  for (const suf of ['-c', 'cc', 'c']) {
    if (!set.id.endsWith(suf)) continue;
    const p = byId.get(set.id.slice(0, -suf.length));
    if (p && p.id !== set.id && p.releaseDate && p.releaseDate === set.releaseDate) return p;
  }
  return null;
}

function mergeSubsets(sets, dir = OUT) {
  const byId = new Map(sets.map(s => [s.id, s]));
  for (const s of sets) delete s.topIn;
  for (const p of sets) delete p.topWith;
  const merged = [];
  for (const s of sets) {
    const p = subsetParent(s, byId);
    if (!p) continue;
    const pf = path.join(dir, 'top', p.id + '.json'), cf = path.join(dir, 'top', s.id + '.json');
    let main, sub;
    try { main = JSON.parse(fs.readFileSync(pf, 'utf8')); sub = JSON.parse(fs.readFileSync(cf, 'utf8')); } catch (e) { continue; }
    // Each file keeps its own top cards (the app ranks the list itself), so the union holds the combined top cards.
    const have = new Set(main.cards.map(c => c.refs[0].id));
    for (const c of sub.cards) if (!have.has(c.refs[0].id)) { main.cards.push(c); have.add(c.refs[0].id); }
    main.count = (main.count || 0) + (main.with && main.with.includes(s.id) ? 0 : sub.count || 0);
    main.with = [...new Set([...(main.with || []), s.id])];
    fs.writeFileSync(pf, JSON.stringify(main));
    s.topIn = p.id;
    p.topWith = [...new Set([...(p.topWith || []), s.name])];
    merged.push(`${s.id} → ${p.id}`);
  }
  return merged;
}

module.exports = { subsetParent, mergeSubsets };

if (require.main === module) {
  const f = path.join(OUT, 'sets.json'), d = JSON.parse(fs.readFileSync(f, 'utf8'));
  console.log('Merged:', mergeSubsets(d.sets).join(', ') || 'none');
  fs.writeFileSync(f, JSON.stringify(d));
}
