import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {serve} from './serve.mjs';

const cli=fileURLToPath(new URL('./registry.mjs',import.meta.url));
const reference='references/tables/账单.md';
const version='2026-07-28';
const uris=entries=>entries.map(item=>item.uri).sort();

test('live registry publishes distinct heads and retains exact historical files over MCP HTTP',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'hub-registry-http-'));
  const registry=path.join(dir,'store');
  const trace=path.join(dir,'wire.jsonl');
  const vocabulary={'north/manual':'装订','south/manual':'校对'};
  const clients=[];
  let app;
  t.after(async()=>{
    await Promise.all(clients.map(client=>client.close()));
    await app?.close();
    await rm(dir,{recursive:true,force:true});
  });
  async function publish(source,description){
    const folder=path.join(dir,'skills',source,'manual');
    const body='---\nname: manual\ndescription: '+description+'\n---\nRead '+reference+'.\n';
    const contents=source+' '+description+' 参考表\n';
    await mkdir(path.join(folder,path.dirname(reference)),{recursive:true});
    await writeFile(path.join(folder,'SKILL.md'),body);
    await writeFile(path.join(folder,reference),contents);
    const {stdout}=await promisify(execFile)(process.execPath,[cli,'import',registry,source,folder]);
    const {uri}=JSON.parse(stdout);
    return {uri,body,contents,hit:{uri,name:'manual',description}};
  }
  async function connect(mode,run='registry'){
    const client=new Client({name:'registry-reader',version:'1'},{versionNegotiation:{mode:{pin:version}}});
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/'+mode+'/'+run)));
    const skills=new SkillsClient(client);
    assert.ok(skills.supported);
    const {tools}=await client.listTools();
    assert.deepEqual(tools.map(tool=>tool.name),mode==='native'?[]:['search_skills']);
    async function search(query){
      const result=await client.callTool({name:'search_skills',arguments:{query}});
      assert.ok(!result.isError);
      assert.equal(result.content[0].type,'text');
      return JSON.parse(result.content[0].text);
    }
    async function heads(){
      const listed=uris((await skills.list()).skills);
      assert.deepEqual(uris((await client.listResources({},{cacheMode:'refresh'})).resources),listed);
      return listed;
    }
    return {skills,search,heads};
  }
  app=await serve({registry,vocabulary,trace,queryCache:16});
  const native=await connect('native');
  assert.deepEqual(await native.heads(),[]);
  const [north,south]=await Promise.all([publish('north','amethyst'),publish('south','quartz')]);
  assert.notEqual(north.uri,south.uri);
  assert.deepEqual(await native.heads(),uris([north,south]));
  const pinned=(await native.skills.get(north.uri)).skill;
  const keyword=await connect('keyword');
  const tagged=await connect('tagged');
  const ranked=await connect('ranked');
  assert.deepEqual(await keyword.search('amethyst'),[north.hit]);
  assert.deepEqual(await keyword.search('装订'),[]);
  for(const reader of [tagged,ranked]){
    assert.deepEqual(uris(await reader.search('manual')),uris([north,south]));
    assert.deepEqual(await reader.search('装订'),[north.hit]);
    assert.deepEqual(await reader.search('校对'),[south.hit]);
  }

  const updated=await publish('north','topaz');
  assert.notEqual(updated.uri,north.uri);
  await rm(path.join(dir,'skills'),{recursive:true});
  for(const reader of [ranked,tagged,keyword]){
    assert.deepEqual(await reader.search('amethyst'),[]);
    assert.deepEqual(await reader.search('topaz'),[updated.hit]);
    if(reader!==keyword)assert.deepEqual(await reader.search('装订'),[updated.hit]);
  }
  assert.deepEqual(await native.heads(),uris([updated,south]));
  const fresh=await connect('native','after-update');
  for(const entry of [north,updated,south]){
    const {skill}=await fresh.skills.get(entry.uri);
    if(entry===north)assert.deepEqual(skill,pinned);
    for(const [ref,expected] of [[undefined,entry.body],[reference,entry.contents]]){
      const file=await fresh.skills.read(skill,ref,{cacheMode:'refresh'});
      assert.equal(file.verified,true);
      assert.equal(file.text,expected);
    }
  }
  const wire=(await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
  const reads=wire.filter(row=>row.run==='after-update'&&row.method==='resources/read');
  assert.equal(reads.length,6);
  assert.ok(reads.every(row=>row.version===version&&row.rpcVersion===version&&!row.error));
  assert.ok(pinned.resources.every(resource=>reads.some(row=>row.uri===resource.uri)));

  const runNode=async (...args)=>JSON.parse((await promisify(execFile)(process.execPath,args)).stdout);
  const query=(...args)=>runNode(fileURLToPath(new URL('./client.mjs',import.meta.url)),
    '--port',new URL(app.url).port,...args);
  assert.deepEqual(await query('topaz'),[updated.hit]);
  assert.deepEqual(await query('--uri',north.uri,'--file',reference),
    {uri:north.uri,verified:true,file:reference,text:north.contents});
  assert.equal((await runNode(cli,'list',registry)).filter(row=>row.active).length,2);
  await runNode(cli,'activate',registry,north.uri);
  assert.deepEqual(await ranked.search('topaz'),[]);
  assert.deepEqual(await query('amethyst','--read','1'),
    {uri:north.uri,verified:true,file:'SKILL.md',text:north.body});
  assert.equal((await query('--uri',updated.uri)).text,updated.body);
});
