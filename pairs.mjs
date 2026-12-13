import {readFile,writeFile} from 'node:fs/promises';
import {snapshot} from './hub.mjs';
const state=await snapshot('.corpus/skills','anthropic');
const rows=JSON.parse(await readFile('pairs.json')).map(([id,q,target])=>({id,target,
    keyword:state.keyword(q).map(x=>x.name),tagged:state.tagged(q).map(x=>x.name)}));
await writeFile('results/pairs.json',JSON.stringify(rows,null,2));
console.table(rows.map(r=>({id:r.id,target:r.target,keyword:r.keyword[0],tagged:r.tagged[0]})));
