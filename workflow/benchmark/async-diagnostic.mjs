import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {json,reviewedUri} from './common.mjs';
import {planRequest} from './planning.mjs';
import {tasks} from './tasks.mjs';

const root=path.resolve(process.argv[2]??'results/benchmark-auto-v0');
const task=tasks.find(entry=>entry.id==='async-restart');
const plans=await json(path.join(root,'plans.json'));
if(process.argv[3]==='replay'){
  const diagnosed=await json(path.join(root,'async-diagnostic.json'));
  const source=path.join(root,'async-replay-source');
  const output=path.join(root,'async-replay');
  const repaired=[];
  for(const result of diagnosed.filter(row=>row.variant==='generated'&&row.explainAsync&&row.pass)){
    const plan=plans.find(row=>row.rep===result.rep&&row.variant===result.variant&&row.task===task.id);
    const relative=path.join('runs',String(plan.rep),plan.task,plan.variant);
    await mkdir(path.join(source,relative),{recursive:true});
    await writeFile(path.join(source,relative,'request-order.json'),await readFile(path.join(root,relative,'request-order.json')));
    repaired.push({...plan,answer:result.answer,usage:result.log[0].usage,planningMs:result.log[0].ms});
  }
  if(!repaired.length){
    const report={results:[],reason:'There were no successful diagnostic plans to replay'};
    await writeFile(path.join(root,'async-replay-proof.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));
    process.exit(0);
  }
  for(const file of ['corpus-summary.json','offline.json','plan-wire.jsonl']){
    await writeFile(path.join(source,file),await readFile(path.join(root,file)));
  }
  await writeFile(path.join(source,'plans.json'),JSON.stringify(repaired,null,2));
  const proc=spawn(process.execPath,['workflow/benchmark/evaluate.mjs',output,source],{windowsHide:true,stdio:'inherit'});
  assert.equal(await new Promise((resolve,reject)=>proc.once('error',reject).once('close',resolve)),0);
  const results=await json(path.join(output,'results.json'));
  assert.equal(results.length,repaired.length);
  const report={results:results.map(({rep,pass,recoveryPass,code,reason})=>({rep,pass,recoveryPass,code,reason}))};
  await writeFile(path.join(root,'async-replay-proof.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
  process.exit(0);
}
const cases=plans.filter(row=>row.task===task.id&&row.answer&&
  (row.answer.status!=='ready'||row.answer.steps.length!==1));
const results=[];
for(const recorded of cases){
  const analysis=await json(path.join(root,'runs',String(recorded.rep),recorded.task,recorded.variant,'request-order.json'));
  await Promise.all([false,true].map(async explainAsync=>{
    const log=[];
    const answer=await planRequest(event=>log.push(event),{
      request:task.request,repository:true,search:recorded.search,analysis,explainAsync
    });
    const [step]=answer.steps;
    const pass=answer.status==='ready'&&answer.steps.length===1&&step.tool==='runTests'&&
      step.uri===reviewedUri('repository-test-runner')&&step.after.length===0;
    results.push({rep:recorded.rep,variant:recorded.variant,explainAsync,pass,answer,log});
  }));
}
results.sort((a,b)=>a.rep-b.rep||a.variant.localeCompare(b.variant)||Number(a.explainAsync)-Number(b.explainAsync));
await writeFile(path.join(root,'async-diagnostic.json'),JSON.stringify(results,null,2));
console.log(JSON.stringify(results.map(({rep,variant,explainAsync,pass})=>({rep,variant,explainAsync,pass})),null,2));
