import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {snapshot} from '../../hub.mjs';
import {digest} from '../adapter.mjs';
import {chooseGuide,selectionPolicy} from './host.mjs';

const {values:{out,verify}}=parseArgs({options:{out:{type:'string'},verify:{type:'string'}}});
if(Boolean(out)===Boolean(verify))throw Error('Use --verify <recorded.json> or --out <new.json> for five live model calls');
if(out && existsSync(out))throw Error('Refusing to overwrite '+out);
const readJson=async file=>JSON.parse(await readFile(file,'utf8'));
const saved=verify?await readJson(verify):null;
const pilot='results/team-pilot-20261128/invoice/tools-delta';
const aware='results/team-pilot-20261128/invoice-aware/tools-delta';
const archived=verify && !existsSync(aware+'/fixture/catalog');
const {catalog}=archived?{catalog:{entries:[]}}:await snapshot(aware+'/fixture/catalog','library');
const byUri=new Map(catalog.entries.map(({uri,frontmatter:{name,description}})=>[uri,{uri,name,description}]));

function replay(answer,sha){
  return (_log,stage,instruction,context,schema)=>{
    assert.equal(stage,'choose');
    assert.equal(digest(instruction+'\n'+JSON.stringify(context)),sha,'prompt changed');
    assert.ok(schema.properties.uri.enum.includes(answer.uri));
    assert.equal(typeof answer.reason,'string');
    return answer;
  };
}

async function recorded(folder,index,skill,flags){
  const {identity:{task}}=await readJson(folder+'/run/request.json');
  const rows=(await readFile(folder+'/run/events.jsonl','utf8')).trim().split('\n').map(JSON.parse);
  const batch=rows.filter(row=>row.event==='candidates')[index];
  const {goal,inputs,expected}=rows.find(row=>row.stage==='route'&&row.answer.goal===batch.goal).answer;
  const need={goal,inputs,expected};
  const candidates=batch.presented.map(uri=>byUri.get(uri));
  assert.ok(candidates.length && candidates.every(Boolean));
  const {answer,promptSha256}=rows.filter(row=>row.stage==='choose')[index];
  const {capabilityAware,stepOnly}=selectionPolicy(flags);
  await chooseGuide(()=>{},task,need,candidates,capabilityAware,stepOnly,replay(answer,promptSha256));
  return {id:'recorded-'+(skill||'missing-word'),task,need,candidates,
    gold:skill?'skill://library/'+skill+'/SKILL.md':'',prior:answer.uri};
}

const [pdf,workbook,missing]=archived
  ?await readJson(new URL('./selection-cases.json',import.meta.url))
  :[await recorded(pilot,0,'pdf',{stepOnly:true}),
    await recorded(aware,1,'settlement',{capabilityAware:true}),
    await recorded('results/live/code-delta',2,'',{summaryOnly:true})];
const cases=[pdf,workbook,missing,{
  ...pdf,id:'fresh-zh-pdf',prior:undefined,candidates:pdf.candidates.toReversed(),
  task:'核对附件，交付结算表。只有差额不为零时才另写一份 Word 说明。',
  need:{...pdf.need,goal:'请把 PDF 中逐页列出的发票编号及金额整理成明细，按分计价，保留每条出处的页码和原文档校验值。'}
},{
  ...workbook,id:'fresh-en-workbook',prior:undefined,candidates:pdf.candidates.toReversed(),
  task:'Prepare the finance review file. Later we may need a Word note and a presentation.',
  need:{...workbook.need,goal:'Cross-check statement line amounts against the accounting ledger; prepare our finance team’s Excel settlement and a list of nonmatching entries.'}
}];

const report={date:new Date().toISOString().slice(0,10),cli:'0.166.0',model:'gpt-6.2-sol',policy:selectionPolicy().chooser,
  scope:'One online decision per fixed candidate list. First three lists replay the pilot or missing-guide run; fresh wordings are controlled probes with reversed pilot candidates. Historical choices are not paired reruns. No execution or retrieval quality score.',results:[]};
if(verify){
  for(const key of ['cli','model','policy'])assert.equal(saved[key],report[key]);
  assert.equal(saved.results.length,cases.length);
}
for(const [i,scenario] of cases.entries()){
  const {task,need,candidates,gold}=scenario;
  const log=[];
  const row=verify?saved.results[i]:null;
  if(verify)for(const key of Object.keys(scenario))assert.deepEqual(row[key],scenario[key]);
  const pick=await chooseGuide(event=>log.push(event),task,need,candidates,undefined,undefined,
    verify?replay(row.pick,row.promptSha256):undefined);
  if(!verify)assert.equal(log.length,1);
  const {promptSha256,usage,ms}=verify?row:log[0];
  assert.ok(usage.input_tokens>0 && usage.output_tokens>0 && Number.isFinite(ms) && ms>=0);
  const pass=pick.uri===gold;
  if(verify)assert.equal(row.pass,pass);
  report.results.push({...scenario,pick,pass,promptSha256,usage,ms});
  console.log(scenario.id,pick.uri||'noMatch',pass,ms+'ms',usage.input_tokens+' input tokens');
}
report.correct=report.results.filter(r=>r.pass).length;
if(verify)assert.equal(saved.correct,report.correct);
else await writeFile(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(verify?'Offline replay':'Live selection',report.correct+'/'+cases.length);
if(report.correct!==cases.length)process.exitCode=1;
