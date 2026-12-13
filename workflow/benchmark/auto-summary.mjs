import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {json,lock,reviewedUri} from './common.mjs';
import {specs,tasks} from './tasks.mjs';
const out=path.resolve(process.argv[2]??'results/benchmark-auto-v0');
const plans=await json(path.join(out,'plans.json'));
const results=await json(path.join(out,'results.json'));
const protocol={};
for(const file of ['plan-wire.jsonl','run-wire.jsonl']){
  const rows=(await readFile(path.join(out,file),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.length&&rows.every(row=>row.version===lock.mcp&&row.rpcVersion===lock.mcp));
  protocol[file]={requests:rows.length,reads:rows.filter(row=>row.read?.length).length};
}
const avg=values=>Math.round(values.reduce((total,value)=>total+value,0)/values.length);
function scores(rows,field){
  const applicable=rows.filter(row=>typeof row[field]==='boolean');
  return [applicable.filter(row=>row[field]).length,applicable.length];
}
const byTrial=new Map(results.map(row=>[[row.rep,row.task,row.variant].join(':'),row]));
assert.equal(byTrial.size,plans.length);
const comparisons=[];
for(const control of plans.filter(row=>row.variant==='fixed')){
  const generated=plans.find(row=>row.variant==='generated'&&row.rep===control.rep&&row.task===control.task);
  assert.ok(generated);
  assert.equal(generated.analysisSha256,control.analysisSha256);
  const task=tasks.find(task=>task.id===control.task);
  const arms={};
  for(const plan of [control,generated]){
    const row=byTrial.get([plan.rep,plan.task,plan.variant].join(':'));
    const candidates=new Set(plan.search.flatMap(query=>query.shown.map(candidate=>candidate.uri)));
    const missing=task.must.filter(tool=>!candidates.has(reviewedUri(specs[tool].skill)));
    const intervals=row.parallelInterval;
    const overlapping=intervals?intervals.every(interval=>Number.isFinite(interval.start)&&Number.isFinite(interval.end))&&
      Math.max(...intervals.map(interval=>interval.start))<Math.min(...intervals.map(interval=>interval.end)):null;
    arms[plan.variant]={...row,candidateHits:task.must.length-missing.length,missing,overlapping,
      queries:plan.search.map(p=>({query:p.query,uris:p.shown.map(e=>e.uri)})),planError:plan.error,reason:row.reason??plan.answer?.reason};
  }
  comparisons.push({task:task.id,rep:control.rep,language:/\p{Script=Han}/u.test(task.request)?'zh':'en',
    newMisses:arms.generated.missing.filter(tool=>!arms.fixed.missing.includes(tool)),
    recoveredMisses:arms.fixed.missing.filter(tool=>!arms.generated.missing.includes(tool)),...arms});
}
const metrics={};
for(const mode of ['fixed','generated']){
  const rows=comparisons.map(entry=>entry[mode]);
  const positive=rows.filter(row=>row.expected>0);
  const negative=rows.filter(row=>row.expected===0);
  const chinese=comparisons.filter(row=>row.language==='zh').map(row=>row[mode]);
  const sum=(sample,key)=>sample.reduce((total,row)=>total+row[key],0);
  const avgField=key=>avg(rows.map(row=>row[key]??0));
  metrics[mode]={
    requiredSkillInAnyTop5:[sum(positive,'candidateHits'),sum(positive,'expected')],
    chineseInAnyTop5:[sum(chinese,'candidateHits'),sum(chinese,'expected')],
    actualAllRequiredRead:[positive.filter(row=>row.correctReads===row.expected).length,positive.length],
    wrongWhenMissing:scores(negative,'wrongWhenMissing'),
    dependencyAndBranch:scores(rows,'dagPass'),
    explicitSerial:scores(rows,'serialPass'),
    sameWave:scores(rows,'parallelPass'),
    actualOverlap:scores(rows,'overlapping'),
    asyncRecovery:scores(rows,'recoveryPass'),
    accepted:scores(positive,'pass'),
    averageQueries:rows.reduce((total,row)=>total+row.queries.length,0)/rows.length,
    averagePlannerInputTokens:avgField('inputTokens'),
    averageSharedAnalysisInputTokens:avgField('analysisInputTokens'),
    averageTotalInputTokens:avg(rows.map(row=>row.inputTokens+(row.analysisInputTokens??0))),
    averageSharedAnalysisMs:avgField('analysisMs'),
    averagePlannerAndExecutionMs:avg(rows.map(row=>row.planningMs+row.executionMs)),
    averageTotalMs:avg(rows.map(row=>row.planningMs+row.executionMs+(row.analysisMs??0)))
  };
}
const summary={protocol,metrics,
  newMisses:comparisons.filter(row=>row.newMisses.length).map(({task,rep,newMisses})=>({task,rep,newMisses})),
  recoveredMisses:comparisons.filter(row=>row.recoveredMisses.length).map(({task,rep,recoveredMisses})=>({task,rep,recoveredMisses})),
  comparisons};
await writeFile(path.join(out,'auto-summary.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({metrics,newMisses:summary.newMisses,recoveredMisses:summary.recoveredMisses},null,2));
