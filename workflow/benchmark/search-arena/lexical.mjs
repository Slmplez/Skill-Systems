import assert from 'node:assert/strict';
import {mkdirSync, statSync, unlinkSync, writeFileSync, mkdtempSync, rmdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {makeIndex} from '../../../hub.mjs';
import {hash, entries, cases as suite, tags, ids, corpusSha256, corpusCommit} from './fixtures.mjs';

const output = path.resolve(process.argv[2] ?? 'results/search-arena');
mkdirSync(output, {recursive: true});
const scratch = mkdtempSync(path.join(os.tmpdir(), 'skill-fts-'));

const segmenter = new Intl.Segmenter('zh', {granularity: 'word'});
const stop = new Set('a an the for to in on and or is can my of how what i do with use this that it me'.split(' '));
// Encode each ICU token as one ASCII term. FTS thus preserves even ICU tokens
// containing punctuation; its tokenizer cannot split them or remove accents.
function terms(text) {
  return Array.from(segmenter.segment(text.toLowerCase()))
    .filter(word => word.isWordLike && !stop.has(word.segment))
    .map(word => Buffer.from(word.segment).toString('hex'));
}
function buildFts(file, tagged) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE info(id INTEGER PRIMARY KEY,uri TEXT UNIQUE,name TEXT,description TEXT);
      CREATE VIRTUAL TABLE idx USING fts5(name,description,tags,tokenize='ascii',content='');
      BEGIN;
    `);
    const addInfo = db.prepare('INSERT INTO info VALUES(?,?,?,?)');
    const addTerms = db.prepare('INSERT INTO idx(rowid,name,description,tags) VALUES(?,?,?,?)');
    entries.forEach(({uri, frontmatter: {name, description}}, i) => {
      addInfo.run(i+1, uri, name, description);
      const tagText = tagged ? (tags[uri] ?? tags[name] ?? '') : '';
      addTerms.run(i+1, ...[name, description, tagText].map(v => terms(v).join(' ')));
    });
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}
function openFts(file) {
  const db = new DatabaseSync(file, {readOnly: true});
  const query = db.prepare(`
    SELECT info.uri,info.name,info.description FROM idx JOIN info ON idx.rowid=info.id
    WHERE idx MATCH ? ORDER BY bm25(idx,2,1,2),info.id LIMIT 5`);
  return {
    search(text) {
      const orQuery = [...new Set(terms(text))].join(' OR ');
      return orQuery ? query.all(orQuery) : [];
    },
    close() { db.close(); }
  };
}
function percentile(values, q) {
  const sorted = values.toSorted((a,b) => a-b);
  const index = q * (sorted.length - 1);
  const lo = Math.floor(index);
  return sorted[lo] + (sorted[Math.ceil(index)] - sorted[lo]) * (index - lo);
}
function metrics(rows) {
  const positives = rows.filter(row => row.gold.length);
  const negatives = rows.filter(row => !row.gold.length);
  return {
    positives: positives.length, hit1: positives.filter(row => row.rank === 1).length,
    hit5: positives.filter(row => row.rank !== null).length, negatives: negatives.length,
    negativeNonempty: negatives.filter(row => row.candidates.length).length
  };
}
const modes = ['mini','fts'].flatMap(engine => [false,true].map(tagged => ({engine,tagged})));
const raw = {};
for (let trial = 0; trial < modes.length; trial++) {
  for (let offset = 0; offset < modes.length; offset++) {
    const {engine, tagged} = modes[(offset+trial)%modes.length];
    const key = engine + (tagged ? '-tagged' : '-plain');
    const data = raw[key] ??= {buildMs: [], reopenMs: [], queryMs: []};
    const file = path.join(scratch, key+'-'+process.pid+'-'+trial+'.sqlite');
    const start = performance.now();
    let index;
    if (engine === 'fts') {
      buildFts(file, tagged);
      data.buildMs.push(performance.now()-start);
      const reopen = performance.now();
      index = openFts(file);
      data.reopenMs.push(performance.now()-reopen);
      const first = performance.now();
      index.search(suite[0].query);
      (data.reopenAndFirstMs ??= []).push(performance.now()-first + data.reopenMs.at(-1));
      data.fileBytes = statSync(file).size;
    } else {
      index = makeIndex(entries, tagged, tags);
      data.buildMs.push(performance.now()-start);
    }
    try {
      const rows = suite.map(({task,query,gold,group = 'existing'}) => {
        const candidates = index.search(query).map(item => item.uri);
        assert.ok(candidates.length <= 5 && candidates.every(id => ids.has(id)));
        const found = candidates.findIndex(id => gold.includes(id));
        return {task, group, query, gold, rank: found === -1 ? null : found+1, candidates};
      });
      if (data.rows) assert.deepEqual(rows, data.rows);
      else data.rows = rows;
      for (let round = 0; round < 10; round++) {
        for (let i = 0; i < suite.length; i++) {
          const probe = suite[(round+i)%suite.length];
          const before = performance.now();
          const hits = index.search(probe.query);
          data.queryMs.push(performance.now()-before);
          assert.deepEqual(hits.map(hit => hit.uri), rows[(round+i)%suite.length].candidates);
        }
      }
    } finally {
      index.close?.();
      if (engine === 'fts') unlinkSync(file);
    }
  }
}
const summaries = Object.fromEntries(Object.entries(raw).map(([key,data]) => [key, {
  existing: metrics(data.rows.filter(row => row.group === 'existing')),
  transfer: metrics(data.rows.filter(row => row.group === 'transfer')), medianBuildMs: percentile(data.buildMs,0.5),
  medianReopenMs: data.reopenMs.length ? percentile(data.reopenMs,0.5) : null,
  medianQueryMs: percentile(data.queryMs,0.5), p95QueryMs: percentile(data.queryMs,0.95),
  reopenAndFirstMs: data.reopenAndFirstMs ? percentile(data.reopenAndFirstMs, 0.5) : null,
  queryCount: data.queryMs.length, dbBytes: data.fileBytes ?? null
}]));
const result = {corpusCount: ids.size, probes: suite.length, tagKeys: Object.keys(tags).length,
  corpusSha256, corpusCommit, suiteSha256: hash(JSON.stringify(suite)), tagsSha256: hash(JSON.stringify(tags)),
  node: process.version, sqlite: process.versions.sqlite, icu:process.versions.icu,
  host: [os.platform(),os.release(),os.cpus()[0].model], summaries, raw};
rmdirSync(scratch);
writeFileSync(path.join(output,'lexical.json'),JSON.stringify(result,null,2)+'\n');
console.table(summaries);
