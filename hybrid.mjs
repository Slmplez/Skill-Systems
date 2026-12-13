import {readFile,writeFile} from 'node:fs/promises';
import {snapshot} from './hub.mjs';
const {keyword}=await snapshot('.corpus/skills','anthropic');
const tasks=JSON.parse(await readFile('tasks.json'));
const {queries}=JSON.parse(await readFile('results/translations.json'));
const rows=[];
for(const [id,query,target] of tasks.filter(([id])=>id in queries)){
  const literal=keyword(query).map(x=>x.name);
  const expanded=keyword(queries[id]).map(x=>x.name);
  const scores=new Map();
  for(const list of [literal,expanded]) list.forEach((x,i)=>scores.set(x,(scores.get(x)??0)+1/(61+i)));
  const merged=[...scores].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([x])=>x);
  rows.push({id,target,translation:queries[id],literal,expanded,merged});
}
console.log(rows);
await writeFile('results/hybrid.json',JSON.stringify(rows,null,2));
