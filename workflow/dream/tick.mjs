import assert from 'node:assert/strict';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {appendFileSync, existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {snapshot} from '../../hub.mjs';
import {prepareCatalog} from '../live/fixtures.mjs';
import {review} from './review.mjs';
import {openStore} from './store.mjs';
import {evaluation} from './gate.mjs';

const [jobArg='results/dream',storeArg,...sources]=process.argv.slice(2);
const job=path.resolve(jobArg);
const directory=path.resolve(storeArg??path.join(job,'store'));
await mkdir(job,{recursive:true});
const state=path.join(job,'job.json');
const log=(phase,data={})=>appendFileSync(path.join(job,'job-events.jsonl'),
  JSON.stringify({at:new Date().toISOString(),phase,...data})+'\n');
const store=await openStore(directory);
try{
  if(!store.active()){
    const base=await mkdtemp(path.join(tmpdir(),'dream-catalog-'));
    try{await prepareCatalog(base);await store.bootstrap(base,'initial catalog');}
    finally{await rm(base,{recursive:true,force:true});}
  }
  const jobInfo=existsSync(state)?JSON.parse(await readFile(state,'utf8')):{parent:store.active(),directory,sources};
  assert.deepEqual(jobInfo.directory,directory,'Resume with the same Skill store');
  assert.deepEqual(jobInfo.sources,sources,'Resume with the same source paths');
  if(!existsSync(state)) await writeFile(state,JSON.stringify(jobInfo,null,2),{flag:'wx'});
  const parentRoot=await store.materialize(jobInfo.parent);
  log('reflecting',{parent:jobInfo.parent});
  const report=await review(job,sources[0],sources[1],sources[2],path.join(parentRoot,'pdf','SKILL.md'));
  const pending=store.propose(report,jobInfo.parent);
  await snapshot(await store.materialize(pending.candidate),'library');
  log('staged',{id:pending.id,parent:pending.parent,candidate:pending.candidate});
  function run(phase){
    return new Promise((resolve,reject)=>{
      const proc=spawn(process.execPath,['workflow/dream/evaluate.mjs',phase,job,'4',parentRoot],{stdio:'inherit'});
      proc.once('error',reject).once('close',code=>code===0?resolve():reject(Error(phase+' exited with '+code)));
    });
  }
  if(!pending.verdict){
    log('evaluating');
    await Promise.all([run('exact'),run('holdout')]);
  }
  const verdict=pending.verdict??store.evaluate(pending.id,await evaluation(job,{parentRoot,parent:pending.parent,candidate:pending.candidate})).verdict;
  log('evaluated',{id:pending.id,decision:verdict.decision});
  console.log(JSON.stringify({id:pending.id,decision:verdict.decision,active:store.active()},null,2));
}catch(error){
  log('interrupted',{error:error.message});
  throw error;
}finally{store.close();}
