import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {serve} from './serve.mjs';
import {openRegistry} from './registry.mjs';
import {openFeedback} from './feedback.mjs';
import {createReceipt,adaptiveIndex,versionOf} from './adaptive.mjs';
import {literalIndex,snapshot} from './hub.mjs';
import {selector} from './select.mjs';

test('a unique name wins, duplicate publishers and indistinguishable frameworks need clarification',async()=>{
  const entries=['manual','manual','react-state-management','angular-state-management'].map((name,i)=>({
    uri:'skill://source'+i+'/'+name+'/SKILL.md',frontmatter:{name,description:'Global state management'}
  }));
  const state={catalog:{entries},ranked:()=>entries.slice(2).map(({uri,frontmatter},i)=>({uri,...frontmatter,score:5-i}))};
  state.adaptive=adaptiveIndex(state);
  const select=selector(state);
  const same=await select({query:'manual'});
  assert.equal(same.status,'ambiguous');
  assert.equal(same.skill,null);
  assert.equal(same.options.length,2);
  assert.equal((await select({query:'React-state-management',context:'Angular'})).skill.uri,entries[2].uri);
  const query='set up global state management';
  assert.equal((await select({query})).status,'ambiguous');
  assert.equal((await select({query,context:'React'})).skill.name,'react-state-management');
  assert.equal((await select({query,context:'Angular'})).skill.name,'angular-state-management');
  assert.equal((await select({query,context:'Angular Universal'})).status,'no_match');
  assert.equal((await select({query,context:'Vue'})).skill,null);
});

test('select endpoint and CLI only read a confirmed single choice and avoid logging task text',async t=>{
  const dir=await directory();
  const trace=path.join(dir,'wire.jsonl');
  const app=await serve({trace});
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
  const run=async query=>JSON.parse((await promisify(execFile)(process.execPath,
    ['client.mjs','--mode','select','--port',new URL(app.url).port,query,'--read','1'],{windowsHide:true})).stdout);
  const wire=async()=> (await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal((await run('不要使用 PDF')).status,'no_match');
  assert.equal((await run('给我 PDF 和 Excel 各一份')).status,'ambiguous');
  assert.equal((await run('what is 2+2?')).status,'no_match');
  assert.equal((await run('zzzz-private-task')).status,'no_match');
  assert.ok(!(await wire()).some(r=>['skills/get','resources/read'].includes(r.method)));
  const result=await run('把 PDF 做成 PPT');
  assert.equal(result.verified,true);
  assert.match(result.uri,/\/pptx\/SKILL.md$/);
  assert.equal((await run('填写 PDF 表单')).verified,true);
  const rows=await wire();
  assert.equal(rows.filter(r=>r.method==='resources/read').length,2);
  assert.ok(rows.some(r=>r.name==='select_skill'&&r.selection==='ambiguous'&&!r.candidates.length));
  assert.doesNotMatch(JSON.stringify(rows),/zzzz-private-task/);
});

test('avoid assuming a specialist variant when the general guide also covers the request',async()=>{
  const entries=['table-import','table-import-streaming'].map(name=>({
    uri:'skill://example/'+name+'/SKILL.md',frontmatter:{name,description:'Import table rows'}
  }));
  const state={catalog:{entries},adaptive:async()=>[{...entries[1].frontmatter,uri:entries[1].uri,ranking:{adjusted:1}}]};
  const select=selector(state);
  assert.equal((await select({query:'Import table rows'})).reason,'specialization_unclear');
  assert.equal((await select({query:'Import streaming table rows'})).skill.uri,entries[1].uri);
});

test('literal snapshot uses a case-insensitive substring in either field, without remapping duplicate names',()=>{
  const entries=['left','right'].map(id=>({uri:'skill://'+id+'/books/SKILL.md',
    frontmatter:{name:'books',description:'A [PDF] guide for 账本'}}));
  const find=literalIndex(entries);
  entries[0].frontmatter.name='changed';
  assert.deepEqual(find('ooK').map(x=>x.uri),entries.map(x=>x.uri));
  assert.equal(find('[pdf]',1).length,1);
  assert.equal(find('账本').length,2);
  assert.deepEqual(find('books A'),[]);
  assert.deepEqual(find('.*'),[]);
  assert.deepEqual(find(' '),[]);
});

test('joint semantic search can recover a missing candidate and keeps ties, exact names and abstentions safe',async()=>{
  const rows=['manual','other','cloud'].map(name=>({uri:'skill://test/'+name+'/SKILL.md',name,description:'Guide',score:1}));
  const catalog={entries:rows.map(({uri,name,description})=>({uri,frontmatter:{name,description}}))};
  const hybrid=query=>query==='unknown'?[]:rows.slice(0,2);
  let calls=0;
  const search=adaptiveIndex({catalog,hybrid,contextual:key=>{
    calls++;
    assert.equal(JSON.parse(key)[1],'cloud');
    return {semantic:[rows[2],{...rows[0],score:0.5}],lexical:[rows[2]]};
  }});
  const options={context:'cloud',rerank:'semantic',explain:true};
  assert.deepEqual(await search({...options,query:'unknown'}),[]);
  assert.deepEqual((await search({...options,query:'show',context:undefined})).map(x=>x.name),['manual','other']);
  assert.equal(calls,0);
  const hits=await search({...options,query:'show'});
  assert.equal(hits.length,3);
  assert.equal(hits[0].name,'cloud');
  assert.equal(hits[0].ranking.baseRank,null);
  assert.equal(hits[0].ranking.similarity,1);
  assert.equal((await search({...options,query:'MANUAL'}))[0].name,'manual');
  await assert.rejects(adaptiveIndex({catalog,ranked:hybrid})({...options,query:'show'}),/embedding model/);
  const tied=adaptiveIndex({catalog,hybrid,contextual:()=>({semantic:rows,lexical:[]})});
  assert.ok((await tied({...options,query:'show'})).every(hit=>Number.isFinite(hit.ranking.adjusted)));
});

test('empty recall requires literal catalog support and task evidence before recovery',async()=>{
  const entries=['calendar','mail'].map(name=>({
    uri:'skill://example/'+name+'/SKILL.md',frontmatter:{name,description:'Organize meetings and reminders'}
  }));
  const registry={catalog:async()=>({entries})};
  const encoder={kind:'edge',dimensions:2,encode:async texts=>Float32Array.from(texts.flatMap(()=>[1,0]))};
  const translator={translate:async()=> 'organize meetings'};
  const state=await snapshot(null,null,{}, {registry,encoder,translator});
  const candidates=state.literal('reminders').map(hit=>({...hit,score:2}));
  state.hybrid=async query=>query.endsWith(' Calendar')?candidates:[];
  const search=adaptiveIndex(state);
  const options={rerank:'semantic',context:'Calendar',explain:true};
  const results=await search({...options,query:'安排会议'});
  assert.deepEqual(results.map(x=>x.name),['calendar']);
  assert.equal(results[0].ranking.recovered,true);
  assert.equal(results[0].ranking.baseRank,null);
  assert.deepEqual(await search({...options,query:'count apples'}),[]);
  assert.deepEqual(await search({...options,query:'organize meetings',context:'unknown'}),[]);
  assert.deepEqual(await search({...options,query:'organize meetings',rerank:'classic'}),[]);
});

const directory=()=>mkdtemp(path.join(os.tmpdir(),'hub-adaptive-'));
const entry={uri:'skill://example/pdf/SKILL.md',resources:[
  {uri:'skill://example/pdf/SKILL.md',digest:'main'},
  {uri:'skill://example/pdf/a.md',digest:'a'}
]};

test('project and complete manifest define a feedback scope, duplicate decisions cannot overwrite history',async t=>{
  const root=await directory();
  t.after(()=>rm(root,{recursive:true,force:true}));
  const receipt=createReceipt(entry,'账单');
  const db=openFeedback(root);
  try{
    assert.deepEqual(db.record(receipt,'pass'),{added:true,passed:1,failed:0});
    assert.deepEqual(db.record(receipt,'pass'),{added:false,passed:1,failed:0});
    assert.throws(()=>db.record(receipt,'fail'),/Conflicting/);
    assert.throws(()=>db.record({...receipt,project:'different'},'pass'),/Conflicting/);
    assert.throws(()=>db.record({...receipt,prompt:'raw text'},'pass'));
    assert.throws(()=>db.record(receipt,'read'));
    assert.equal(db.stats('other',entry.uri,receipt.version).passed,0);
    assert.equal(versionOf({...entry,resources:entry.resources.toReversed()}),receipt.version);
    const changed=versionOf({...entry,resources:[entry.resources[0],{...entry.resources[1],digest:'b'}]});
    assert.equal(db.stats(receipt.project,entry.uri,changed).passed,0);
    for(let i=0;i<50;i++) db.record({...receipt,id:randomUUID()},'fail');
  }finally{db.close();}
  const reopened=openFeedback(root);
  try{assert.deepEqual(reopened.stats('账单',entry.uri,receipt.version),{passed:0,failed:50});}
  finally{reopened.close();}
});

test('no context keeps the original order, exact names are protected and empty retrieval stays empty',async()=>{
  const hit=name=>({uri:'skill://example/'+name+'/SKILL.md',name,description:'database backup',score:2});
  const rows=[hit('postgres'),hit('mysql')];
  const state={ranked:query=>query==='empty'?[]:rows,
    catalog:{entries:rows.map(({uri,name,description})=>({uri,frontmatter:{name,description}}))}};
  const search=adaptiveIndex(state);
  assert.deepEqual((await search({query:'backup'})).map(r=>r.name),['postgres','mysql']);
  assert.equal((await search({query:'backup',context:'mysql'}))[0].name,'mysql');
  assert.equal((await search({query:'postgres',context:'mysql'}))[0].name,'postgres');
  assert.deepEqual(await search({query:'empty',context:'mysql'}),[]);
});

test('real HTTP, CLI and concurrent feedback share a versioned decision, even with a warm query cache',async t=>{
  const dir=await directory();
  let publisher,app,client;
  t.after(async()=>{
    await client?.close();
    await app?.close();
    publisher?.close();
    await rm(dir,{recursive:true,force:true});
  });
  const registry=path.join(dir,'catalog');
  const feedbackDir=path.join(dir,'ratings');
  const receipt=path.join(dir,'verified.json');
  const trace=path.join(dir,'wire.jsonl');
  const manual=path.join(dir,'manual');
  await mkdir(manual);
  await writeFile(path.join(manual,'SKILL.md'),'---\nname: manual\ndescription: reconcile payments\n---\nGuide');
  publisher=await openRegistry(registry);
  const a=await publisher.importSkill('a',manual);
  const b=await publisher.importSkill('b',manual);
  app=await serve({registry,feedbackDir,trace,queryCache:16});
  client=new Client({name:'test-adaptive',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/adaptive')));
  const call=args=>client.callTool({name:'search_skills',arguments:args});
  const query='reconcile confidential-text';
  async function search(project){
    const reply=await call({query,project,explain:true});
    assert.ok(!reply.isError,reply.content[0].text);
    return JSON.parse(reply.content[0].text);
  }
  assert.equal((await call({query,project:'../../other'})).isError,true);
  assert.equal((await call({query,context:'a'.repeat(257)})).isError,true);
  assert.deepEqual((await client.listTools()).tools.map(x=>x.name),['search_skills']);
  const project='private-project';
  assert.equal((await search(project))[0].uri,a.uri);
  const run=async (...args)=>JSON.parse((await promisify(execFile)(process.execPath,args,{
    env:{...process.env,SKILLS_HUB_FEEDBACK:feedbackDir},windowsHide:true
  })).stdout);
  const cli=['client.mjs','--mode','adaptive','--port',new URL(app.url).port,'--project',project];
  const selected=await run(...cli,query,'--read','2','--receipt',receipt);
  assert.equal(selected.uri,b.uri);
  assert.equal(selected.verified,true);
  const decision=JSON.parse(await readFile(receipt));
  assert.deepEqual(Object.keys(decision).sort(),['id','project','uri','version']);
  assert.equal((await search(project))[0].uri,a.uri,'reading is not a positive outcome');
  const reports=await Promise.all([run('feedback.mjs',receipt,'pass'),run('feedback.mjs',receipt,'pass')]);
  assert.equal(reports.filter(r=>r.added).length,1);
  const [first]=await search(project);
  assert.equal(first.uri,b.uri);
  assert.equal(first.ranking.baseRank,2);
  assert.equal(first.ranking.history,1/7);
  assert.equal((await search('another'))[0].uri,a.uri);
  assert.equal((await search())[0].uri,a.uri);
  await writeFile(path.join(manual,'extra.md'),'Changed attachment');
  const next=await publisher.importSkill('b',manual);
  const refreshed=await search(project);
  assert.equal(refreshed[0].uri,a.uri);
  assert.equal(refreshed[1].uri,next.uri);
  assert.equal(refreshed[1].ranking.history,0);
  publisher.activate(b.uri);
  assert.equal((await search(project))[0].uri,b.uri);
  assert.doesNotMatch(await readFile(trace,'utf8'),/confidential-text|private-project/);
});
