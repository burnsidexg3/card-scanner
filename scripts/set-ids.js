'use strict';
// TCGdex and pokemontcg.io name the same set differently (sv01 / sv1, me02.5 / me2pt5, sm7.5 / sm75, 30th-c / me55c).
// ptcgIdsFor(set) lists the pokemontcg.io ids a TCGdex set may have, using ptcg-sets.json (a frozen copy of pokemontcg.io's
// set list, [id, name]) to match by name as well. Used by the build scripts only.
const fs = require('fs'), path = require('path');
const ALIAS = { '30th': 'me55', '30th-c': 'me55c', fut2020: 'fut20' };
const normName = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
let names = null;
function ptcgSetNames() {
  if (!names) { try { names = JSON.parse(fs.readFileSync(path.join(__dirname, 'ptcg-sets.json'), 'utf8')); } catch (e) { names = []; } }
  return names;
}
function ptcgIdsFor(set) {
  const b = String(set.id || '').toLowerCase().replace(/([a-z])0+(\d)/g, '$1$2');
  const ids = new Set([set.id, b, b.replace(/\.5$/, 'pt5'), b.replace(/\.5$/, '5'), ALIAS[set.id]].filter(Boolean));
  for (const [id, nm] of ptcgSetNames()) if (normName(nm) === normName(set.name)) ids.add(id);
  return [...ids];
}
module.exports = { ptcgIdsFor, normName };
