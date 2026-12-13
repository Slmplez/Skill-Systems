// Replay a false abstention and a genuine missing-skill case with identical candidates.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {snapshot} from '../../hub.mjs';
import {chooseGuide} from './host.mjs';
const [failed='results/live-repeat/code-delta',missing='results/live/code-delta',out='results/live-chooser']=process.argv.slice(2);
await mkdir(out);
const state=await snapshot(path.join(failed,'fixture/catalog'),'library');
const entries=new Map(state.catalog.entries.map(({uri,frontmatter:{name,description}})=>[uri,{uri,name,description}]));
async function replay(dir,idx){
  const request=JSON.parse(await readFile(path.join(dir,'run/request.json'),'utf8'));
  const ev=(await readFile(path.join(dir,'run/events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  const batch=ev.filter(e=>e.event==='candidates')[idx];
  const {goal,inputs,expected}=ev.find(e=>e.stage==='route'&&e.answer.goal===batch.goal).answer;
  return {task:request.identity.task,need:{goal,inputs,expected},candidates:batch.presented.map(u=>entries.get(u))};
}
const cases=[await replay(failed,0),await replay(missing,2)];
const results=[];
for(let repeat=1;repeat<=3;repeat++){
  await Promise.all(cases.flatMap((c,i)=>[false,true].map(async aware=>{
    const log=r=>appendFileSync(path.join(out,'events.jsonl'),JSON.stringify({repeat,case:i,aware,...r})+'\n');
    const pick=await chooseGuide(log,c.task,c.need,c.candidates,aware);
    results.push({repeat,case:i===0?'present-second':'absent',aware,uri:pick.uri,pass:i===0?pick.uri===c.candidates[1].uri:pick.uri===''});
  })));
  await writeFile(path.join(out,'comparison.json'),JSON.stringify(results,null,2));
}
