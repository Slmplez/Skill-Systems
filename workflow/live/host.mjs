import {readFile} from 'node:fs/promises';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {documents,digest} from '../adapter.mjs';
import {makeIO} from './io.mjs';
import {ask,shape,string,strings} from './model.mjs';
import {createReceipt} from '../../adaptive.mjs';

const products={
  'lines.json':'Normalized PDF detail array [{invoice,cents,page,source}]. page is 1-based; source is full PDF sha256.',
  'summary.xlsx':'Finance settlement workbook; rows of JSON scalar cells; use the published team column contract.',
  'differences.json':'Only nonzero signed differences, array of {invoice,delta,page,source}.',
  'explanation.docx':'Plain paragraph strings, cite each invoice ID, signed discrepancy in cents, page number and full PDF digest.'
};
const external={'invoices.pdf':'read returns {sha256,pages:string[]}, one text per page','ledger.json':'read returns {invoiceId: integer cents}'};
const signatures='read(key) returns JSON from declared inputs; emit(key,value) stages a JSON value, XLSX rows or DOCX paragraphs. Synchronous. No filesystem, network or other tools.';
export function validateExtractedLines(files,values){
  if(!files['lines.json'] || !values['invoices.pdf'])return;
  const lines=JSON.parse(Buffer.from(files['lines.json']).toString('utf8'));
  const pdf=values['invoices.pdf'];
  const sourced=r=>typeof r?.invoice==='string'&&r.invoice.trim().length>0&&
    Number.isSafeInteger(r.cents)&&Number.isInteger(r.page)&&r.page>=1&&r.page<=pdf.pages.length&&r.source===pdf.sha256;
  if(!Array.isArray(lines)||lines.length===0||!lines.every(sourced))throw Error('No usable, source-referenced invoice lines');
}
export async function decideNeed(log,task,view={revision:0,files:{}}){
  const facts={};
  for(const [key,file] of Object.entries(view.files)){
    facts[key]={committed:true};
    if(key.endsWith('.json')){
      const parsed=JSON.parse(await readFile(file,'utf8'));
      facts[key].records=Array.isArray(parsed)?parsed.length:Object.keys(parsed).length;
    }
  }
  const c={task,sourceFiles:external,committed:facts,outputContracts:products};
  const out=await ask(log,'route','Choose the next SINGLE capability needed or done. Express goal as a concise English skill search query. Declare exact filenames of required inputs and expected NEW outputs. Group workbook with its difference register in one reconciliation step. PDF normalization, spreadsheet reconciliation and Word correspondence are distinct capabilities. Decide from the request and committed file facts. No future speculative steps.',c,shape({goal:string,inputs:strings,expected:strings,done:{type:'boolean'}}));
  if(out.done)return null;
  if(!out.expected.length || !out.expected.every(k=>Object.hasOwn(products,k)&&!facts[k]) ||
    !out.inputs.every(k=>Object.hasOwn(external,k)||Object.hasOwn(facts,k)))throw Error('Model proposed an invalid step: '+JSON.stringify(out));
  return {goal:out.goal,inputs:out.inputs,expected:out.expected};
}

export function selectionPolicy({capabilityAware,stepOnly,summaryOnly}={}){
  if(summaryOnly && (stepOnly || capabilityAware)){
    throw Error('--summary-only cannot be combined with --step-only or --capability-aware');
  }
  const useDefault=!summaryOnly && stepOnly===undefined && capabilityAware===undefined;
  stepOnly ??= useDefault;
  capabilityAware ??= useDefault;
  const scope=stepOnly ? 'step-only' : 'summary-only';
  const chooser=capabilityAware ? (stepOnly ? 'step-with-capabilities' : 'capability-aware') : scope;
  return {chooser,stepOnly,capabilityAware};
}

export async function chooseGuide(log,task,need,candidates,capabilityAware,stepOnly,decide=ask){
  if(!candidates.length){
    const answer={uri:'',reason:'Search returned no candidates.'};
    log({event:'noCandidates',stage:'choose',answer});
    return answer;
  }
  const policy=selectionPolicy({capabilityAware,stepOnly});
  const context=policy.stepOnly?{need,candidates}:{task,need,candidates};
  if(policy.capabilityAware)context.hostCapabilities={
    inputTypes:Object.fromEntries(need.inputs.map(k=>[k,external[k]??products[k]])),
    outputTypes:Object.fromEntries(need.expected.map(k=>[k,products[k]])),
    divisionOfWork:'A guide supplies domain or document-format expertise. The host supplies decoding, page numbering, SHA-256, JSON mapping and file encoding. A guide need not mention host bookkeeping fields. Choose none if the domain or requested document format itself is unsupported by the guides.'
  };
  const allowed=['',...candidates.map(candidate=>candidate.uri)];
  const pick=await decide(log,'choose','Choose a guide for this single step by its description and deliverable format. An empty uri means none is suitable. Do not substitute a different document format. No default first result.',context,shape({uri:{type:'string',enum:allowed},reason:string}));
  if(!allowed.includes(pick.uri))throw Error('Unlisted model selection');
  return pick;
}
export async function host({task,mode,url,inputs,log,rankTest=false,interrupt=false,capabilityAware,stepOnly,decide=ask,discovery,onReceipt}){
  const client=new Client({name:'live-workflow',version:'0.1'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  const catalog=new SkillsClient(client);
  async function verified(skill,ref){
    const file=await catalog.read(skill,ref);
    if(!file.verified)throw Error('Unverified resource '+file.uri);
    const body=Buffer.from(file.bytes).toString('utf8');
    return {uri:file.uri,body,sha256:digest(body)};
  }
  return {
    close:()=>client.close(),externalInputs:Object.keys(external),
    route:view=>decideNeed(log,task,view),
    async bind(need){
      const result=await client.callTool({name:'search_skills',arguments:{...discovery,query:need.goal}});
      if(result.isError)throw Error('Catalog unavailable');
      const raw=JSON.parse(result.content[0].text);
      const candidates=[...raw];
      // Deliberate position challenge, performed only by the evaluation switch.
      if(rankTest && need.expected.includes('lines.json') && candidates.length>1){
        const i=candidates.findIndex(s=>s.name==='pdf');
        if(i>=0)candidates.splice(1,0,candidates.splice(i,1)[0]);
      }
      log({event:'candidates',goal:need.goal,raw:raw.map(s=>s.uri),presented:candidates.map(s=>s.uri)});
      const pick=await chooseGuide(log,task,need,candidates,capabilityAware,stepOnly,decide);
      if(!pick.uri)return null;
      const {skill}=await catalog.get(pick.uri);
      const main=await verified(skill);
      const md=skill.resources.filter(r=>r.uri!==pick.uri && r.uri.toLowerCase().endsWith('.md')).map(r=>r.uri);
      const attachments=[];
      if(md.length){
        const {uris}=await decide(log,'references','Choose only indispensable reference files from the manifest for this step. Follow required field or column specifications. Return [] when the main text and provided tools suffice.',{need,guide:main.body,available:md,signatures},shape({uris:strings}));
        for(const uri of new Set(uris)){
          if(!md.includes(uri))throw Error('Unlisted attachment '+uri);
          attachments.push(await verified(skill,uri));
        }
      }
      const binding={...main,attachments};
      const useCode=mode==='code'||(mode==='auto'&&!need.inputs.includes('invoices.pdf')&&(need.inputs.length>1||need.expected.length>1));
      if(useCode){
        const {source}=await ask(log,'generate','Write only a synchronous JavaScript function BODY (no exports, no markdown). Use only read and emit. Read all required inputs at runtime and emit every expected key. The registered host writers implement Office/PDF transport for you. Use the guide and attached team schema for business decisions; preserve original integer cents, page and digest. Do not invent input values.',context(binding,need),shape({source:string}));
        binding.program=source;
      }
      if(discovery?.project)binding.receipt=createReceipt(skill,discovery.project);
      return binding;
    },
    async execute(binding,need,read){
      if(binding.receipt){
        if(binding.receipt.project!==discovery?.project)throw Error('Project changed for pinned guide');
        await onReceipt?.(binding.receipt,need);
      }
      if(interrupt && binding.program!==undefined){
        log({event:'exitAfterPin',uri:binding.uri,program:digest(binding.program)});
        process.exit(73);
      }
      const values=Object.create(null);
      for(const key of need.inputs){
        if(Object.hasOwn(external,key)){
          const bytes=await readFile(inputs[key].path);
          if(digest(bytes)!==inputs[key].sha256)throw Error('Source file changed: '+key);
          values[key]=key==='invoices.pdf'?documents({op:'extract',pdf:inputs[key].path}):JSON.parse(bytes);
          if(key==='invoices.pdf' && values[key].sha256!==inputs[key].sha256)throw Error('PDF changed during read');
        }else values[key]=JSON.parse(Buffer.from(await read(key)).toString('utf8'));
      }
      const history=[];
      const io=makeIO({values,expected:need.expected,onCall:e=>{history.push(e);log({event:'operation',...e});}});
      log({event:'executing',uri:binding.uri,digest:binding.sha256,refs:binding.attachments.map(a=>({uri:a.uri,sha256:a.sha256})),programHash:binding.program?digest(binding.program):null,inputs:need.inputs,expected:need.expected});
      if(binding.program!==undefined)await io.runCode(binding.program);
      else{
        for(let turn=0;io.emitted().length<need.expected.length;turn++){
          if(turn>=12)throw Error('Step exceeded turn budget');
          const action=await ask(log,'tool','Call exactly ONE tool now. Each required input must be read before emitting outputs. Use only read or emit; for read, json is an empty string. For emit, json is a serialized JSON value. Previous successful actions and returned values appear in history; do not repeat them. The host handles workbook/Word encoding. Preserve exact identifiers, page and full source digest.',{...context(binding,need),history},shape({op:{type:'string',enum:['read','emit']},key:string,json:string}));
          io.call(action.op,action.key,action.op==='emit'?JSON.parse(action.json):undefined);
        }
      }
      const files=io.outputs();
      try{validateExtractedLines(files,values);}catch(error){
        log({event:'validationFailed',artifact:'lines.json',reason:error.message});
        throw error;
      }
      return {files,next:null,routeAfterCommit:true};
    }
  };
  function context(binding,need){
    return {task,need,signatures,inputTypes:Object.fromEntries(need.inputs.map(k=>[k,external[k]??products[k]])),
      outputTypes:Object.fromEntries(need.expected.map(k=>[k,products[k]])),guide:binding.body,references:binding.attachments.map(a=>a.body)};
  }
}
