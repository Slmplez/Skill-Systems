// Run at repository root: node workflow/benchmark/search-arena/update.mjs
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {makeIndex} from '../../../hub.mjs';
import {entries, corpusSha256, tags} from './fixtures.mjs';

const target = entries.find(e => e.uri === 'skill://bench/csv-manual-export/SKILL.md');
assert.ok(target);
const marker = i => 'skillarenaprobe' + String(i).padStart(5, '0');
const rounds = 100;
const warmup = 5;
const controlQuery = 'Obsidian Markdown wikilinks';
const output = path.resolve(process.argv[2] ?? 'results/search-arena/update.json');
const segmenter = new Intl.Segmenter('zh', {granularity:'word'});
const stop = new Set('a an the for to in on and or is can my of how what i do with use this that it me'.split(' '));
function tokens(text) {
  return Array.from(segmenter.segment(text.toLowerCase()))
    .filter(word => word.isWordLike && !stop.has(word.segment))
    .map(word => Buffer.from(word.segment).toString('hex'));
}
function taggedFields(uri, name, description) {
  return [name, description, tags[uri] ?? tags[name] ?? ''].map(field => tokens(field).join(' '));
}
function openSqlite(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE info(id INTEGER PRIMARY KEY, uri TEXT UNIQUE,name TEXT,description TEXT);
    CREATE VIRTUAL TABLE idx USING fts5(name,description,tags,tokenize='ascii',content='');`);
  const save = db.prepare('INSERT INTO info VALUES(?,?,?,?)');
  const add = db.prepare('INSERT INTO idx(rowid,name,description,tags) VALUES(?,?,?,?)');
  db.exec('BEGIN');
  try {
    entries.forEach(({uri,frontmatter:{name,description}}, i) => {
      save.run(i+1,uri,name,description);
      add.run(i+1,...taggedFields(uri,name,description));
    });
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); db.close(); throw error; }
  const get = db.prepare('SELECT id,name,description FROM info WHERE uri=?');
  const removeTerms = db.prepare("INSERT INTO idx(idx,rowid,name,description,tags) VALUES('delete',?,?,?,?)");
  const updateInfo = db.prepare('UPDATE info SET name=?,description=? WHERE id=?');
  const query = db.prepare(`SELECT info.uri FROM idx JOIN info ON idx.rowid=info.id
    WHERE idx MATCH ? ORDER BY bm25(idx,2,1,2),info.id LIMIT 5`);
  return {
    replace({uri, frontmatter:{name,description}}) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const old = get.get(uri);
        removeTerms.run(old.id,...taggedFields(uri,old.name,old.description));
        add.run(old.id,...taggedFields(uri,name,description));
        updateInfo.run(name,description,old.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    search(text) { return query.all(tokens(text).join(' OR ')); },
    close() { db.close(); },
  };
}
function percentile(samples, p) {
  const sorted = samples.toSorted((a,b) => a-b);
  const x = (sorted.length-1)*p;
  const low = Math.floor(x);
  return sorted[low] + (sorted[Math.ceil(x)]-sorted[low])*(x-low);
}
function measure(index) {
  const uris = q => index.search(q).map(row => row.uri);
  const control = uris(controlQuery);
  assert.ok(control.includes('skill://bench/obsidian-markdown/SKILL.md'));
  assert.ok(!control.includes(target.uri));
  assert.deepEqual(uris(marker(0)),[]);
  const samples = [];
  for (let i = 1; i <= rounds+warmup; i++) {
    assert.deepEqual(uris(marker(i)),[]);
    const next = {...target,frontmatter:{...target.frontmatter, description:target.frontmatter.description+' '+marker(i)}};
    const before = performance.now();
    index.replace(next);
    const ms = performance.now()-before;
    assert.deepEqual(uris(marker(i)),[target.uri]);
    assert.deepEqual(uris(marker(i-1)),[]);
    assert.deepEqual(uris(controlQuery),control);
    if (i>warmup) samples.push(ms);
  }
  return {medianMs:percentile(samples,0.5),p95Ms:percentile(samples,0.95),samplesMs:samples,controlTop5:control};
}
const mini = measure(makeIndex(entries,true,tags));
const scratch = mkdtempSync(path.join(os.tmpdir(),'skill-update-'));
const file = path.join(scratch,'index.sqlite');
let fts;
try {
  const sqlite = openSqlite(file);
  try { fts = measure(sqlite); } finally { sqlite.close(); }
  const reopened = new DatabaseSync(file,{readOnly:true});
  try {
    const check = reopened.prepare('SELECT info.uri FROM idx JOIN info ON info.id=idx.rowid WHERE idx MATCH ?');
    assert.deepEqual(check.all(tokens(marker(rounds+warmup)).join(' ')).map(row=>row.uri),[target.uri]);
    assert.equal(check.all(tokens(marker(rounds+warmup-1)).join(' ')).length,0);
  } finally { reopened.close(); }
} finally {
  for(const suffix of ['','-wal','-shm']) {
    try { unlinkSync(file+suffix); } catch (e) { if(e.code!=='ENOENT') throw e; }
  }
  rmdirSync(scratch);
}
const result = {corpusSha256, corpusSize:entries.length, target:target.uri, controlQuery,
  rounds,warmup,node:process.version,icu:process.versions.icu,sqlite:process.versions.sqlite,
  host:[os.platform(),os.release(),os.cpus()[0].model],sqliteJournal:'WAL',sqliteSynchronous:'FULL',ftsReopenVerified:true,
  scope:'One indexed description per call. SQL includes transaction/commit. JS replaces in memory. Corpus load, publication and validation excluded.',
  mini,fts};
mkdirSync(path.dirname(output),{recursive:true});
writeFileSync(output,JSON.stringify(result,null,2)+'\n');
console.table(Object.fromEntries([['mini',mini],['fts',fts]].map(([k,v])=>[k,{medianMs:v.medianMs,p95Ms:v.p95Ms}])));
