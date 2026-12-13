import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {serve} from '../../../serve.mjs';
import {cases,hash} from './fixtures.mjs';

// Explicit hot workload. These are identical follow-up searches, not first-request latency.
const queries=cases.filter(row=>row.group==='transfer').map(row=>row.query);
const temp=await mkdtemp(path.join(os.tmpdir(),'hub-repeat-'));
const output=process.argv[2]??'results/hub-20261212/repeat.json';
const sessions=[];
const expected=new Map();
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const range=values=>({median:median(values),min:Math.min(...values),max:Math.max(...values)});
try {
  for (const queryCache of [0,16]) {
    const trace=path.join(temp,queryCache+'.jsonl');
    const app=await serve({model:'edge',translateDir:'.hub-cache/translate',queryCache,trace});
    const client=new Client({name:'repeat',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
    sessions.push({app,client,queryCache,trace,times:[]});
    await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/hybrid/repeat')));
  }
  for (let round=0;round<=5;round++) {
    for (const row of round%2 ? sessions.toReversed() : sessions) {
      const times=[];
      for (const query of queries) {
        const start=performance.now();
        const reply=await row.client.callTool({name:'search_skills',arguments:{query}});
        times.push(performance.now()-start);
        assert.ok(!reply.isError);
        const digest=hash(reply.content[0].text);
        if (expected.has(query)) assert.equal(digest,expected.get(query));
        expected.set(query,digest);
      }
      if (round) row.times.push(times);
    }
  }
  const measurements=[];
  for (const {queryCache,trace,times} of sessions) {
    const calls=(await readFile(trace,'utf8')).trimEnd().split('\n').map(JSON.parse).filter(row=>row.method==='tools/call');
    assert.equal(calls.length,6*queries.length);
    assert.ok(calls.every(row=>Array.isArray(row.candidates)));
    measurements.push({queryCache,wireCalls:calls.length,msPerQuery:range(times.map(xs=>xs.reduce((a,b)=>a+b)/xs.length)),times});
  }
  const report={endpoint:'/hybrid',model:'edge',translation:true,root:'.corpus/skills',node:process.version,
    workload:'8 repeated transfer queries, warm both services once, alternate 5 measured rounds. All replies must match byte for byte.',
    queries,replyHashes:[...expected.values()],measurements};
  await mkdir(path.dirname(output),{recursive:true});
  await writeFile(output,JSON.stringify(report,null,2)+'\n');
  console.table(measurements.map(m=>({capacity:m.queryCache,...m.msPerQuery})));
} finally {
  for (const {app,client} of sessions) {await client.close(); await app.close();}
  await rm(temp,{recursive:true,force:true});
}
