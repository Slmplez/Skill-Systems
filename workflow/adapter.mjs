import {spawnSync} from 'node:child_process';
import {appendFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {getQuickJS,shouldInterruptAfterDeadline} from 'quickjs-emscripten';

export const firstNeed={goal:'extract invoice identifiers cents PDF pages',inputs:[],expected:['lines.json','ledger.json']};
export const digest=data=>createHash('sha256').update(data).digest('hex');
export function documents(req) {
  const script=fileURLToPath(new URL('./documents.py',import.meta.url));
  const python=process.env.WORKFLOW_PYTHON;
  const proc=spawnSync(python??'uv',python?[script]:['run','--script',script],
    {input:JSON.stringify(req),encoding:'utf8',timeout:180000});
  if(proc.error || proc.status!==0)throw Error(proc.error?.message ?? proc.stderr);
  return JSON.parse(proc.stdout);
}
export async function connectAdapter(config){
  const client=new Client({name:'workflow-proof',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url)));
  const skills=new SkillsClient(client);
  const event=row=>appendFile(config.events,JSON.stringify(row)+'\n');
  return {
    close:()=>client.close(),
    async bind(need){
      const response=await client.callTool({name:'search_skills',arguments:{query:need.goal}});
      if(response.isError)throw Error('catalog query failed');
      const candidates=JSON.parse(response.content[0].text);
      await event({action:'search',goal:need.goal,uris:candidates.map(s=>s.uri)});
      if(!candidates.length)return null;
      const uri=candidates[0].uri;
      const {skill}=await skills.get(uri);
      const file=await skills.read(skill);
      if(!file.verified)throw Error('unverified guide');
      return {uri,body:Buffer.from(file.bytes).toString('utf8'),sha256:digest(file.bytes)};
    },
    async execute(binding,need,read){
      await event({action:'execute',uri:binding.uri,sha256:binding.sha256,inputs:need.inputs});
      const input=Object.create(null);
      if(!need.inputs.length){
        input.source=documents({op:'extract',pdf:config.pdf});
        if(input.source.sha256!==config.sourceDigest)throw Error('source changed');
        input.ledger=config.ledger;
      }
      for(const key of need.inputs)input[key]=JSON.parse(Buffer.from(await read(key)).toString('utf8'));
      const code=/^```js\r?\n([\s\S]*?)^```/m.exec(binding.body)?.[1];
      if(!code)throw Error('fixture has no executable guide block');
      // These three proof fixtures explicitly opt into this format.
      const js=await getQuickJS();
      const expression='JSON.stringify((function(input){\n'+code+'\n})('+JSON.stringify(input)+'))';
      const result=JSON.parse(js.evalCode(expression,{memoryLimitBytes:16*1024*1024,
        shouldInterrupt:shouldInterruptAfterDeadline(Date.now()+1000)}));
      const files=Object.create(null);
      for(const [key,value] of Object.entries(result.outputs)){
        if(key.endsWith('.json'))files[key]=Buffer.from(JSON.stringify(value));
        else if(key.endsWith('.xlsx'))files[key]=Buffer.from(documents({op:'xlsx',rows:value}),'base64');
        else if(key.endsWith('.docx'))files[key]=Buffer.from(documents({op:'docx',paragraphs:value}),'base64');
        else throw Error('unknown output format');
      }
      if(config.crash==='in-execute')process.exit(71);
      return {files,next:result.next};
    }
  };
}
