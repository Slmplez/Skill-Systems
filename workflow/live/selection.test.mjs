import assert from 'node:assert/strict';
import {cp,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {serve} from '../../serve.mjs';
import {advance} from '../engine.mjs';
import {chooseGuide,host,selectionPolicy} from './host.mjs';
import {writeGuideReceipt} from './receipts.mjs';
import {openFeedback} from '../../feedback.mjs';

const task='Reconcile the invoices and prepare the workbook. Only for discrepancies, write a Word letter.';
const extraction={
  goal:'Normalize invoice PDF detail into JSON with integer cents, original page numbers, and full PDF SHA-256 digest',
  inputs:['invoices.pdf'], expected:['lines.json']
};
const reconciliation={
  goal:'Reconcile invoice line items against an accounting ledger and generate the finance settlement workbook and signed difference register',
  inputs:['lines.json','ledger.json'], expected:['summary.xlsx','differences.json']
};
const correspondence={
  goal:'Draft a Word explanation for each invoice discrepancy in the settlement',
  inputs:['differences.json'], expected:['explanation.docx']
};

async function fixture(t,decide,discovery){
  const dir=await mkdtemp(path.join(tmpdir(),'guide-selection-'));
  const root=path.join(dir,'catalog');
  const trace=path.join(dir,'wire.jsonl');
  const pdf=path.join(root,'pdf');
  await mkdir(pdf,{recursive:true});
  await writeFile(path.join(pdf,'SKILL.md'),'---\nname: pdf\ndescription: Extract text and tables from PDF files.\n---\nRead the pages.\n');
  await cp(new URL('./settlement/',import.meta.url),path.join(root,'settlement'),{recursive:true});
  const feedbackDir=discovery?path.join(dir,'ratings'):undefined;
  const app=await serve({root,prefix:'library',trace,feedbackDir});
  const events=[];
  const log=event=>events.push(event);
  const ports=await host({task,mode:'tools',url:app.url+(discovery?'/adaptive/live':'/keyword/live'),
    rankTest:true,log,decide,discovery,onReceipt:async(receipt,need)=>{
      await writeGuideReceipt(dir,log,receipt,need);
      throw Error('stop before model execution');
    }});
  t.after(async()=>{
    await ports.close();
    await app.close();
    await rm(dir,{recursive:true,force:true});
  });
  return {ports,dir,trace,events,feedbackDir};
}

test('adaptive workflow pins one verified receipt through retries without casting a vote',async t=>{
  const project='accounts';
  const uri='skill://library/settlement/SKILL.md';
  const {ports,dir,trace,events,feedbackDir}=await fixture(t,(_log,stage,_instruction,context)=>{
    if(stage==='references')return {uris:context.available};
    return {uri};
  },{project,context:'financial reconciliation'});
  const retry=()=>advance(path.join(dir,'state'),reconciliation,{...ports,externalInputs:[...ports.externalInputs,'lines.json']});
  await assert.rejects(retry(),/stop before model execution/);
  await assert.rejects(retry(),/stop before model execution/);
  const logs=events.filter(e=>e.event==='guideReceipt');
  assert.equal(logs.length,2);
  assert.deepEqual(logs[0],logs[1]);
  assert.equal(events.filter(e=>e.event==='candidates').length,1);
  assert.equal((await readdir(path.join(dir,'receipts'))).length,1);
  const receipt=JSON.parse(await readFile(path.join(dir,logs[0].file)));
  assert.equal(receipt.project,project);
  assert.equal(receipt.uri,uri);
  const db=openFeedback(feedbackDir);
  try{
    assert.deepEqual(db.stats(project,uri,receipt.version),{passed:0,failed:0});
    assert.equal(db.record(receipt,'fail').failed,1);
    assert.equal(db.record(receipt,'fail').added,false);
  }finally{db.close();}
  const wire=(await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(wire.some(row=>row.mode==='adaptive' && row.name==='search_skills'));
  assert.ok(wire.some(row=>row.uri?.endsWith('/columns.md')));
});

test('selection scopes the two pilot steps and reads the chosen guide plus its required attachment',async t=>{
  const {ports}=await fixture(t,(_log,stage,_instruction,context,schema)=>{
    if(stage==='references'){
      assert.deepEqual(context.available,['skill://library/settlement/references/columns.md']);
      return {uris:context.available};
    }
    assert.equal(stage,'choose');
    assert.ok(!Object.hasOwn(context,'task'));
    const {need,hostCapabilities,candidates}=context;
    assert.deepEqual(Object.keys(hostCapabilities.inputTypes),need.inputs);
    assert.deepEqual(Object.keys(hostCapabilities.outputTypes),need.expected);
    assert.deepEqual(schema.properties.uri.enum,['',...candidates.map(c=>c.uri)]);
    if(need.goal===extraction.goal){
      assert.match(hostCapabilities.divisionOfWork,/SHA-256/);
      assert.match(hostCapabilities.inputTypes['invoices.pdf'],/pages/);
      assert.equal(candidates[1].name,'pdf');
      return {uri:'skill://library/pdf/SKILL.md'};
    }
    assert.deepEqual(need,reconciliation);
    assert.doesNotMatch(JSON.stringify(hostCapabilities),/Word|explanation\.docx/);
    return {uri:'skill://library/settlement/SKILL.md'};
  });
  const pdf=await ports.bind(extraction);
  assert.match(pdf.body,/Read the pages/);
  const workbook=await ports.bind(reconciliation);
  assert.match(workbook.attachments[0].body,/matching_evidence_page/);
});

test('a missing Word guide can stop the workflow without reading an unrelated candidate',async t=>{
  const {ports,dir,trace}=await fixture(t,(_log,stage,_instruction,context)=>{
    assert.equal(stage,'choose');
    assert.ok(context.candidates.length>0);
    assert.ok(context.candidates.every(c=>c.name!=='docx'));
    return {uri:'',reason:'No Word guide.'};
  });
  const stopped=await advance(path.join(dir,'state'),correspondence,ports);
  assert.deepEqual(stopped,{status:'noMatch',revision:0,files:{}});
  const wire=(await readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(wire.some(row=>row.name==='search_skills'));
  assert.ok(!wire.some(row=>['resources/read','skills/get'].includes(row.method)));
});

test('no candidates skip the model and an unlisted selection is rejected',async t=>{
  const {ports,events}=await fixture(t,()=>({uri:'skill://library/absent/SKILL.md'}));
  assert.equal(await ports.bind({...correspondence,goal:'zzzzunmatchedzzzz'}),null);
  assert.equal(events.at(-1).event,'noCandidates');
  assert.equal(events.at(-1).answer.uri,'');
  assert.ok(!events.some(event=>event.event==='model'));
  await assert.rejects(ports.bind(correspondence),/Unlisted model selection/);
});

test('future requests cannot change the default choice context, and comparison modes remain explicit',async()=>{
  const candidates=[{uri:'skill://library/settlement/SKILL.md',name:'settlement',description:'Finance settlement'}];
  async function capture(request,flags){
    const {capabilityAware,stepOnly}=selectionPolicy(flags);
    let seen;
    await chooseGuide(()=>{},request,reconciliation,candidates,capabilityAware,stepOnly,
      (_log,_stage,_instruction,context)=>{seen=context;return {uri:''};});
    return seen;
  }
  const current=await capture(task,{});
  assert.ok(current.hostCapabilities);
  assert.deepEqual(current,await capture('核对账本。后续还要生成演示文稿。',{}));
  assert.deepEqual(current,await capture(task,{capabilityAware:true,stepOnly:true}));
  assert.deepEqual(await capture(task,{summaryOnly:true}),{task,need:reconciliation,candidates});
  assert.deepEqual(await capture(task,{stepOnly:true}),{need:reconciliation,candidates});
  assert.deepEqual(await capture(task,{capabilityAware:true}),{task,...current});
  assert.throws(()=>selectionPolicy({summaryOnly:true,stepOnly:true}),/cannot be combined/);
  assert.throws(()=>selectionPolicy({summaryOnly:true,capabilityAware:true}),/cannot be combined/);
});
