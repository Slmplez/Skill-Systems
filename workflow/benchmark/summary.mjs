import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {json,lock} from './common.mjs';

const out=path.resolve(process.argv[2]??'results/benchmark');
const raw=await json(path.join(out,'results.json'));
const offline=await json(path.join(out,'offline.json'));
const source=await json(path.join(out,'corpus-summary.json'));
const plan=await json(path.join(out,'plans.json'));
const protocol={};
for(const file of ['plan-wire.jsonl','run-wire.jsonl']){
  const rows=(await readFile(path.join(out,file),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.length);
  assert.ok(rows.every(row=>row.version===lock.mcp&&row.rpcVersion===lock.mcp));
  protocol[file]={requests:rows.length,reads:rows.filter(row=>row.read?.length).length,errors:rows.filter(row=>row.error).length};
}
assert.equal(raw.length,plan.length);
assert.equal(new Set(raw.map(row=>[row.rep,row.task,row.variant].join(':'))).size,raw.length);
const mean=values=>Math.round(values.reduce((sum,n)=>sum+n,0)/values.length);
const average=(rows,key)=>mean(rows.map(r=>r[key]));
const ratio=(rows,pred)=>[rows.filter(pred).length,rows.length];
const testCases={};
const metrics={};
for(const variant of ['keyword','tagged','oracle']){
  const rows=raw.filter(row=>row.variant===variant);
  const positive=rows.filter(row=>row.expected>0);
  const missing=rows.filter(row=>row.expected===0);
  const r=field=>ratio(rows.filter(row=>typeof row[field]==='boolean'),row=>row[field]);
  const targets=offline.filter(row=>row.gold.length);
  const searchStat=sample=>ratio(sample,row=>variant==='oracle'||row.modes[variant].recall===1);
  metrics[variant]={
    recallAt5:variant==='oracle'?null:searchStat(targets),
    chineseRecallAt5:variant==='oracle'?null:searchStat(targets.filter(q=>/\p{Script=Han}/u.test(q.query))),
    allRequiredRead:ratio(positive,row=>row.correctReads===row.expected),
    requiredReads:[positive.reduce((sum,row)=>sum+row.correctReads,0),positive.reduce((sum,row)=>sum+row.expected,0)],
    usefulReadButFailed:positive.filter(row=>row.correctReads>0&&!row.pass).length,
    displayedButUnread:positive.flatMap(row=>row.misses).filter(m=>m.present).length,
    selectedButUnread:positive.flatMap(row=>row.misses).filter(m=>m.chosen).length,
    wrongWhenMissing:ratio(missing,row=>row.wrongWhenMissing),
    actualReadWhenMissing:ratio(missing,row=>row.reads.length>0),
    dag:r('dagPass'),parallel:r('parallelPass'),serial:r('serialPass'),recovery:r('recoveryPass'),
    artifactPass:ratio(positive,row=>row.pass),
    averageInputTokens:average(rows,'inputTokens'),cachedTokens:average(rows,'cachedTokens'),
    averagePlanningMs:average(rows,'planningMs'),averageExecutionMs:average(rows,'executionMs'),
    averageTotalMs:mean(rows.map(row=>row.executionMs+row.planningMs))
  };
  for(const row of rows){
    testCases[row.task]??={};
    testCases[row.task][variant]??=[];
    testCases[row.task][variant].push({rep:row.rep,passed:row.pass,status:row.status,reason:row.reason??row.failure});
  }
}
const report={source,metricNotes:{
  recall:'All positive offline probes including optional hold notices and six external queries; oracle is injected, so has no retrieval score.',
  actualReads:'Verified MCP resources/read URIs. The run accuracy denominator requires all expected steps for a case.',
  comparison:'Two repetitions, same fixed model, overlapping model workers. Wall times depend on shared network and early exits.'
},protocol,metrics,testCases};
await writeFile(path.join(out,'summary.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(metrics,null,2));
