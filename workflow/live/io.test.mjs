import test from 'node:test';
import assert from 'node:assert/strict';
import {makeIO} from './io.mjs';
import {validateExtractedLines} from './host.mjs';

test('empty extraction or untraceable invoice cannot become a committed business input',()=>{
  const input={'invoices.pdf':{pages:['INV-01 1234 cents'],sha256:'f'.repeat(64)}};
  const row={invoice:'INV-01',cents:1234,page:1,source:input['invoices.pdf'].sha256};
  const check=lines=>validateExtractedLines({'lines.json':Buffer.from(JSON.stringify(lines))},input);
  assert.doesNotThrow(()=>check([row]));
  for(const invalid of [[],[{...row,page:2}],[{...row,source:'different'}]])assert.throws(()=>check(invalid));
});

const config = {values: {invoice: {cents: 75}}, expected: ['result.json']};

test('tool actions and generated code see identical scoped data and produce identical bytes', async () => {
  const toolTrace = [], codeTrace = [];
  const tools = makeIO({...config, onCall: e => toolTrace.push(e)});
  const code = makeIO({...config, onCall: e => codeTrace.push(e)});
  const data = tools.call('read','invoice');
  tools.call('emit','result.json',[data.cents + 5]);
  await code.runCode('emit("result.json",[read("invoice").cents + 5])');
  assert.deepEqual(codeTrace, toolTrace);
  assert.deepEqual(code.outputs(), tools.outputs());
  assert.deepEqual(JSON.parse(code.outputs()['result.json']), [80]);
  data.cents = 0;
  assert.equal(tools.call('read','invoice').cents, 75);
});

test('file scopes and output formats apply equally inside the guest', async () => {
  const io = makeIO({values:{}, expected:['rows.xlsx','letter.docx']});
  assert.throws(() => io.call('write','x'), /Unknown tool/);
  assert.throws(() => io.call('read','__proto__'), /Undeclared/);
  await assert.rejects(io.runCode('read("secrets")'), /Undeclared/);
  await assert.rejects(io.runCode('emit("../escape",true)'), /Undeclared/);
  assert.throws(() => io.call('emit','rows.xlsx',[{a:1}]), /XLSX/);
  await assert.rejects(io.runCode('emit("letter.docx",{})'), /DOCX/);
  assert.throws(io.outputs, /Missing outputs/);
  io.call('emit','letter.docx',['message']);
  assert.throws(() => io.call('emit','letter.docx',['again']), /already/);
  assert.deepEqual(io.emitted(), ['letter.docx']);
});

test('a timed-out program rolls back its partial outputs', async () => {
  const io = makeIO(config);
  await assert.rejects(io.runCode('emit("result.json",0); while(true) {}'), /interrupt/i);
  assert.deepEqual(io.emitted(), []);
  await io.runCode('if(typeof process !== "undefined" || typeof fetch !== "undefined") throw Error("unexpected host"); emit("result.json",1)');
  assert.equal(JSON.parse(io.outputs()['result.json']), 1);
});
