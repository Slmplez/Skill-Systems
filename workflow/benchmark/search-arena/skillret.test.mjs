import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSkillRet} from './skillret.mjs';

const fixture={
  entries:['a','b','c','d'].map(uri=>({uri})),
  queries:[{id:'one',query:'alpha'},{id:'two',query:'beta'}],
  qrels:new Map([['one',new Set(['a'])],['two',new Set(['b','c'])]])
};

test('SkillRet scores multiple targets per query and penalizes an incomplete list',async()=>{
  const report=await evaluateSkillRet(fixture,async (query,limit)=>{
    assert.equal(limit,10);
    return query==='alpha' ? [{uri:'d'},{uri:'a'}] : ['b'];
  });
  const {metrics,byK}=report;
  const second=1/Math.log2(3);
  assert.equal(metrics.ndcg10,(second+1/(1+second))/2);
  assert.equal(metrics.recall10,.75);
  assert.equal(metrics.completeness10,.5);
  assert.equal(metrics.hit1,.5);
  assert.equal(metrics.hit5,1);
  assert.equal(metrics.mrr10,.75);
  assert.equal(metrics.map10,.5);
  assert.equal(metrics.underfilled10,2);
  assert.equal(byK[1].recall10,1);
  assert.equal(byK[2].recall10,.5);
});

test('SkillRet rejects duplicate and unknown IDs and counts missing answers as zero',async()=>{
  await assert.rejects(evaluateSkillRet(fixture,()=>['a','a']),/Duplicate/);
  await assert.rejects(evaluateSkillRet(fixture,()=>['unknown']),/Unknown/);
  const {metrics}=await evaluateSkillRet(fixture,()=>[]);
  assert.equal(metrics.ndcg10,0);
  assert.equal(metrics.hit5,0);
  assert.equal(metrics.recall10,0);
});
