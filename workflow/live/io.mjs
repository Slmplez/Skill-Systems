import {createHash} from 'node:crypto';
import {getQuickJS, shouldInterruptAfterDeadline} from 'quickjs-emscripten';
import {documents} from '../adapter.mjs';

const capBytes = 512 * 1024;
const maxCalls = 64;
const formats = ['.json', '.xlsx', '.docx'];

function serialized(value) {
  const text = JSON.stringify(value);
  if (text === undefined || Buffer.byteLength(text) > capBytes) {
    throw Error('Expected a JSON value within the per-call byte limit');
  }
  return text;
}

function validateDocument(key, value) {
  if (key.endsWith('.docx') &&
      !(Array.isArray(value) && value.length && value.every(line => typeof line === 'string'))) {
    throw Error('DOCX requires a nonempty string array of paragraphs');
  }
  if (key.endsWith('.xlsx')) {
    const cell = item => item === null || ['boolean','string'].includes(typeof item) || Number.isFinite(item);
    if (!(Array.isArray(value) && value.length && value.every(row => Array.isArray(row) && row.every(cell)))) {
      throw Error('XLSX requires a nonempty array of rows of scalar cells');
    }
  }
}

export function makeIO({values, expected, onCall = () => {}}) {
  const available = new Map(Object.entries(values).map(([key,val]) => [key, serialized(val)]));
  const writable = new Set(expected);
  const staged = new Map();
  let attempts = 0;
  for (const key of writable) {
    if (available.has(key) || !formats.some(suffix => key.endsWith(suffix))) {
      throw Error('Invalid output declaration: ' + key);
    }
  }
  function call(op, key, value) {
    if (++attempts > maxCalls) throw Error('Step exceeded its tool call budget');
    let text;
    if (op === 'read') {
      if (!available.has(key)) throw Error('Undeclared input: ' + key);
      text = available.get(key);
    } else if (op === 'emit') {
      if (!writable.has(key)) throw Error('Undeclared output: ' + key);
      if (staged.has(key)) throw Error('Output already emitted: ' + key);
      text = serialized(value);
      validateDocument(key, JSON.parse(text));
      staged.set(key, text);
    } else {
      throw Error('Unknown tool: ' + op);
    }
    const payload = JSON.parse(text);
    onCall({op, key, value: payload, bytes: Buffer.byteLength(text),
      sha256: createHash('sha256').update(text).digest('hex')});
    return op === 'read' ? JSON.parse(text) : {emitted: key};
  }
  async function runCode(source) {
    if (typeof source !== 'string' || Buffer.byteLength(source) > 65536) throw Error('Invalid JS body');
    const before = new Set(staged.keys());
    const js = await getQuickJS();
    const rt = js.newRuntime();
    rt.setMemoryLimit(16 * 1024 * 1024);
    rt.setMaxStackSize(320 * 1024);
    rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 1000));
    const ctx = rt.newContext();
    try {
      const bridge = ctx.newFunction('tool', (operation, name, jsonValue) => {
        const op = ctx.getString(operation), key = ctx.getString(name);
        const input = op === 'emit' ? JSON.parse(ctx.getString(jsonValue)) : undefined;
        return ctx.newString(JSON.stringify(call(op, key, input)));
      });
      bridge.consume(h => ctx.setProp(ctx.global, '__tool', h));
      const program = `(function(){
        "use strict";
        const read = key => JSON.parse(__tool("read", key));
        const emit = (key, value) => JSON.parse(__tool("emit", key, JSON.stringify(value)));
        ${source}
      })()`;
      ctx.unwrapResult(ctx.evalCode(program, 'step.js', {type: 'global'})).dispose();
    } catch (err) {
      for (const key of staged.keys()) if (!before.has(key)) staged.delete(key);
      throw err;
    } finally {
      ctx.dispose();
      rt.dispose();
    }
  }
  function outputs() {
    if (staged.size !== writable.size) {
      throw Error('Missing outputs: ' + [...writable].filter(k => !staged.has(k)).join(', '));
    }
    const files = Object.create(null);
    for (const [key, text] of staged) {
      if (key.endsWith('.json')) files[key] = Buffer.from(text);
      else {
        const value = JSON.parse(text);
        const job = key.endsWith('.xlsx') ? {op:'xlsx', rows:value} : {op:'docx', paragraphs:value};
        files[key] = Buffer.from(documents(job), 'base64');
      }
    }
    return files;
  }
  return {call, runCode, outputs, emitted: () => [...staged.keys()]};
}
