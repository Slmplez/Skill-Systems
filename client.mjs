import {parseArgs} from 'node:util';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {writeFile} from 'node:fs/promises';
import {createReceipt,adaptiveInput} from './adaptive.mjs';

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  mode:{type:'string',default:'ranked'},port:{type:'string',default:'7319'},
  uri:{type:'string'},file:{type:'string'},read:{type:'string'},
  project:{type:'string'},context:{type:'string'},explain:{type:'boolean'},receipt:{type:'string'},rerank:{type:'string'}
}});
const port=Number(values.port);
if (!Number.isSafeInteger(port) || port<1 || port>65535) throw Error('Invalid loopback port');
if (!['literal','keyword','tagged','ranked','dense','hybrid','adaptive','select'].includes(values.mode)) throw Error('Unknown mode');
const selecting=values.mode==='select';
if(selecting && (values.uri || values.rerank || (values.read && values.read!=='1')))
  throw Error('Select takes a task and automatically chooses the ranker. Use --read 1 to read a selected skill.');
if (values.receipt && (!values.project || !(values.read || values.uri))) throw Error('A receipt needs --project and --read or --uri');
if ((values.context || values.explain || values.project || values.rerank) && values.mode!=='adaptive' && !selecting) throw Error('Use --mode adaptive or select for contextual search');
if (values.project!==undefined) adaptiveInput.shape.project.parse(values.project);
if (values.uri ? (positionals.length || values.read) : positionals.length!==1 ||
    (values.file && !values.read) || (values.read && !/^[1-5]$/.test(values.read))) {
  throw Error('Use "query" [--read 1..5] or --uri <skill-uri> [--file <relative-path>]');
}
const client=new Client({name:'hub-cli',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
try {
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+port+'/'+values.mode+'/cli')));
  let uri=values.uri;
  if (!uri) {
    const {project,context,explain,rerank}=values;
    const reply=await client.callTool({name:selecting?'select_skill':'search_skills',arguments:{query:positionals[0],project,context,explain,rerank}});
    if (reply.isError) throw Error(reply.content[0].text);
    const hits=JSON.parse(reply.content[0].text);
    if(selecting){
      if(values.read && hits.status==='selected')uri=hits.skill.uri;
      else console.log(JSON.stringify(hits,null,2));
    } else if (values.read) {
      uri=hits[Number(values.read)-1]?.uri;
      if (!uri) throw Error('No result at position '+values.read);
    } else console.log(JSON.stringify(hits,null,2));
  }
  if (uri) {
    const skills=new SkillsClient(client);
    const {skill}=await skills.get(uri);
    const file=await skills.read(skill,values.file,{cacheMode:'refresh'});
    if (!file.verified) throw Error('Skill file verification failed');
    if (values.receipt) {
      const receipt=createReceipt(skill,values.project);
      await writeFile(values.receipt,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
    }
    const content=file.text!==undefined ? {text:file.text} : {base64:Buffer.from(file.bytes).toString('base64')};
    console.log(JSON.stringify({uri,verified:true,file:values.file??'SKILL.md',...content},null,2));
  }
} finally {
  await client.close();
}
