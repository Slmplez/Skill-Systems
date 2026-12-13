import assert from 'node:assert/strict';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {appendFileSync,existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {serve} from '../../serve.mjs';
import {snapshot} from '../../hub.mjs';
import {lock,corpus,json,sha} from './common.mjs';
import {tags,tasks,probes,externalProbes} from './tasks.mjs';
import {analyzeRequest,validateAnalysis} from './request-analysis.mjs';
import {planRequest} from './planning.mjs';

const out=path.resolve(process.argv[2]??'results/benchmark');
const auto=process.argv[4]==='auto';
const variants=auto?['fixed','generated']:['keyword','tagged','oracle'];
const repeats=Number(process.argv[3]??2);
assert.ok(Number.isInteger(repeats)&&repeats>0);
await mkdir(out,{recursive:true});
const trace=path.join(out,'plan-wire.jsonl');
const state=await snapshot(corpus,lock.prefix,tags);
const entries=new Map(state.catalog.entries.map(entry=>[entry.uri,entry.frontmatter]));
const queries=[...tasks.flatMap(task=>probes(task).map(item=>({...item,task:task.id}))),...externalProbes];
const offline=queries.map(item=>{
  for(const uri of item.gold) assert.ok(entries.has(uri),'Expected skill is not loadable: '+uri);
  const modes={};
  for(const variant of ['keyword','tagged']){
    const start=performance.now();
    const result=state[variant](item.query);
    modes[variant]={uris:result.map(s=>s.uri),ms:performance.now()-start,
      recall:item.gold.length?item.gold.filter(uri=>result.some(entry=>entry.uri===uri)).length/item.gold.length:null};
  }
  return {...item,modes};
});
await writeFile(path.join(out,'offline.json'),JSON.stringify(offline,null,2));
const plans=[];
const analysisJobs=new Map();
const taskDigest=sha(await readFile(new URL('./tasks.json',import.meta.url)));
async function requestAnalysis(rep,task){
  const dir=path.join(out,'runs',String(rep),task.id);
  const cached=path.join(dir,'request-analysis.json');
  await mkdir(dir,{recursive:true});
  if(existsSync(cached)){
    const record=await json(cached);
    validateAnalysis(record.analysis,task.request);
    return record;
  }
  const start=performance.now();
  let usage;
  const analysis=await analyzeRequest(event=>{
    appendFileSync(path.join(dir,'analysis-model.jsonl'),JSON.stringify(event)+'\n');
    usage=event.usage??usage;
  },task.request,{repository:task.kind==='repo'});
  const record={analysis,usage,ms:Math.round(performance.now()-start)};
  await writeFile(cached,JSON.stringify(record,null,2));
  return record;
}
const app=await serve({root:corpus,prefix:lock.prefix,trace,vocabulary:tags});
try{
  const jobs=Array.from({length:repeats},(_,n)=>n+1).flatMap(rep=>tasks.flatMap(task=>variants.map(variant=>({rep,task,variant}))));
  let next=0;
  await Promise.all(Array.from({length:5},async()=>{
    while(next<jobs.length){
      const {rep,task,variant}=jobs[next++];
      const dir=path.join(out,'runs',String(rep),task.id,variant);
      const file=path.join(dir,'plan.json');
      if(existsSync(file)){
        const cached=await json(file);
        assert.equal(cached.inputs,taskDigest,'Task definitions changed; use a new output directory');
        if(auto&&cached.answer?.status==='ready'){
          const order=validateAnalysis(await json(path.join(dir,'request-order.json')),task.request);
          assert.equal(cached.analysisSha256,sha(JSON.stringify(order)),'Stored plan and request order differ');
        }
        plans.push(cached);
        continue;
      }
      await mkdir(dir,{recursive:true});
      let analyzed;
      if(auto){
        const key=rep+':'+task.id;
        if(!analysisJobs.has(key))analysisJobs.set(key,requestAnalysis(rep,task));
        try{analyzed=await analysisJobs.get(key);}
        catch(error){
          const row={rep,variant,task:task.id,inputs:taskDigest,search:[],error:error.message,planningMs:0,format:2};
          await writeFile(file,JSON.stringify(row,null,2));
          plans.push(row);
          continue;
        }
        await writeFile(path.join(dir,'request-order.json'),JSON.stringify(analyzed.analysis,null,2));
      }
      const client=new Client({name:'skill-systems-benchmark',version:'1'},{versionNegotiation:{mode:{pin:lock.mcp}}});
      const start=performance.now();
      const search=[];
      try{
        const mode=auto?'tagged':variant==='oracle'?'keyword':variant;
        const endpoint=new URL(app.url+'/'+mode+'/'+rep+'-'+task.id+'-'+variant);
        await client.connect(new StreamableHTTPClientTransport(endpoint));
        const requestedProbes=variant==='generated'?analyzed.analysis.queries.map(query=>({query,gold:[]})):probes(task);
        for(const probe of requestedProbes){
          const result=await client.callTool({name:'search_skills',arguments:{query:probe.query}});
          if(result.isError) throw Error('Search failed');
          const actual=JSON.parse(result.content[0].text);
          const shown=variant==='oracle'?probe.gold.map(uri=>({uri,...entries.get(uri)})):actual;
          search.push({query:probe.query,actual,shown,gold:probe.gold});
        }
      }finally{await client.close();}
      const log=[];
      let answer,error;
      try{answer=await planRequest(event=>{log.push(event);appendFileSync(path.join(dir,'model.jsonl'),JSON.stringify(event)+'\n');},
        {request:task.request,repository:task.kind==='repo',search,analysis:analyzed?.analysis});}
      catch(failure){error=failure.message;}
      const row={rep,variant,task:task.id,inputs:taskDigest,
        search,answer,error,planningMs:Math.round(performance.now()-start),usage:log.find(e=>e.usage)?.usage,
        ...(analyzed?{format:2,analysisSha256:sha(JSON.stringify(analyzed.analysis)),
          analysisUsage:analyzed.usage,analysisMs:analyzed.ms}:{})};
      await writeFile(file,JSON.stringify(row,null,2));
      plans.push(row);
      console.log(rep,task.id,variant,answer?.status??'error',answer?.steps.map(s=>s.tool).join(',')??error);
    }
  }));
}finally{await app.close();}
plans.sort((a,b)=>a.rep-b.rep||a.task.localeCompare(b.task)||a.variant.localeCompare(b.variant));
await writeFile(path.join(out,'plans.json'),JSON.stringify(plans,null,2));
