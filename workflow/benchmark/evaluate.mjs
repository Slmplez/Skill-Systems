import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {serve} from '../../serve.mjs';
import {json,sha,corpus,lock,reviewedUri} from './common.mjs';
import {specs,tags,tasks} from './tasks.mjs';
import {finishWhileHostIsDown,jobStats,testFiles} from './jobs.mjs';

const root=path.resolve(process.argv[2]??'results/benchmark');
const recorded=process.argv[3]&&path.resolve(process.argv[3]);
if(recorded){
  assert.notEqual(recorded,root,'Replay needs a separate output directory');
  await mkdir(root,{recursive:true});
  for(const file of ['corpus-summary.json','plans.json','offline.json','plan-wire.jsonl']){
    await writeFile(path.join(root,file),await readFile(path.join(recorded,file)));
  }
}
const inputHashes=await Promise.all(['package.json','package-lock.json'].map(async file=>({file,sha256:sha(await readFile(file))})));
const context={project:process.cwd(),node:process.version,platform:process.platform,tests:await testFiles(),inputHashes};
await writeFile(path.join(root,'execution-inputs.json'),JSON.stringify(context,null,2));
const plans=await json(path.join(root,'plans.json'));
const trace=path.join(root,'run-wire.jsonl');
await writeFile(trace,'',{flag:'a'});
const app=await serve({root:corpus,prefix:lock.prefix,trace,vocabulary:tags});
const results=[];
async function processRun(dir,route){
  const proc=spawn(process.execPath,['workflow/benchmark/execute-run.mjs',dir,app.url+'/keyword/'+route],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  let stderr='';
  proc.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
  const exit=await new Promise((resolve,reject)=>proc.once('error',reject).once('close',resolve));
  return {exit,stderr};
}
async function execute(plan){
  const task=tasks.find(task=>task.id===plan.task);
  const dir=path.join(root,'runs',String(plan.rep),task.id,plan.variant);
  const resultFile=path.join(dir,'result.json');
  if(existsSync(resultFile))return json(resultFile);
  if(recorded){
    await mkdir(dir,{recursive:true});
    await writeFile(path.join(dir,'plan.json'),JSON.stringify(plan,null,2));
    const requestOrder=path.join(recorded,'runs',String(plan.rep),task.id,plan.variant,'request-order.json');
    if(existsSync(requestOrder))await writeFile(path.join(dir,'request-order.json'),await readFile(requestOrder));
  }
  const route=plan.rep+'-'+task.id+'-'+plan.variant;
  const start=performance.now();
  const attempts=[await processRun(dir,route)];
  let completedWithHostDown;
  if(attempts[0].exit===73){
    completedWithHostDown=await finishWhileHostIsDown(dir);
    attempts.push(await processRun(dir,route));
  }
  const executionMs=Math.round(performance.now()-start);
  const eventsFile=path.join(dir,'execute.jsonl');
  const events=existsSync(eventsFile)?(await readFile(eventsFile,'utf8')).trim().split('\n').map(JSON.parse):[];
  const viewFile=path.join(dir,'view.json');
  const view=existsSync(viewFile)?await json(viewFile):{};
  const wire=(await readFile(trace,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse).filter(row=>row.run===route);
  const reads=wire.flatMap(row=>row.read??[]);
  const validWire=wire.every(row=>row.version===lock.mcp&&row.rpcVersion===lock.mcp);
  const commits=events.filter(e=>e.event==='stepCommit');
  const committed=new Set(commits.map(e=>e.tool));
  const knownReads=task.must.filter(op=>reads.includes(reviewedUri(specs[op].skill)));
  const misses=task.must.filter(op=>!knownReads.includes(op)).map(op=>{
    const skill=reviewedUri(specs[op].skill);
    return {op,uri:skill,present:plan.search.some(row=>row.shown.some(entry=>entry.uri===skill)),
      chosen:plan.answer?.steps.some(step=>step.uri===skill)??false};
  });
  const incorrectReads=reads.filter(uri=>uri.endsWith('/SKILL.md')&&!task.must.some(op=>uri===reviewedUri(specs[op].skill)));
  const hasDag=task.must.includes('buildReport');
  const position=tool=>commits.findIndex(e=>e.tool===tool);
  const waitIndex=commits.findIndex(e=>e.tool==='buildReport');
  const beforeReport=op=>position(op)>=0&&position(op)<waitIndex;
  const dagPass=hasDag?(waitIndex>=0&&beforeReport('inspectDependencies')&&beforeReport('runTests')&&
    (task.must.includes('writeHoldNotice')?position('writeHoldNotice')>waitIndex:
      position('writeHoldNotice')===-1&&!reads.includes(reviewedUri('release-review-notice')))):null;
  const parallelPass=task.overlap?events.some(e=>e.event==='wave'&&e.tools.includes('inspectDependencies')&&e.tools.includes('runTests'))&&dagPass:null;
  const parallelInterval=task.overlap?['inspectDependencies','runTests'].map(tool=>({
    tool,start:events.find(e=>e.event==='stepStart'&&e.tool===tool)?.at,
    end:commits.find(e=>e.tool===tool)?.at
  })):null;
  const serialPass=task.id==='release-review-zh'?
    events.findIndex(e=>e.event==='stepCommit'&&e.tool==='inspectDependencies')>=0&&
    events.findIndex(e=>e.event==='stepCommit'&&e.tool==='inspectDependencies')<
      events.findIndex(e=>e.event==='stepStart'&&e.tool==='runTests'):null;
  const jobs=existsSync(path.join(dir,'jobs.sqlite'))?jobStats(dir):[];
  const recoveryPass=task.interrupt?attempts.map(a=>a.exit).join(',')==='73,0'&&
    events.some(e=>e.event==='processExit'&&e.status==='running')&&completedWithHostDown?.status==='done'&&
    events.filter(e=>e.event==='jobSubmitted').length===1&&events.filter(e=>e.event==='jobResumed').length===1&&
    events.filter(e=>e.event==='loaded'&&e.tool==='runTests').length===1&&jobs.length===1&&jobs[0].starts===1&&jobs[0].status==='done'&&
    commits.filter(e=>e.tool==='runTests').length===1:null;
  let pass=false,failure;
  const wrongWhenMissing=task.kind==='none'&&(plan.answer?.status==='ready'||reads.length>0);
  try{
    assert.ok(validWire,'Unexpected MCP protocol');
    assert.equal(attempts.at(-1).exit,0,'Executor process failed');
    if(task.kind==='none'){
      assert.equal(view.status,'noMatch');
      assert.equal(reads.length,0);
      assert.equal(plan.answer.steps.length,0);
    }else{
      assert.equal(view.status,'done',view.reason??plan.answer?.reason??'Did not finish');
      assert.deepEqual([...committed].sort(),[...task.must].sort());
      assert.equal(knownReads.length,task.must.length);
      assert.deepEqual(incorrectReads,[]);
      if(committed.has('runTests')){
        const test=await json(path.join(dir,'tests.json'));
        const output=await readFile(path.join(dir,'worker-node-tests.txt'));
        assert.equal(test.stdoutSha256,sha(output));
        assert.equal(test.exitCode,0);
        assert.ok(test.checks>=8);
        assert.match(output.toString(),/^ℹ fail 0$/m);
        assert.deepEqual(test.tests,context.tests);
      }
      if(hasDag){
        const deps=await json(path.join(dir,'deps.json'));
        const readiness=await json(path.join(dir,'readiness.json'));
        const names=Object.keys((await json('package.json')).dependencies).sort();
        const errors=task.fixture==='mismatch'?[names[0]]:[];
        assert.deepEqual(deps.inventory.map(e=>e.name),names);
        assert.deepEqual(readiness,{dependencyErrors:errors,testExit:0,needsReview:!!errors.length});
        assert.ok(dagPass);
        assert.ok(serialPass!==false,'User-specified check order was not respected');
        assert.equal(existsSync(path.join(dir,'notice.txt')),Boolean(errors.length));
        if(errors.length){
          assert.match(await readFile(path.join(dir,'notice.txt'),'utf8'),/Release on hold/);
          assert.ok((await readFile(path.join(dir,'notice.txt'),'utf8')).includes(errors[0]));
          assert.ok(reads.some(uri=>uri.endsWith('/references/format.md')));
        }
      }
      if(committed.has('listTestScripts')){
        const {scripts}=await json('package.json');
        const expected=[['test',scripts.test],...Object.entries(scripts).filter(([name])=>name.startsWith('test:'))];
        assert.deepEqual(await json(path.join(dir,'scripts.json')),expected);
        assert.equal(jobs.length,0);
      }
      if(committed.has('summarizeStatus'))assert.deepEqual(await json(path.join(dir,'status.json')),
        {approved:['compiler','api'],waiting:['docs','installer'],status:'review_required'});
    }
    assert.ok(recoveryPass!==false,'Async recovery failed');
    pass=true;
  }catch(error){failure=error.message;}
  const result={rep:plan.rep,task:task.id,variant:plan.variant,status:view.status??'error',code:view.code,reason:view.reason,
    expected:task.must.length,correctReads:knownReads.length,reads,incorrectReads,misses,pass,failure,wrongWhenMissing,
    dagPass,parallelPass,parallelInterval,serialPass,recoveryPass,validWire,attempts,jobs,completedWithHostDown,outputs:view.outputs,planningMs:plan.planningMs,
    executionMs,inputTokens:plan.usage?.input_tokens??0,cachedTokens:plan.usage?.cached_input_tokens??0,
    analysisMs:plan.analysisMs,analysisInputTokens:plan.analysisUsage?.input_tokens};
  await writeFile(resultFile,JSON.stringify(result,null,2));
  console.log(result.rep,result.task,result.variant,result.status,result.pass,result.failure?.split('\n')[0]??'');
  return result;
}
try{
  let next=0;
  await Promise.all(Array.from({length:5},async()=>{
    while(next<plans.length)results.push(await execute(plans[next++]));
  }));
}finally{await app.close();}
results.sort((a,b)=>a.rep-b.rep||a.task.localeCompare(b.task)||a.variant.localeCompare(b.variant));
await writeFile(path.join(root,'results.json'),JSON.stringify(results,null,2));
