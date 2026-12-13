// https://huggingface.co/datasets/anonymous-ed-benchmark/SKILLRET#evaluation-protocol
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {gzipSync} from 'node:zlib';
import {cacheDir, files, repository, revision} from './skillret-download.mjs';

function readSplit(directory, name, select) {
  const expected = files[name];
  const file = path.join(directory, name + '.jsonl');
  const bytes = readFileSync(file);
  assert.equal(bytes.length, expected.bytes, 'Wrong byte count: ' + file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256, 'Wrong SHA-256: ' + file);
  const lines = bytes.toString('utf8').trimEnd().split('\n');
  assert.equal(lines.length, expected.count, 'Wrong row count: ' + file);
  return lines.map(line => select(JSON.parse(line)));
}

export function loadSkillRet(directory = cacheDir) {
  const entries = readSplit(directory, 'skills', ({id, name, description, skill_md}) => {
    assert.ok([id, name, description, skill_md].every(field => typeof field === 'string' && field.trim()));
    return {uri: id, frontmatter: {name, description}, body: skill_md, text: [name, description, skill_md].join(' | ')};
  });
  const ids = new Set(entries.map(entry => entry.uri));
  assert.equal(ids.size, entries.length, 'Duplicate SkillRet skill ID');
  const qrels = new Map();
  const queries = readSplit(directory, 'queries', ({id, query, skill_ids, k}) => {
    assert.ok(typeof id === 'string' && id && typeof query === 'string' && query.trim());
    assert.ok(!qrels.has(id), 'Duplicate SkillRet query ID: ' + id);
    assert.ok(Array.isArray(skill_ids) && skill_ids.length === k && k >= 1 && k <= 3);
    qrels.set(id, new Set());
    return {id, query, skill_ids};
  });
  readSplit(directory, 'qrels', ({query_id, skill_id, relevance}) => {
    assert.equal(relevance, 1);
    const relevant = qrels.get(query_id);
    assert.ok(relevant && ids.has(skill_id), 'Unrecognized query or skill ID in qrels');
    assert.ok(!relevant.has(skill_id), 'Duplicate qrel: ' + query_id + '/' + skill_id);
    relevant.add(skill_id);
  });
  for (const {id, skill_ids} of queries) {
    const judgments = qrels.get(id);
    assert.equal(judgments.size, skill_ids.length);
    assert.deepEqual(judgments, new Set(skill_ids), 'Mismatched query and qrels: ' + id);
  }
  // Relevance labels and generation metadata never reach the ranker.
  return {entries, queries: queries.map(({id, query}) => ({id, query})), qrels};
}

const discount = rank => 1 / Math.log2(rank + 1);
function ndcg(ranks, k, cutoff) {
  const dcg = ranks.reduce((sum, rank) => sum + (rank <= cutoff ? discount(rank) : 0), 0);
  let ideal = 0;
  for (let i = 1; i <= Math.min(k, cutoff); i++) ideal += discount(i);
  return dcg / ideal;
}

function summarize(rows) {
  const mean = score => rows.reduce((total, row) => total + score(row), 0) / rows.length;
  return {
    queries: rows.length,
    hit1: mean(row => Number(row.relevantRanks[0] === 1)),
    hit5: mean(row => Number(row.relevantRanks[0] <= 5)),
    ndcg5: mean(row => ndcg(row.relevantRanks, row.k, 5)),
    ndcg10: mean(row => ndcg(row.relevantRanks, row.k, 10)),
    recall10: mean(row => row.relevantRanks.length / row.k),
    completeness10: mean(row => Number(row.relevantRanks.length === row.k)),
    mrr10: mean(row => row.relevantRanks.length ? 1 / row.relevantRanks[0] : 0),
    map10: mean(row => row.relevantRanks.reduce((sum, rank, i) => sum + (i+1) / rank, 0) / row.k),
    underfilled10: rows.filter(row => row.ranking.length < 10).length,
  };
}

// search(query, 10) may return IDs or Hub candidate objects, synchronously or asynchronously.
export async function evaluateSkillRet({entries, queries, qrels}, search) {
  const ids = new Set(entries.map(entry => entry.uri));
  const rows = [];
  assert.ok(queries.length > 0);
  for (const {id, query} of queries) {
    const results = await search(query, 10);
    assert.ok(Array.isArray(results), 'Expected a list of candidates: ' + id);
    const ranking = results.slice(0, 10).map(item => typeof item === 'string' ? item : item.uri);
    assert.equal(new Set(ranking).size, ranking.length, 'Duplicate skill in ranking: ' + id);
    assert.ok(ranking.every(uri => ids.has(uri)), 'Unknown skill in ranking: ' + id);
    const relevant = qrels.get(id);
    assert.ok(relevant?.size, 'Missing relevance labels: ' + id);
    const relevantRanks = [];
    ranking.forEach((uri, i) => {
      if (relevant.has(uri)) relevantRanks.push(i + 1);
    });
    rows.push({id, k: relevant.size, ranking, relevantRanks});
  }
  const byK = {};
  for (const [k, group] of Map.groupBy(rows, row => row.k)) byK[k] = summarize(group);
  return {
    dataset: {repository, revision, version: 'v1.1-review', split: 'test', files},
    metrics: summarize(rows), byK, rows,
  };
}

function externalSearch(queries, bytes) {
  const rows = JSON.parse(bytes);
  assert.equal(rows.length, queries.length, 'Wrong number of external rankings');
  const byId = new Map(rows.map(row => [row.id, row.ranking]));
  assert.equal(byId.size, queries.length, 'Duplicate external query ID');
  let next = 0;
  return query => {
    const expected = queries[next++];
    assert.equal(query, expected.query);
    const ranking = byId.get(expected.id);
    assert.ok(Array.isArray(ranking) && ranking.length === 10, 'Expected ten external skill IDs: ' + expected.id);
    return ranking;
  };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function selectRanker(data, name, input) {
  if (input) {
    const bytes = readFileSync(input);
    return {search: externalSearch(data.queries, bytes), ranker: {name, inputSha256: sha256(bytes)}};
  }
  const legacy = name === 'legacy';
  assert.ok(['legacy', 'metadata', 'full'].includes(name), 'Specify --ranker legacy|metadata|full or supply --input');
  const source = new URL(legacy ? '../../../hub.mjs' : '../../../ranking.mjs', import.meta.url);
  const engine = await import(source.href);
  const entries = name === 'full' ? data.entries : data.entries.map(({uri, frontmatter}) => ({uri, frontmatter}));
  const search = legacy ? engine.makeIndex(entries, false, {}).search : engine.rankIndex(entries);
  return {search, ranker: {
    name, engine: legacy ? 'MiniSearch' : 'BM25F', sourceSha256: sha256(readFileSync(source)),
    fields: name === 'full' ? ['name', 'description', 'skill_md'] : ['name', 'description'],
  }};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({options: {
    legacy: {type: 'boolean'}, dir: {type: 'string'}, output: {type: 'string'},
    ranker: {type: 'string'}, input: {type: 'string'}, results: {type: 'string'},
  }});
  const name = values.legacy ? 'legacy' : values.ranker;
  assert.ok(name && /^[a-z0-9_-]+$/.test(name), 'Choose --ranker <name>');
  const data = loadSkillRet(values.dir);
  const {search, ranker} = await selectRanker(data, name, values.input);
  const report = await evaluateSkillRet(data, search);
  report.ranker = ranker;
  report.node = process.version;
  report.icu = process.versions.icu;
  console.table({all: report.metrics, ...report.byK});
  if (values.output) {
    mkdirSync(path.dirname(values.output), {recursive: true});
    writeFileSync(values.output, JSON.stringify(report) + '\n');
  }
  if (values.results) {
    mkdirSync(values.results, {recursive: true});
    const {rows, ...summary} = report;
    const file = name + '.rows.jsonl.gz';
    const bytes = gzipSync(rows.map(row => JSON.stringify(row) + '\n').join(''));
    summary.evidence = {file, sha256: sha256(bytes)};
    writeFileSync(path.join(values.results, file), bytes);
    writeFileSync(path.join(values.results, name + '.json'), JSON.stringify(summary, null, 2) + '\n');
  }
}
