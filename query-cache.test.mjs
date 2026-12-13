import assert from 'node:assert/strict';
import test from 'node:test';
import {cacheSearch} from './query-cache.mjs';

test('same-snapshot search coalesces work and evicts the least recently used query',async()=>{
  const calls=[];
  const search=cacheSearch(async (query,limit)=>{
    calls.push([query,limit]);
    return [query];
  },2);
  assert.deepEqual(await Promise.all([search('指南'),search('指南'),search('指南',5)]),[['指南'],['指南'],['指南']]);
  await search('guide');
  await search('指南');
  await search('指南',1);
  await search('guide');
  assert.deepEqual(calls,[['指南',5],['guide',5],['指南',1],['guide',5]]);
});

test('a failure or a new catalog cannot poison the next result',async()=>{
  let n=0;
  const source=()=>{if (!n++) throw Error('worker busy');return [n];};
  const old=cacheSearch(source,2);
  await assert.rejects(old('x'),/busy/);
  assert.deepEqual(await old('x'),[2]);
  assert.deepEqual(await cacheSearch(source,2)('x'),[3]);
  assert.deepEqual(await old('x'),[2]);
  assert.equal(cacheSearch(source,0),source);
  for (const invalid of [-1,1.1,NaN]) assert.throws(()=>cacheSearch(source,invalid),RangeError);
});
