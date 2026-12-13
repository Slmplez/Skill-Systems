import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {hash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';

const root='results/hub-20261212';
const arena='workflow/benchmark/search-arena';
const publicDir='results/skillret-20261212';
const load=name=>JSON.parse(readFileSync(name));
const digest=name=>hash('sha256',readFileSync(name));
const invoke=(...args)=>execFileSync(process.execPath,args,{windowsHide:true,stdio:['ignore','pipe','inherit']});
const rankings={};
for(const id of ['edge','edge-cached','edge-restart','skillret','skillret-dedicated','fusion']){
  const report=path.join(root,id+'.json');
  invoke(path.join(arena,'hub-bench.mjs'),'--verify',report);
  const data=load(report);
  const {answers}=JSON.parse(gunzipSync(readFileSync(path.join(root,data.evidence.file))));
  rankings[id]=answers;
  assert.ok(data.metrics.ranked.dev.hit5>=data.metrics.tagged.dev.hit5);
  assert.ok(data.metrics.hybrid.test.hit5>data.metrics.tagged.test.hit5);
  assert.ok(data.metrics.hybrid.test.negativeNonempty<data.metrics.tagged.test.negativeNonempty);
  console.log(id,'verified',data.metrics.hybrid.test.hit5+'/64 hybrid Hit@5');
}
for(const id of ['edge-cached','edge-restart']) assert.deepEqual(rankings[id],rankings.edge);
for(const mode of ['keyword','tagged','ranked']){
  for(const arm of Object.values(rankings))assert.deepEqual(arm[mode],rankings.edge[mode]);
}

// This offline check matches files to the saved independent evaluation.
// Recompute the judgments with verify-skillret.py when the public split is installed.
const {runs}=load(path.join(publicDir,'verification.json'));
for (const id of ['legacy','metadata','full','edge-metadata','edge-full','metadata512','dense512','fusion','dense32768','fusion-long','cross-only','cross-blend','centroid','neighbors']) {
  assert.ok(runs[id],'Missing '+id);
}
for (const [id,run] of Object.entries(runs)) {
  const file=path.join(publicDir,id+'.json');
  assert.equal(digest(file),run.summarySha256);
  assert.equal(digest(path.join(publicDir,run.evidence.file)),run.evidence.sha256);
  const summary=load(file);
  assert.equal(run.queries,4392);
  assert.equal(run.underfilled10,0);
  for(const [metric,value] of Object.entries(run.metrics)) {
    assert.ok(Math.abs(summary.metrics[metric]-value)<=1e-10,'Mismatched '+id+' '+metric);
  }
}
console.log(Object.keys(runs).length,'SkillRet result sets match the independent evaluation');
const rerank='results/rerank-20261212';
for (const id of ['local-base','local-neighbors']) {
  const file=path.join(rerank,id+'.json');
  invoke(path.join(arena,'hub-bench.mjs'),'--verify',file);
  const report=load(file);
  assert.equal(report.model,'skillret');
  assert.equal(report.neighbors,id==='local-neighbors');
  assert.equal(report.fusion,false);
}
const ce=load(path.join(rerank,'cross-dev.json'));
const timing=load(path.join(rerank,'cross-run.json'));
assert.equal(timing.revision,ce.revision);
assert.equal(timing.weight,ce.selected);
assert.equal(timing.baseSha256,load(path.join(publicDir,'fusion-long.json')).ranker.inputSha256);
assert.equal(timing.pairs,43920);
const crossRows=[];
for(const split of ['dev','replay','confirm']){
  const source=load('results/context-20261212/v2/'+split+'.json').results;
  for(const row of source.filter(row=>row.language==='en' && row.kind==='task')){
    const saved=ce.rows[crossRows.length];
    assert.equal(saved.split,split);
    assert.equal(saved.query,row.query+' '+row.context);
    assert.equal(saved.gold,row.gold);
    assert.deepEqual(saved.candidates,row.semantic);
    assert.equal(saved.logits.length,row.semantic.length);
    assert.ok(saved.logits.every(Number.isFinite));
    crossRows.push(saved);
  }
}
assert.equal(crossRows.length,89);
assert.equal(ce.rows.length,89);
function crossMetrics(rows,weight){
  const ranks=rows.map(({logits,candidates,gold})=>{
    const order=logits.map((_,i)=>i).sort((a,b)=>logits[b]-logits[a]);
    const scores=candidates.map((uri,i)=>({uri,score:(1-weight)/(4+i)+weight/(4+order.indexOf(i))}));
    return scores.sort((a,b)=>b.score-a.score).findIndex(x=>x.uri===gold)+1;
  });
  return {hit1:ranks.filter(i=>i===1).length,mrr:ranks.reduce((s,i)=>s+(i?1/i:0),0)/rows.length};
}
function compareCross(actual,expected){
  assert.equal(actual.hit1,expected.hit1);
  assert.ok(Math.abs(actual.mrr-expected.mrr)<1e-12);
}
for(const w of [0,.2,.4,.6,1])compareCross(crossMetrics(crossRows.slice(0,61),w),ce.development[w]);
compareCross(crossMetrics(crossRows.slice(61),0),ce.baseline);
compareCross(crossMetrics(crossRows.slice(61),ce.selected),ce.validation);
console.log('Verified GPU comparison and 89 archived cross-encoder queries');
invoke('workflow/live/selection-benchmark.mjs','--verify','results/selection-20261212.json');
console.log('Verified five recorded model decisions');
