import http from 'node:http';
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {settlementRows,settlementTool} from './settlement.mjs';
import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
import {toNodeHandler} from '@modelcontextprotocol/node';
import {z} from 'zod';
import {snapshot,makeServer} from '../../hub.mjs';
import {documents,digest} from '../adapter.mjs';

const root = path.resolve(process.argv[2]);
const plan = JSON.parse(readFileSync(path.join(root,'plan.json')));
const fixed = plan.every(run => run.entry === 'settlement');
const library = !fixed && await snapshot(process.argv[3] ?? 'results/live/tools-clean/fixture/catalog','library');
const settlementUri = 'skill://library/settlement/SKILL.md';
const inline = plan.some(run=>run.arm==='inline') && await snapshot(path.join(root,'inline'),'library');
if(inline){
  const cards=state=>state.catalog.entries.map(({uri,frontmatter:{name,description}})=>[uri,name,description]).sort();
  if(JSON.stringify(cards(inline))!==JSON.stringify(cards(library)))throw Error('Candidate catalogs differ');
  // Replay one pre-existing development query's exact candidates for both layout arms.
  const history=readFileSync('results/invoice-system/runs/clean-2-auto/wire.jsonl','utf8').trim().split('\n').map(JSON.parse);
  const recorded=history.find(event=>event.request.params?.name==='search_skills');
  const query=recorded.request.params.arguments.query;
  const shown=JSON.parse(JSON.parse(recorded.response).result.content[0].text);
  for(const state of [library,inline]){
    if(JSON.stringify(state.keyword(query))!==JSON.stringify(shown))throw Error('Frozen search no longer reproduces');
    state.keyword=()=>shown;
  }
}
const empty = !fixed && await snapshot(path.join(root,'empty'),'library');
const handlers = new Map();
let missingGuide;
for (const {id,arm,task,folder,requireSettlementGuide,exportMode} of plan) {
  const inputs = path.join(root,'inputs',task);
  const output = path.join(root,folder);
  const catalog = arm === 'off' ? empty : arm === 'inline' ? inline : library;
  const guide = requireSettlementGuide && catalog?.catalog?.entries
    .find(entry => entry.uri === settlementUri)?.resources.find(file => file.uri === settlementUri);
  if (exportMode === 'standard' && !guide) missingGuide = settlementUri;
  let guideRead = false;
  function recordRead(request, response) {
    if (!guide || request.method !== 'resources/read' || request.params?.uri !== guide.uri) return;
    const file = JSON.parse(response).result?.contents?.find(item => item.uri === guide.uri);
    if (typeof file?.text === 'string' && 'sha256:' + digest(file.text) === guide.digest) guideRead = true;
  }
  const handler = createMcpHandler(() => {
    const server = fixed ? new McpServer({name:'settlement',version:'1.0.0'}) : makeServer(catalog,'keyword');
    const result = data => ({content:[{type:'text',text:JSON.stringify(data)}]});
    server.registerTool('read_inputs',{description:'Read attached PDF page text, SHA-256 of its original bytes, and accounting ledger (integer cents).',inputSchema:z.object({})},()=>{
      return result({...documents({op:'extract',pdf:path.join(inputs,'invoices.pdf')}),
        ledger:JSON.parse(readFileSync(path.join(inputs,'ledger.json')))});
    });
    function save(rows) {
      if (requireSettlementGuide && !guideRead) {
        throw Error(guide ? 'Read required guide before saving: ' + settlementUri
          : 'Required guide unavailable: ' + settlementUri);
      }
      const bytes=Buffer.from(documents({op:'xlsx',rows}),'base64');
      writeFileSync(path.join(output,'summary.xlsx'),bytes);
      return result({saved:'summary.xlsx',bytes:bytes.length});
    }
    if (arm === 'structured') {
      server.registerTool('save_workbook',settlementTool,({invoices})=>save(settlementRows(invoices)));
    } else {
      server.registerTool('save_workbook',{description:'Save summary.xlsx. Supply the complete active sheet, including its header, as rows of cells.',inputSchema:z.object({rows:z.array(z.array(z.union([z.string(),z.number(),z.null()]))).min(1)})},({rows})=>save(rows));
    }
    return server;
  },{responseMode:'json'});
  handlers.set('/'+id,{handler,output,calls:0,recordRead,
    get settlementGuideRead(){return exportMode === 'standard' ? guideRead : undefined;}});
}
const listener=http.createServer(toNodeHandler({async fetch(req){
  const run=handlers.get(new URL(req.url).pathname);
  if(!run) return new Response('',{status:404});
  const request=await req.clone().json();
  const limited=['tools/call','resources/read','skills/get','skills/list','resources/list','skills/read'].includes(request.method) && ++run.calls>20;
  const res=limited?new Response('call limit',{status:429}):await run.handler.fetch(req);
  const response=await res.clone().text();
  if (res.ok && res.headers.get('content-type')?.includes('application/json')) run.recordRead(request,response);
  appendFileSync(path.join(run.output,'wire.jsonl'),JSON.stringify({at:new Date().toISOString(),request,status:res.status,response,settlementGuideRead:run.settlementGuideRead})+'\n');
  return res;
}}));
if (missingGuide) console.log(JSON.stringify({missingGuide}));
else listener.listen(0,'127.0.0.1',()=>console.log(listener.address().port));
