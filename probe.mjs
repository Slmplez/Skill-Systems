import {readFile,writeFile} from 'node:fs/promises';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {loadSkills} from '@modelcontextprotocol/server/ext/skills/node';
import {buildIndex} from './hub.mjs';
const c=new Client({name:'catalog-probe',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
try{
  await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:7319/native/reference')));
  const res=await c.listResources();
  const sx=new SkillsClient(c), ext=await sx.list();
  const guide=ext.skills.find(s=>s.frontmatter.name==='pdf');
  const body=await sx.read(guide), attachment=await sx.read(guide,'FORMS.md');
  await writeFile('results/catalog.json',JSON.stringify({resources:res.resources.map(x=>x.uri),
    extension:ext.skills.map(x=>x.uri),verified:[body,attachment].map(x=>({uri:x.uri,verified:x.verified,bytes:x.bytes.length}))},null,2));
}finally{await c.close();}
const catalog=await loadSkills('.corpus/skills',{prefix:'anthropic'});
const tags=JSON.parse(await readFile('tags.json'));
const english=Object.fromEntries(Object.entries(tags).map(([k,v])=>[k,v.replace(/[^\x00-\x7f]/g,' ').trim()]));
const search=buildIndex(catalog.entries,true,english);
const tasks=JSON.parse(await readFile('tasks.json'));
await writeFile('results/english-tags.json',JSON.stringify(tasks.map(([id,q,target])=>({id,target,candidates:search(q).map(x=>x.name)})),null,2));
