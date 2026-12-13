import {readFile,writeFile} from 'node:fs/promises';
import {appendFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {advance} from '../engine.mjs';
import {json,sha,lock,reviewedUri} from './common.mjs';
import {specs,tasks} from './tasks.mjs';
import {runTests} from './jobs.mjs';
import {analyzeRequest,checkUserOrder,validateAnalysis} from './request-analysis.mjs';

const [dir,endpoint]=process.argv.slice(2);
const log=event=>appendFileSync(path.join(dir,'execute.jsonl'),JSON.stringify({at:Date.now(),...event})+'\n');
const plan=await json(path.join(dir,'plan.json'));
const task=tasks.find(task=>task.id===plan.task);
const {answer}=plan;
function check(ok,message){if(!ok)throw Error(message);}
const visible=new Set(plan.search.flatMap(probe=>probe.shown.map(entry=>entry.uri)));
async function requirementRecord(){
  const file=path.join(dir,'request-order.json');
  if(existsSync(file)){
    const record=validateAnalysis(await json(file),task.request);
    if(plan.format===2)check(plan.analysisSha256===sha(JSON.stringify(record)),'Order record differs from the plan binding');
    return record;
  }
  check(plan.format!==2,'Missing request order record');
  const record=await analyzeRequest(log,task.request,{repository:task.kind==='repo',includeQueries:false});
  await writeFile(file,JSON.stringify(record,null,2));
  return record;
}
function validate(){
  check(answer?.status==='ready','No executable plan');
  const byId=new Map(answer.steps.map(step=>[step.id,step]));
  const byTool=new Map(answer.steps.map(step=>[step.tool,step]));
  check(byId.size===answer.steps.length&&byTool.size===answer.steps.length&&byId.size>0,'Duplicate or empty plan step');
  const visit=(step,ancestors=new Set())=>{
    check(!ancestors.has(step),'Cycle in plan');
    const next=new Set([...ancestors,step]);
    for(const id of step.after){
      check(byId.has(id),'Unknown predecessor '+id);
      visit(byId.get(id),next);
    }
  };
  for(const step of answer.steps){
    const spec=specs[step.tool];
    check(/^[a-zA-Z0-9_-]{1,60}$/.test(step.id),'Invalid step ID');
    check(spec&&visible.has(step.uri),'No real candidate for '+step.id);
    check(step.uri===reviewedUri(spec.skill),'Selected guide is outside the reviewed execution set for '+step.tool);
    check(task.kind===((step.tool==='summarizeStatus')?'text':'repo'),'Tool is incompatible with task inputs');
    check(task.id!=='scripts-only'||step.tool==='listTestScripts','Task grants script listing only');
    visit(step);
    const allowedCondition=step.tool==='writeHoldNotice'?'needsReview':'always';
    check(step.when===allowedCondition,'Invalid branch on '+step.id);
    for(const output of spec.requires){
      const producer=answer.steps.find(other=>specs[other.tool].produces===output);
      check(producer&&step.after.includes(producer.id),'Missing committed dependency '+output+' for '+step.id);
    }
  }
}
async function data(tool,products){
  if(tool==='inspectDependencies'){
    const packageData=await json('package.json');
    const lockfile=await json('package-lock.json');
    const root={...lockfile.packages[''].dependencies};
    if(task.fixture==='mismatch'){
      const first=Object.keys(root).sort()[0];
      root[first]='0.0.0-offline-fixture';
    }
    const names=[...new Set([...Object.keys(packageData.dependencies),...Object.keys(root)])].sort();
    return {inventory:names.map(name=>({name,declared:packageData.dependencies[name]??null,locked:root[name]??null})),
      differences:names.filter(name=>packageData.dependencies[name]!==root[name])};
  }
  if(tool==='runTests')return runTests(dir,log,!!task.interrupt);
  if(tool==='buildReport')return {dependencyErrors:products['deps.json'].differences,testExit:products['tests.json'].exitCode,
    needsReview:products['deps.json'].differences.length>0||products['tests.json'].exitCode!==0};
  if(tool==='writeHoldNotice')return 'Release on hold\nReview required for '+(products['readiness.json'].dependencyErrors.join(', ')||'failed tests')+'.\n';
  if(tool==='listTestScripts'){
    const pkg=await json('package.json');
    return Object.entries(pkg.scripts).filter(([name])=>name==='test'||name.startsWith('test:'));
  }
  if(tool==='summarizeStatus'){
    const names=text=>text.trim().split(/[,、]/).map(word=>word.trim()).filter(Boolean);
    const parts=/(?:Approved|已通过)[:：]([^。.!?]+)[。.]\s*(?:Waiting|待处理)[:：]([^。.!?]+)/i.exec(task.request);
    check(parts,'No status fields in user task');
    return {approved:names(parts[1]),waiting:names(parts[2]),status:names(parts[2]).length?'review_required':'ready'};
  }
  throw Error('Unsupported tool: '+tool);
}

if(answer?.status==='noMatch'){
  await writeFile(path.join(dir,'view.json'),JSON.stringify({status:'noMatch',reason:answer.reason,outputs:{}}));
}else{
  let client;
  const products={},outputs={},finished=new Set();
  try{
    validate();
    const {order}=await requirementRecord();
    checkUserOrder(answer.steps,order,task.request);
    log({event:'planValidated',order});
    client=new Client({name:'skill-systems-bench-executor',version:'1'},{versionNegotiation:{mode:{pin:lock.mcp}}});
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));
    const skills=new SkillsClient(client);
    while(finished.size<answer.steps.length){
      const ready=answer.steps.filter(step=>!finished.has(step.id)&&step.after.every(id=>finished.has(id)));
      check(ready.length>0,'No runnable step');
      log({event:'wave',tools:ready.map(step=>step.tool)});
      await Promise.all(ready.map(async step=>{
        if(step.when==='needsReview'&&!products['readiness.json'].needsReview){
          log({event:'stepSkipped',step:step.id,tool:step.tool,reason:'committed report contains no review findings'});
        }else{
          const spec=specs[step.tool];
          const stepDir=path.join(dir,'state',step.id);
          const need={goal:step.why||step.tool,inputs:spec.requires,expected:[spec.produces]};
          const view=await advance(stepDir,need,{
            async bind(){
              const {skill}=await skills.get(step.uri);
              const pin=async ref=>{
                const file=await skills.read(skill,ref);
                check(file.verified,'Bad skill file digest');
                return {uri:file.uri,body:file.text,sha256:sha(file.bytes)};
              };
              const main=await pin();
              const attachments=spec.reference?[await pin(spec.reference)]:[];
              log({event:'loaded',tool:step.tool,step:step.id,uri:main.uri,sha256:main.sha256,attachments:attachments.map(a=>({uri:a.uri,sha256:a.sha256}))});
              return {...main,attachments};
            },
            async execute(binding){
              log({event:'stepStart',step:step.id,tool:step.tool,sha256:binding.sha256,inputs:spec.requires});
              const source=Object.fromEntries(spec.requires.map(name=>[name,products[name]]));
              const value=await data(step.tool,source);
              return {files:{[spec.produces]:Buffer.from(spec.produces.endsWith('.json')?JSON.stringify(value):value)},next:null};
            }
          },0);
          check(view.revision===1&&view.status==='done','Step failed to commit: '+step.id);
          const product=await readFile(view.files[spec.produces],'utf8');
          products[spec.produces]=spec.produces.endsWith('.json')?JSON.parse(product):product;
          await writeFile(path.join(dir,spec.produces),product);
          outputs[spec.produces]={sha256:sha(product),step:step.id};
          log({event:'stepCommit',step:step.id,tool:step.tool,output:spec.produces,sha256:sha(product)});
        }
        finished.add(step.id);
      }));
    }
    await writeFile(path.join(dir,'view.json'),JSON.stringify({status:'done',outputs},null,2));
  }catch(error){
    log({event:'failure',code:error.code,reason:error.message});
    await writeFile(path.join(dir,'view.json'),JSON.stringify({
      status:error.code==='USER_ORDER_VIOLATION'?'blocked':'error',
      code:error.code,reason:error.message,outputs
    },null,2));
  }finally{if(client)await client.close();}
}
