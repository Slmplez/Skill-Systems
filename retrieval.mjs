import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {snapshot} from './hub.mjs';
const state=await snapshot('.corpus/skills','anthropic');
const tasks=JSON.parse(await readFile('tasks.json'));
const rows=[];
for(const [id,query,target] of tasks){
  for(const mode of ['keyword','tagged']){
    const durations=[];
    let candidates;
    for(let i=0;i<101;i++){
      const t=performance.now();
      candidates=state[mode](query);
      if(i)durations.push(performance.now()-t);
    }
    durations.sort((a,b)=>a-b);
    rows.push({id,target,mode,candidates:candidates.map(x=>x.name),p50Ms:durations[49],p95Ms:durations[94]});
  }
}
await mkdir('results',{recursive:true});
await writeFile('results/retrieval.json',JSON.stringify(rows,null,2));
console.table(rows.map(r=>({task:r.id,mode:r.mode,top:r.candidates.join(',')})));
