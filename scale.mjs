import {mkdtemp,mkdir,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {loadSkills} from '@modelcontextprotocol/server/ext/skills/node';
import {buildIndex,makeIndex} from './hub.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const clock=()=>performance.now();
const round=n=>Math.round(n*100)/100;
const tasks=JSON.parse(await readFile('tasks.json','utf8'));
async function run(root,n,shardOnly=false) {
  const before=process.memoryUsage().rss;
  const start=clock();
  const cat=await loadSkills(root);
  const loaded=clock();
  const find=buildIndex(cat.entries,true);
  const indexed=clock();
  if (cat.entries.length!==n) throw Error('unexpected catalog length '+cat.entries.length);
  let durations=[],hits=0;
  for (let i=0;i<80;i++){
    const t=clock();
    hits+=find(tasks[i%tasks.length][1]).length;
    durations.push(clock()-t);
  }
  const change=cat.entries[0].uri.slice('skill://'.length);
  const filename=path.join(root,change);
  await writeFile(filename,(await readFile(filename,'utf8'))+'\nEdited.\n');
  const u=clock();
  const diff=await cat.reload();
  if(diff.changed.length!==1) throw Error(JSON.stringify(diff));
  const v=clock();
  const nextFind=buildIndex(cat.entries,true);
  if(nextFind('form').length===0)throw Error('updated index empty');
  const end=clock();
  durations.sort((a,b)=>a-b);
  return {n,scope:shardOnly?'one shard':'full',loadMs:round(loaded-start),indexMs:round(indexed-loaded),
    updateScanMs:round(v-u),updateIndexMs:round(end-v),searchP50Ms:round(durations[39]),
    searchP95Ms:round(durations[75]),candidateCount:hits,rssDeltaMiB:round((process.memoryUsage().rss-before)/1048576),
    peakMiB:round(process.resourceUsage().maxRSS/1024)};
}
async function measureDelta(root) {
  const start=clock(), shards=new Map();
  for(const prefix of await readdir(root)){
    shards.set(prefix,await loadSkills(path.join(root,prefix),{prefix}));
  }
  const all=[...shards.values()].flatMap(s=>s.entries);
  const index=makeIndex(all,true);
  const initialMs=round(clock()-start);
  const group='source-0000', shard=shards.get(group), uri=shard.entries[0].uri;
  const file=path.join(root,uri.slice('skill://'.length)), orig=await readFile(file,'utf8');
  const edits=[];
  for(let i=0;i<3;i++){
    const marker='uniquepatch'+i;
    const body=orig.slice(orig.indexOf('\n---',4)+4);
    await writeFile(file,'---\nname: '+shard.entries[0].frontmatter.name+'\ndescription: '+marker+'\n---'+body);
    const t=clock();const diff=await shard.reload();
    if(diff.changed.length!==1 || diff.changed[0]!==uri)throw Error('unexpected change set');
    index.replace(shard.entries.find(e=>e.uri===uri));
    const ms=round(clock()-t);
    if(index.search(marker)[0]?.uri!==uri || (i && index.search('uniquepatch'+(i-1)).length))throw Error('stale delta index');
    edits.push(ms);
  }
  return {n:all.length,sources:shards.size,sourceSize:shard.entries.length,initialMs,updateMs:edits,uri};
}
if(process.argv[2]==='delta') {
  console.log(JSON.stringify(await measureDelta(process.argv[3])));
} else if(process.argv[2]==='measure') {
  console.log(JSON.stringify(await run(process.argv[3],Number(process.argv[4]),process.argv[5]==='shard')));
} else {
  const orig=await loadSkills('.corpus/skills',{prefix:'anthropic'});
  const docs=await Promise.all(orig.entries.map(e=>readFile('.corpus/skills/'+e.frontmatter.name+'/SKILL.md')));
  const forms=await readFile('.corpus/skills/pdf/FORMS.md');
  const results=[];
  const onlyDelta=process.argv.includes('--delta-only');
  for (const n of (onlyDelta?[10000]:[100,1000,10000])){
    const tmp=await mkdtemp(path.join(os.tmpdir(),'skillscale-'));
    let bytes=0,files=0;
    try{
      for(let i=0;i<n;i++){
        const j=i%docs.length;
        const group='source-'+String(Math.floor(i/docs.length)).padStart(4,'0');
        const name=orig.entries[j].frontmatter.name;
        const dir=path.join(tmp,group,name);
        await mkdir(dir,{recursive:true});
        await writeFile(path.join(dir,'SKILL.md'),docs[j]); bytes+=docs[j].length;files++;
        if(name==='pdf'){await writeFile(path.join(dir,'FORMS.md'),forms);bytes+=forms.length;files++;}
      }
      for(let rep=0;!onlyDelta && rep<3;rep++){
        const proc=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'measure',tmp,String(n)],{encoding:'utf8'});
        if(proc.status!==0) throw Error(proc.stderr);
        const row={...JSON.parse(proc.stdout),rep,files,bytes};
        results.push(row);console.log(JSON.stringify(row));
        await mkdir('results',{recursive:true});
        await writeFile('results/scale.json',JSON.stringify(results,null,2));
      }
      if(n===10000 && !onlyDelta){
        const proc=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'measure',path.join(tmp,'source-0000'),'18','shard'],{encoding:'utf8'});
        if(proc.status!==0)throw Error(proc.stderr);
        results.push(JSON.parse(proc.stdout));await writeFile('results/scale.json',JSON.stringify(results,null,2));
      }
      if(n===10000){
        const proc=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'delta',tmp],{encoding:'utf8'});
        if(proc.status!==0)throw Error(proc.stderr);
        await writeFile('results/delta.json',proc.stdout);
      }
    }finally{await rm(tmp,{recursive:true,force:true});}
  }
}
