import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {serve} from '../../../serve.mjs';
import {corpus,lock} from '../common.mjs';
import {cases,documents,hash,corpusSha256,entries,ids} from './fixtures.mjs';

const {values:{dev,verify,output,confirm,initial}}=parseArgs({options:{
  dev:{type:'boolean'},verify:{type:'boolean'},output:{type:'string'},confirm:{type:'boolean'},initial:{type:'boolean'}
}});
assert.ok(!initial || (verify&&!confirm&&!dev),'--initial checks the archived first pass only');
assert.ok(!(dev&&confirm),'choose one split');
function fixture(file,expected) {
  const raw=readFileSync(new URL(file,import.meta.url));
  assert.equal(hash(raw),expected,file);
  return JSON.parse(raw);
}
const uri=name=>'skill://bench/'+name.toLowerCase()+'/SKILL.md';
const prior=fixture('holdout.json','be26611fe27697b8632c890629b5cae3422130143fbfbd8eb02ee65521656d78');
const devHash='e85f98c1e4c4fd740c215de30701c429b90120d54a8aa74af7ed411c8c9c3ddb';
const devRows=fixture('context-cases.json',devHash).flatMap(({query,targets},group)=>
  Object.entries(targets).map(([context,name])=>({group,kind:'task',domain:'dev',language:'en',query,context,gold:uri(name)})));
const testHash='c175153442bcce7f4e1940541285f3c777b01ef9d1c60b6533454fbbc2883b3e';
const confirmHash='4ae6a1d902451a993f4cb2925c36fe6aec49c86ebc1abefb470496a4ec180b85';
const first=fixture('context-holdout.json',testHash);
const {tasks,negative,exact}=confirm?fixture('context-confirm.json',confirmHash):first;
const held=[];
for(const [i,[domain,zh,en,targets]] of tasks.entries()) {
  assert.equal(Object.keys(targets).length,2);
  for(const [context,name] of Object.entries(targets)) {
    for(const [language,query] of Object.entries({zh,en})) {
      held.push({group:i,kind:'task',domain,language,query,context,gold:uri(name)});
    }
  }
}
for(const [zh,en,context] of negative) for(const [language,query] of Object.entries({zh,en})) {
  held.push({kind:'negative',language,query,context,gold:null});
}
for(const [query,context] of exact) held.push({kind:'exact',query,context,gold:uri(query)});
const seenTargets=new Set([...cases,...prior].flatMap(row=>row.gold).concat(
  devRows.map(r=>r.gold),documents.filter(row=>row.tags).map(row=>row.uri)));
const seenQueries=new Set([...cases,...prior,...devRows].map(row=>row.query.toLowerCase()));
if(confirm){
  for(const [,zh,en,targets] of first.tasks){
    for(const name of Object.values(targets))seenTargets.add(uri(name));
    for(const q of [zh,en])seenQueries.add(q.toLowerCase());
  }
  for(const [zh,en] of first.negative)for(const q of [zh,en])seenQueries.add(q.toLowerCase());
  for(const [name] of first.exact)seenTargets.add(uri(name));
}
assert.deepEqual([tasks.length,negative.length,exact.length,held.length],confirm?[14,8,4,76]:[22,8,8,112]);
assert.equal(new Set(held.map(row=>[row.query,row.context].join('\n'))).size,held.length);
assert.equal(new Set(held.map(r=>r.gold).filter(Boolean)).size,confirm?32:52);
for(const {query,gold} of held) {
  assert.ok(!seenQueries.has(query.toLowerCase()),query);
  if(gold)assert.ok(ids.has(gold)&&!seenTargets.has(gold),gold);
}
const questions=dev?devRows:held;
const arms=['literal','hybrid','appended','classic','semantic'];
function checkList(hits) {
  assert.ok(Array.isArray(hits)&&hits.length<=5&&hits.every(id=>ids.has(id)));
  assert.equal(new Set(hits).size,hits.length);
}
function score(rows,arm) {
  const rank=r=>r[arm].indexOf(r.gold)+1;
  const positives=rows.filter(r=>r.kind==='task');
  const ranks=positives.map(rank);
  const first=r=>rank(r)===1;
  const groups=Map.groupBy(positives,r=>r.group);
  const counts=field=>Object.fromEntries([...Map.groupBy(positives,r=>r[field])].map(
    ([k,subset])=>[k,subset.filter(first).length]));
  return {hit1:ranks.filter(r=>r===1).length,hit5:ranks.filter(Boolean).length,
    mrr5:ranks.reduce((n,r)=>n+(r?1/r:0),0)/ranks.length,
    firstByLanguage:counts('language'),firstByDomain:counts('domain'),
    perfectGroups:[...groups.values()].filter(g=>g.every(first)).length,
    negativeWithHits:rows.filter(r=>r.kind==='negative' && r[arm].length>0).length,
    exactFirst:rows.filter(r=>r.kind==='exact' && first(r)).length};
}
function summarize(results,parity){
  assert.equal(results.length,questions.length);
  for(const [i,row] of results.entries()){
    for(const arm of arms)checkList(row[arm]);
    assert.deepEqual(Object.fromEntries(Object.entries(row).filter(([k])=>!arms.includes(k))),questions[i]);
    if(initial)assert.equal(row.semantic.length>0,row.classic.length>0);
  }
  assert.deepEqual(parity.map(row=>row.query),dev?[]:prior.map(row=>row.query));
  for(const row of parity){
    checkList(row.hybrid);
    assert.deepEqual(row.semantic,row.hybrid,row.query);
  }
  const metrics=Object.fromEntries(arms.map(arm=>[arm,score(results,arm)]));
  return {model:'edge',corpusSha256,catalog:ids.size,questionsSha256:dev?devHash:confirm?confirmHash:testHash,
    queries:questions.length,neutral:parity.length,metrics,results,parity};
}
const split=dev?'dev':confirm?'confirm':initial?'holdout':'replay';
if(verify) {
  const file=output??'results/context-20261212/v2/'+split+'.json';
  const report=JSON.parse(readFileSync(file));
  assert.deepEqual(report,summarize(report.results,report.parity));
  if (!output && split==='replay') {
    const before=JSON.parse(readFileSync('results/context-20261212/v2/holdout.json'));
    assert.deepEqual(report.parity,before.parity);
    for(const [i,row] of report.results.entries()){
      const old=before.results[i];
      // The recovery change can only alter a previously empty semantic list.
      assert.deepEqual({...row,semantic:old.semantic.length?row.semantic:[]},old);
    }
  }
  console.log('Edge context verified',report.queries,'neutral',report.neutral);
} else await run();

async function run(){
  const clients={};
  const app=await serve({root:corpus,prefix:lock.prefix,vocabulary:{},trace:null,queryCache:256,
    model:'edge',translateDir:'.hub-cache/translate',vectorCache:'.hub-cache/vectors'});
  try{
    for(const mode of ['literal','hybrid','adaptive']){
      const client=new Client({name:'context-eval',version:'2'},{versionNegotiation:{mode:{pin:lock.mcp}}});
      clients[mode]=client;
      await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/'+mode)));
    }
    const listing=await new SkillsClient(clients.adaptive).list();
    const actual=new Map(listing.skills.map(item=>[item.uri,item]));
    assert.equal(actual.size,entries.length);
    for(const entry of entries) {
      assert.deepEqual(actual.get(entry.uri)?.frontmatter,entry.frontmatter);
      assert.deepEqual(actual.get(entry.uri)?.resources,entry.resources);
    }
    async function search(mode,query,context,rerank){
      const reply=await clients[mode].callTool({name:'search_skills',arguments:{query,context,rerank}});
      assert.ok(!reply.isError,reply.content[0].text);
      return JSON.parse(reply.content[0].text).map(row=>row.uri);
    }
    const results=[];
    for(const row of questions){
      const {query,context}=row;
      const literal=await search('literal',query);
      const hybrid=await search('hybrid',query);
      const appended=await search('hybrid',query+' '+context);
      const classic=await search('adaptive',query,context,'classic');
      const semantic=await search('adaptive',query,context,'semantic');
      results.push({...row,literal,hybrid,appended,classic,semantic});
    }
    const parity=[];
    if(!dev)for(const {query} of prior)parity.push({query,hybrid:await search('hybrid',query),
      semantic:await search('adaptive',query,undefined,'semantic')});
    const report=summarize(results,parity);
    const file=output??'.hub-cache/context-v2-'+split+'.json';
    mkdirSync(path.dirname(file),{recursive:true});
    writeFileSync(file,JSON.stringify(report,null,2)+'\n');
    console.table(Object.fromEntries(arms.map(a=>{
      const {firstByLanguage,firstByDomain,...metrics}=report.metrics[a];
      return [a,{...metrics,...firstByLanguage}];
    })));
  }finally{
    await Promise.all(Object.values(clients).map(c=>c.close()));
    await app.close();
  }
}
