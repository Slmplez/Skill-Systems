// Isolate the execution decision for a single already-specified output operation.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {ask,shape,string} from './model.mjs';
import {makeIO} from './io.mjs';
const mode=process.argv[2], out=path.resolve(process.argv[3]??'results/live','single-'+mode);
assert.ok(['tools','code'].includes(mode));
await mkdir(out);
const line='Invoice INV-02: approved difference +50 cents, source page 2.';
const task='Save the following approved sentence verbatim as note.docx with exactly one paragraph: '+line;
const log=r=>appendFileSync(path.join(out,'events.jsonl'),JSON.stringify(r)+'\n');
const io=makeIO({values:{},expected:['note.docx'],onCall:log});
const context={task,guide:await readFile('.corpus/skills/docx/SKILL.md','utf8'),signatures:'emit(key,value): stage a DOCX using an array of plain paragraph strings. No input file reads needed.'};
if(mode==='code'){
  const {source}=await ask(log,'generate','Return a JavaScript function BODY using only the supplied capability. Use exact user text.',context,shape({source:string}));
  await io.runCode(source);
}else{
  const {op,key,json}=await ask(log,'tool','Return a single tool invocation; json is a serialized JSON value.',context,shape({op:{type:'string',enum:['emit']},key:string,json:string}));
  io.call(op,key,JSON.parse(json));
}
const dest=path.join(out,'note.docx');
await writeFile(dest,io.outputs()['note.docx']);
const python=process.env.WORKFLOW_PYTHON;
const inspect=['-c','import sys,json;from docx import Document;print(json.dumps([p.text for p in Document(sys.argv[1]).paragraphs]))',dest];
const check=spawnSync(python??'uv',python?inspect:['run','--with','python-docx==1.2.0','python',...inspect],{encoding:'utf8'});
assert.equal(check.status,0,check.stderr);
assert.deepEqual(JSON.parse(check.stdout),[line]);
await writeFile(path.join(out,'verified.json'),JSON.stringify({mode,paragraphs:[line]}));
