import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {externalProbes, probes, tags, tasks} from '../tasks.mjs';

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function loadCatalog() {
  const manifest='results/benchmark/corpus-files.jsonl.gz';
  if (process.argv.includes('--verify') && !existsSync(manifest)) {
    // Archived rankings only need identities. Never use this subset to score a new run.
    const bytes=readFileSync(new URL('./catalog-ids.json',import.meta.url));
    assert.equal(hash(bytes),'b9ae8afb44f23f4ecfa44a62b630de28bb8a102992b86be9bea6a3b351b92287');
    const {skills,corpusSha256,corpusCommit}=JSON.parse(bytes);
    return {entries:skills.map(([uri,name])=>({uri,frontmatter:{name}})),corpusSha256,corpusCommit};
  }
  const raw=gunzipSync(readFileSync(manifest));
  const summary=JSON.parse(readFileSync('results/benchmark/corpus-summary.json'));
  const corpusSha256=hash(raw);
  assert.equal(corpusSha256,summary.manifestSha256);
  const entries=raw.toString('utf8').trimEnd().split('\n').map(line=>JSON.parse(line)).filter(row=>row.sdkLoaded);
  return {entries,corpusSha256,corpusCommit:summary.commit};
}
export const {entries,corpusSha256,corpusCommit}=loadCatalog();
const transfer = JSON.parse(readFileSync(new URL('./transfer.json', import.meta.url)));
export const cases = [
  ...tasks.flatMap(task => probes(task).map(q => ({task: task.id, group: 'existing', ...q}))),
  ...externalProbes.map(q => ({task: 'external', group: 'existing', ...q})),
  ...transfer.map(({id, query, target}) => ({task: id, group: 'transfer', query, gold: ['skill://bench/'+target+'/SKILL.md']})),
];
export const ids = new Set(entries.map(entry => entry.uri));
assert.equal(ids.size, 3089);
assert.equal(entries.length, ids.size);
assert.equal(cases.length, 27);
for (const {gold} of cases) for (const uri of gold) assert.ok(ids.has(uri), uri);
export const documents = entries.map(({uri, frontmatter: {name, description}}) => ({
  uri, name, description, tags: tags[uri] ?? tags[name] ?? '',
}));
export {tags};
