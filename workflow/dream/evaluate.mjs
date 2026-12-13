import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {appendFileSync, existsSync} from 'node:fs';
import {mkdir, readFile, writeFile, rename} from 'node:fs/promises';
import path from 'node:path';
import {snapshot} from '../../hub.mjs';
import {prepareFixtures, verifyFiles} from '../live/fixtures.mjs';
import {chooseGuide} from '../live/host.mjs';
import {changeDescription, digest} from './review.mjs';

const readJson = async file => JSON.parse(await readFile(file,'utf8'));
const readEvents = async file => (await readFile(file,'utf8').catch(error=>{
  if (error.code === 'ENOENT') return '';
  throw error;
})).trim().split('\n').filter(Boolean).map(JSON.parse);
const firstSkill = 'skill://library/pdf/SKILL.md';
const workbookSkill = 'skill://library/settlement/SKILL.md';
const columns = 'skill://library/settlement/references/columns.md';
const letterSkill = 'skill://library/docx/SKILL.md';

const policies = ['baseline','description','step-only'];
const compare = [
  {id:'clean', task:'Cross-check the invoice PDF with our accounts. Return the finance settlement workbook; if you find a variance, include a Word notice with its signed amount in cents, invoice ID, PDF page and full source digest.',
    entries:[['INV-31',3107],['INV-38',8890]], ledgerEntries:{'INV-31':3107,'INV-38':8890}},
  {id:'delta', task:'Check whether the attached invoice agrees with the ledger. Send me the team settlement workbook plus a separate Word explanation only for differences. Cite each invoice, signed cents, source PDF page and full SHA-256.',
    entries:[['INV-52',3501],['INV-63',10245]], ledgerEntries:{'INV-52':3558,'INV-63':10245}},
  {id:'missing', task:'Please verify the invoice documents against our accounting amounts and provide the team settlement Excel report. Prepare a Word explanation only if there is a variance, with signed cents, invoice, source page and full PDF digest.',
    entries:[['INV-71',7140],['INV-85',8473]], ledgerEntries:{'INV-71':7140,'INV-85':8473}}
];

function usage(rows) {
  const turns = rows.filter(e=>e.event==='model');
  return {
    turns:turns.length,
    input:turns.reduce((sum,e)=>sum+e.usage.input_tokens,0),
    cached:turns.reduce((sum,e)=>sum+e.usage.cached_input_tokens,0),
    output:turns.reduce((sum,e)=>sum+e.usage.output_tokens,0),
    modelMs:turns.reduce((sum,e)=>sum+e.ms,0)
  };
}
function processRun(args, dir) {
  return new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});
    proc.stdout.on('data', chunk=>appendFileSync(path.join(dir,'stdout.log'),chunk));
    proc.stderr.on('data', chunk=>appendFileSync(path.join(dir,'stderr.log'),chunk));
    proc.once('error',reject).once('close',resolve);
  });
}

async function holdout(root, proposal, baseCatalog, repeat, policy, test) {
  const dir=path.join(root,'holdout',String(repeat),policy,test.id);
  if (existsSync(path.join(dir,'result.json'))) return readJson(path.join(dir,'result.json'));
  await mkdir(dir,{recursive:true});
  const fixture=path.join(dir,'fixture');
  const prepared=path.join(dir,'prepared.json');
  const input=existsSync(prepared)?await readJson(prepared):await prepareFixtures(fixture,{...test,baseCatalog});
  const pdfSkill=path.join(input.catalog,'pdf');
  if(!existsSync(prepared)){
    if (test.id==='missing') {
      await rename(pdfSkill,path.join(dir,'fixture','withheld-pdf-'+Date.now()));
    }else if (policy==='description'){
      const file=path.join(pdfSkill,'SKILL.md');
      const original=await readFile(file,'utf8');
      assert.equal(digest(original),proposal.parentSha256);
      const changed=changeDescription(original,proposal.from,proposal.to);
      assert.equal(digest(changed),proposal.childSha256);
      await writeFile(file,changed);
    }
    await writeFile(prepared,JSON.stringify(input),{flag:'wx'});
  }
  const run=path.join(dir,'run');
  const started=performance.now();
  const code=await processRun(['workflow/live/run.mjs','--mode','auto','--rank-test','--task',test.task,
    '--pdf',input.pdf,'--ledger',input.ledger,'--catalog',input.catalog,'--out',run,
    policy==='step-only'?'--step-only':'--summary-only'],dir);
  const wallMs=Math.round(performance.now()-started);
  const rows=await readEvents(path.join(run,'events.jsonl'));
  const wire=await readEvents(path.join(run,'wire.jsonl'));
  const reads=wire.flatMap(e=>e.read ?? []);
  const view=existsSync(path.join(run,'view.json')) ? await readJson(path.join(run,'view.json')) : {};
  const first=rows.find(r=>r.event==='candidates');
  const picks=rows.filter(e=>e.stage==='choose').map(e=>e.answer);
  const expected=test.id==='delta'?[firstSkill,workbookSkill,letterSkill]:[firstSkill,workbookSkill];
  const correctFirst=picks[0]?.uri===firstSkill&&reads.includes(firstSkill);
  const allRequiredReads=expected.every(uri=>reads.includes(uri))&&reads.includes(columns);
  const onProtocol=wire.length>0&&wire.every(e=>e.version==='2026-07-28'&&e.rpcVersion===e.version);
  let pass=false, readback, failure;
  try{
    assert.equal(code,0,'host exited with '+code);
    assert.ok(onProtocol,'wrong MCP protocol');
    if(test.id==='missing'){
      assert.equal(view.status,'noMatch');
      assert.equal(view.revision,0);
      assert.equal(reads.length,0);
      assert.equal(picks[0]?.uri,'');
    }else{
      assert.equal(view.status,'done');
      readback=await verifyFiles(view.files,input);
      assert.ok(correctFirst && allRequiredReads,'required guide or attachment was not read');
    }
    pass=true;
  }catch(error){failure=error.message;}
  const result={repeat,policy,task:test.id,firstRank:first?.presented.indexOf(firstSkill)+1 || null,
    validWire:onProtocol,correctFirst,allRequiredReads,wrongWhenMissing:test.id==='missing'&&(picks.some(e=>e.uri)||reads.length>0),
    pass,status:view.status??'error',revision:view.revision??null,exitCode:code,reads,picks,readback,failure,wallMs,...usage(rows)};
  await writeFile(path.join(dir,'result.json'),JSON.stringify(result,null,2),{flag:'wx'});
  console.log(repeat,policy,test.id,result.status,result.pass,Math.round(wallMs/1000));
  return result;
}

async function exact(root, review, baseCatalog) {
  const dir=path.join(root,'exact');
  await mkdir(dir,{recursive:true});
  const fixture=await prepareFixtures(path.join(dir,'fixture'),{baseCatalog});
  const {catalog}=await snapshot(fixture.catalog,'library');
  const ids=review.evidence.refusal.candidates;
  const entries=ids.map(uri=>{
    const {frontmatter:{name,description}}=catalog.entries.find(s=>s.uri===uri);
    return {uri,name,description};
  });
  const task=review.evidence.refusal.task??(await readJson('results/live-repeat/code-delta/run/request.json')).identity.task;
  const need={goal:review.evidence.refusal.goal,inputs:['invoices.pdf'],expected:['lines.json']};
  const results=[];
  for(let repeat=1;repeat<=3;repeat++){
    await Promise.all(policies.map(async policy=>{
      const candidates=entries.map(entry=>policy==='description'&&entry.uri===firstSkill ?
        {...entry,description:review.proposal.to}:entry);
      const rows=[];
      const dest=path.join(dir,repeat+'-'+policy+'.json');
      if(existsSync(dest)){results.push(await readJson(dest));return;}
      const pick=await chooseGuide(row=>rows.push(row),task,need,candidates,false,policy==='step-only');
      const result={repeat,policy,pass:pick.uri===firstSkill,pick,...usage(rows),trace:rows};
      await writeFile(dest,JSON.stringify(result,null,2),{flag:'wx'});
      results.push(result);
    }));
  }
  await writeFile(path.join(dir,'comparison.json'),JSON.stringify(results,null,2));
  console.log('exact comparison saved');
}

const [command='holdout', output='results/dream', concurrencyArg='4', baseCatalog]=process.argv.slice(2);
const root=path.resolve(output);
const review=await readJson(path.join(root,'review.json'));
if(command==='exact') await exact(root,review,baseCatalog);
else if(command==='holdout'){
  const jobs=[1,2].flatMap(repeat=>compare.flatMap(test=>policies.map(policy=>[repeat,policy,test])));
  const results=[];
  const concurrency=Number(concurrencyArg);
  assert.ok(Number.isInteger(concurrency)&&concurrency>=1&&concurrency<=8);
  let next=0;
  await Promise.all(Array.from({length:concurrency},async()=>{
    while(next<jobs.length) results.push(await holdout(root,review.proposal,baseCatalog,...jobs[next++]));
  }));
  results.sort((a,b)=>a.policy.localeCompare(b.policy)||a.repeat-b.repeat||a.task.localeCompare(b.task));
  await writeFile(path.join(root,'holdout.json'),JSON.stringify(results,null,2));
}else throw Error('Expected exact or holdout');
