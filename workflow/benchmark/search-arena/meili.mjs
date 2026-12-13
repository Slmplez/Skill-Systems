// From the repository root: node path/to/meili.mjs MEILI_EXE OUTPUT_DIRECTORY
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import {cases as suite, documents, hash as digest, corpusSha256 as manifestSha256} from './fixtures.mjs';

const exe = resolve(process.argv[2]);
const out = resolve(process.argv[3]);
const exeDigest = digest(await readFile(exe));
assert.equal(exeDigest, '9199197db4a260ca079296de89364a1e2e725703dcefc44340c36f62d3bcf8fe');
const docs = documents.map((document, id) => ({id, ...document}));
const cases = suite.map(({group: suite, task: group, ...q}) => ({suite, group, ...q}));
await mkdir(out,{recursive:true});
const runDir = await mkdtemp(join(out,'run-'));
const listener = createServer();
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const addr = '127.0.0.1:'+port;
const key = randomUUID();
const server = spawn(exe, ['--http-addr',addr,'--db-path',join(runDir,'db'),'--master-key',key,'--no-analytics'],{
  cwd:runDir,windowsHide:true,stdio:['ignore','ignore','pipe'],
});
let logs = '';
server.stderr.on('data',chunk => { logs = (logs+chunk).slice(-3000); });
const stopped = once(server,'exit');
async function api(path, method='GET', body) {
  const res = await fetch('http://'+addr+path, {method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const value = await res.json();
  if (!res.ok) throw Error(JSON.stringify(value));
  return value;
}
async function waitTask(task) {
  const deadline = Date.now()+180000;
  while (Date.now()<deadline) {
    const result = await api('/tasks/'+task.taskUid);
    if (result.status==='succeeded') return result;
    if (['failed','canceled'].includes(result.status)) throw Error(JSON.stringify(result));
    await pause(25);
  }
  throw Error('Indexing timeout');
}
function stats(rows) {
  const positive = rows.filter(r=>r.gold.length);
  const negative = rows.filter(r=>!r.gold.length);
  return {positive:positive.length,hit1:positive.filter(r=>r.rank===1).length,hit5:positive.filter(r=>r.rank!==null).length,
    negative:negative.length,nonEmptyNegative:negative.filter(r=>r.top5.length).length};
}
try {
  let healthy = false;
  for(let i=0; i<300; i++) {
    if(server.exitCode!==null) throw Error('Server exited: '+logs);
    try { if((await api('/health')).status==='available') { healthy=true; break; } } catch {}
    await pause(100);
  }
  assert.ok(healthy,'Server startup timeout');
  const version=await api('/version');
  assert.equal(version.pkgVersion,'1.58.0');
  const results=[];
  for(const tagged of [false,true]) {
    const uid=tagged?'tagged':'keyword';
    const names=tagged?['name','tags','description']:['name','description'];
    const t=performance.now();
    await waitTask(await api('/indexes','POST',{uid,primaryKey:'id'}));
    // Keep the engine's native ranking and tokenization; do not index URI or numeric ID.
    await waitTask(await api('/indexes/'+uid+'/settings','PATCH',{searchableAttributes:names,displayedAttributes:['uri','name','description']}));
    const indexed=await waitTask(await api('/indexes/'+uid+'/documents','POST',docs));
    const buildMs=performance.now()-t;
    const settings=await api('/indexes/'+uid+'/settings');
    const count=(await api('/indexes/'+uid+'/stats')).numberOfDocuments;
    assert.equal(count,docs.length);
    for (const matchingStrategy of ['last','frequency']) {
      const search=query=>api('/indexes/'+uid+'/search','POST',{q:query,limit:5,matchingStrategy});
      const check = docs.find(d=>d.uri==='skill://bench/csv-manual-export/SKILL.md');
      const exactNameHit = (await search(check.name)).hits.map(h=>h.uri);
      assert.equal(exactNameHit[0],check.uri, 'Exact catalog name must resolve to its URI');
      const exactNameCheck={query:check.name,expected:check.uri,top5:exactNameHit};
      const rows=[];
      for(const q of cases) {
        const response=await search(q.query);
        const top5=response.hits.map(h=>h.uri);
        const rank=top5.findIndex(uri=>q.gold.includes(uri))+1;
        rows.push({...q,top5,rank:rank||null});
      }
      const times=[];
      for(let pass=0;pass<12;pass++) {
        for(let i=0;i<rows.length;i++) {
          const row=rows[(i+pass)%rows.length];
          const start=performance.now();
          const response=await search(row.query);
          times.push(performance.now()-start);
          assert.deepEqual(response.hits.map(h=>h.uri),row.top5);
        }
      }
      times.sort((a,b)=>a-b);
      const summaries=Object.fromEntries(['existing','transfer'].map(s=>[s,stats(rows.filter(r=>r.suite===s))]));
      const metrics={buildMs,indexTaskDuration:indexed.duration,warmP50Ms:times[Math.ceil(times.length*0.5)-1],
        warmP95Ms:times[Math.ceil(times.length*0.95)-1],warmSamples:times.length};
      results.push({tagged,matchingStrategy,exactNameCheck,settings,count,metrics,summaries,rows});
      console.log(uid,matchingStrategy,metrics,summaries);
    }
  }
  const file=join(runDir,'meili.json');
  await writeFile(file,JSON.stringify({version,exeDigest,manifestSha256,queriesDigest:digest(JSON.stringify(cases)),node:process.version,results},null,2)+'\n');
  console.log(file);
} finally {
  if(server.exitCode===null) server.kill();
  await stopped;
}
