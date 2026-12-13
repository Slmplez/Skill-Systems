import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {serve} from '../../../serve.mjs';
import {corpus,lock} from '../common.mjs';
import {corpusSha256,entries,hash,ids} from './fixtures.mjs';

const {values:{edge,output,verify}}=parseArgs({options:{edge:{type:'boolean'},output:{type:'string'},verify:{type:'boolean'}}});
const data=readFileSync(new URL('./context-cases.json',import.meta.url));
const casesSha256=hash(data);
assert.equal(casesSha256,'e85f98c1e4c4fd740c215de30701c429b90120d54a8aa74af7ed411c8c9c3ddb');
const cases=JSON.parse(data).flatMap(({query,targets})=>Object.entries(targets)
  .map(([context,name])=>({query,context,gold:'skill://bench/'+name+'/SKILL.md'})));
assert.equal(cases.length,17);
for (const row of cases) assert.ok(ids.has(row.gold),row.gold);
const holdout=readFileSync(new URL('./holdout.json',import.meta.url));
assert.equal(hash(holdout),'be26611fe27697b8632c890629b5cae3422130143fbfbd8eb02ee65521656d78');

const queries=JSON.parse(holdout).map(row=>row.query);
const arms=['plain','appended','adaptive'];
function measure(results,key) {
  const ranks=results.map(row=>row[key].indexOf(row.gold)+1);
  return {hit1:ranks.filter(r=>r===1).length,hit5:ranks.filter(Boolean).length,
    mrr5:ranks.reduce((sum,r)=>sum+(r?1/r:0),0)/ranks.length};
}
function checkList(list) {
  assert.ok(Array.isArray(list) && list.length<=5 && list.every(uri=>ids.has(uri)));
  assert.equal(new Set(list).size,list.length);
}
function summarize(base,results,parity) {
  assert.deepEqual(results.map(({query,context,gold})=>({query,context,gold})),cases);
  for(const row of results) for(const arm of arms) checkList(row[arm]);
  assert.deepEqual(parity.map(row=>row.query),queries);
  for(const row of parity) {
    checkList(row.plain);
    assert.deepEqual(row.adaptive,row.plain,row.query);
  }
  const metrics=Object.fromEntries(arms.map(key=>[key,measure(results,key)]));
  return {base,corpusSha256,casesSha256,catalog:entries.length,queries:cases.length,
    templates:new Set(cases.map(x=>x.query)).size,neutral:parity.length,metrics,results,parity};
}
if (verify) {
  if(edge || output) throw Error('--verify checks both recorded baselines offline');
  for(const [file,base] of [['ranked','ranked'],['edge','hybrid']]) {
    const report=JSON.parse(readFileSync('results/context-20261212/v1/'+file+'.json'));
    assert.deepEqual(report,summarize(base,report.results,report.parity));
    console.log(base,'context cases verified',report.queries,'neutral',report.neutral);
  }
} else await run();

async function run(){
  const base=edge?'hybrid':'ranked';
  const clients={};
  const app=await serve({root:corpus,prefix:lock.prefix,vocabulary:{},trace:null,queryCache:128,
    ...(edge?{model:'edge',translateDir:'.hub-cache/translate',vectorCache:'.hub-cache/vectors'}:{})});
  try {
    for(const mode of [base,'adaptive']) {
      const client=new Client({name:'context-check',version:'1'},{versionNegotiation:{mode:{pin:lock.mcp}}});
      clients[mode]=client;
      await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/'+mode)));
    }
    const listing=await new SkillsClient(clients.adaptive).list();
    const actual=new Map(listing.skills.map(item=>[item.uri,item]));
    assert.equal(actual.size,entries.length);
    for (const entry of entries) {
      assert.deepEqual(actual.get(entry.uri)?.frontmatter,entry.frontmatter);
      assert.deepEqual(actual.get(entry.uri)?.resources,entry.resources);
    }
    async function search(mode,query,context) {
      const reply=await clients[mode].callTool({name:'search_skills',arguments:{query,context}});
      assert.ok(!reply.isError,reply.content[0].text);
      const rows=JSON.parse(reply.content[0].text);
      assert.ok(rows.length<=5 && rows.every(r=>ids.has(r.uri)));
      return rows.map(r=>r.uri);
    }
    const results=[];
    for (const row of cases) {
      const {query,context}=row;
      const plain=await search(base,query);
      const appended=await search(base,query+' '+context);
      const adaptive=await search('adaptive',query,context);
      results.push({...row,plain,appended,adaptive});
    }
    const parity=[];
    for (const query of queries) {
      parity.push({query,plain:await search(base,query),adaptive:await search('adaptive',query)});
    }
    const report=summarize(base,results,parity);
    console.log(base,report.metrics,'neutral',report.neutral);
    const file=output??'.hub-cache/context-'+base+'.json';
    mkdirSync(path.dirname(file),{recursive:true});
    writeFileSync(file,JSON.stringify(report,null,2)+'\n');
  } finally {
    await Promise.all(Object.values(clients).map(c=>c.close()));
    await app.close();
  }
}
