import test from 'node:test';
import assert from 'node:assert/strict';
import {rankIndex} from './ranking.mjs';

function entry(id, name, description = '', body = '') {
  return {uri: 'skill://local/' + id + '/SKILL.md', frontmatter: {name, description}, body};
}

test('headings outrank incidental mentions and body-only matches stay reachable', () => {
  const search = rankIndex([
    entry('first', 'letters', 'Sort envelopes', 'Keep an address book and a stamp collection'),
    entry('second', 'address', 'Format labels for shipping'),
    entry('third', 'labels', 'Check an address before shipping'),
  ]);
  const hits = search('address');
  assert.deepEqual(hits.map(hit => hit.name), ['address', 'labels', 'letters']);
  assert.ok(hits.every(hit => Number.isFinite(hit.score) && hit.score > 0));
  assert.ok(hits[0].score > hits[1].score && hits[1].score > hits[2].score);
  assert.deepEqual(search('stamps').map(hit => hit.name), ['letters']);
  assert.deepEqual(Object.keys(hits[0]).sort(), ['description','name','score','uri']);
});

test('only URI-scoped aliases affect the two same-named guides', () => {
  const local = entry('local', 'manual', 'Operating instructions');
  const other = entry('other', 'manual', 'Operating instructions');
  const search = rankIndex([local, other], {[local.uri]: '装订 纸张', manual: 'outdated'});
  assert.deepEqual(search('装订纸张').map(hit => hit.uri), [local.uri]);
  assert.deepEqual(search('outdated'), []);
  assert.equal(search('manual').length, 2);
});

test('normalization handles mixed scripts, code punctuation and common plurals', () => {
  const search = rankIndex([
    entry('gallery', 'art-gallery', 'tagged_picture brushes'),
    entry('plus', 'C++', '数值计算'),
    entry('sharp', 'C#', '文件操作'),
  ]);
  for (const query of ['galleries', 'PICTURES', 'brush', 'ｇａｌｌｅｒｙ']) {
    assert.deepEqual(search(query).map(hit => hit.name), ['art-gallery']);
  }
  assert.deepEqual(search('C++数值计算').map(hit => hit.name), ['C++']);
  assert.deepEqual(search('C#').map(hit => hit.name), ['C#']);
  assert.deepEqual(search('... the of'), []);
  assert.deepEqual(rankIndex([])('missing'), []);
});

test('top-k is deterministic across disjoint and overlapping queries', () => {
  const rows = Array.from({length: 12}, (_, i) => entry(i, 'manual', i < 6 ? 'summer' : 'winter'));
  const search = rankIndex(rows);
  const all = search('manual', 12);
  assert.deepEqual(all.map(hit => hit.uri), rows.map(row => row.uri));
  assert.deepEqual(search('manual winter').map(hit => hit.uri), rows.slice(6, 11).map(row => row.uri));
  assert.deepEqual(search('manual', 10), all.slice(0, 10));
  assert.deepEqual(search('summer', 0), []);
  assert.throws(() => search('manual', -1), RangeError);
  assert.deepEqual(search('manual'), all.slice(0, 5));
});
