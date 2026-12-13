import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {cases, ids, corpusSha256} from './fixtures.mjs';

const dir = process.argv[2] ?? 'results/search-arena';
const load = name => JSON.parse(readFileSync(path.join(dir, name+'.json')));
const lexical = load('lexical'), meili = load('meili'), semantic = load('semantic'), update = load('update');
for (const fingerprint of [lexical.corpusSha256, meili.manifestSha256, semantic.corpusSha256, update.corpusSha256]) {
  assert.equal(fingerprint, corpusSha256);
}
assert.ok(update.ftsReopenVerified);
const runs = new Map();
for (const [name, run] of Object.entries(lexical.raw)) runs.set(name, run.rows);
for (const run of meili.results) runs.set('meili-'+run.matchingStrategy+(run.tagged?'-tagged':'-plain'),run.rows);
for (const [name, rows] of Object.entries(semantic.results)) runs.set(name,rows);
assert.equal(runs.size,12);
for (const [name, rows] of runs) {
  assert.equal(rows.length,cases.length);
  const counts = {known1:0, known5:0, new1:0, new5:0, zh5:0, en5:0, negativeNonempty:0};
  rows.forEach((row,i) => {
    const expected = cases[i];
    assert.equal(row.query,expected.query);
    assert.deepEqual(row.gold,expected.gold);
    const hits = row.candidates ?? row.top5;
    assert.ok(hits.length<=5 && new Set(hits).size===hits.length && hits.every(uri=>ids.has(uri)));
    const rank = hits.findIndex(uri => expected.gold.includes(uri))+1;
    assert.equal(row.rank,rank || null);
    if (!expected.gold.length) counts.negativeNonempty += Number(hits.length>0);
    else {
      const category = expected.group==='transfer'?'new':'known';
      counts[category+'1'] += Number(rank===1);
      counts[category+'5'] += Number(rank>0);
      if (category==='new' && rank) counts[/\p{Script=Han}/u.test(row.query)?'zh5':'en5']++;
    }
    if (name.startsWith('hybrid-')) {
      const suffix = name.slice('hybrid-'.length);
      const lists = [runs.get('mini-'+suffix)[i].candidates, runs.get('dense-'+suffix)[i].top5];
      const scores = new Map();
      for (const list of lists) list.forEach((uri,j)=>scores.set(uri,(scores.get(uri)??0)+1/(61+j)));
      assert.deepEqual([...scores].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([uri])=>uri),hits);
    }
  });
  console.log(name, Object.values(counts).join('\t'));
}
