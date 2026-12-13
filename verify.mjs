import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {serve} from './serve.mjs';
const root=await mkdtemp(path.join(os.tmpdir(),'hub-consistency-'));
const output=process.env.SKILLS_HUB_VERIFY_OUT ?? path.join(root,'results');
const results=[];
async function seed(source,word){
  const dir=path.join(root,source,'manual');
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'SKILL.md'),'---\nname: manual\ndescription: '+word+'\n---\nUse refs.md.\n');
  await writeFile(path.join(dir,'refs.md'),word);
}
const client=new Client({name:'consistency-check',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
let app;
try{
  await seed('north','amethyst');await seed('south','quartz');
  app=await serve({root,prefix:'fixture',trace:path.join(output,'check-wire.jsonl')});
  await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/keyword/check')));
  const skills=new SkillsClient(client);
  assert.ok(skills.supported);
  const list=await skills.list();assert.equal(list.skills.length,2);
  const uri=(source)=>'skill://fixture/'+source+'/manual/SKILL.md';
  async function search(word){
    const r=await client.callTool({name:'search_skills',arguments:{query:word}});
    return JSON.parse(r.content[0].text).map(x=>x.uri);
  }
  assert.deepEqual(await search('quartz'),[uri('south')]);
  const old=(await skills.get(uri('north'))).skill;
  assert.ok((await skills.read(old)).verified);
  assert.equal((await skills.read(old,'refs.md')).text,'amethyst');
  results.push('two same-named skills resolved independently; SKILL.md and attachment verified');
  await seed('north','topaz');
  await assert.rejects(()=>skills.read(old,'refs.md',{cacheMode:'refresh'}));
  await app.reload();
  assert.deepEqual(await search('amethyst'),[]);assert.deepEqual(await search('topaz'),[uri('north')]);
  const fresh=(await skills.get(uri('north'))).skill;
  assert.ok((await skills.read(fresh)).text.includes('topaz'));
  assert.equal((await skills.read(fresh,'refs.md')).text,'topaz');
  await assert.rejects(()=>skills.read(old,'refs.md',{cacheMode:'refresh'}));
  results.push('edits republished, old index term gone, stale attachment rejected before and after publication');
  await rm(path.join(root,'north'),{recursive:true});
  await app.reload();
  assert.deepEqual(await search('topaz'),[]);
  await assert.rejects(()=>skills.get(uri('north')));
  await assert.rejects(()=>client.readResource({uri:uri('north')},{cacheMode:'refresh'}));
  assert.equal((await skills.read((await skills.get(uri('south'))).skill,'refs.md')).text,'quartz');
  results.push('deleted URI absent from search/get/read; surviving same-named source readable');
  console.log(results);
  await writeFile(path.join(output,'consistency.json'),JSON.stringify(results,null,2));
}finally{
  await client.close();if(app)await app.close();await rm(root,{recursive:true,force:true});
}
