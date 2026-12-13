import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementRows,settlementTool} from './settlement.mjs';

const hash='a'.repeat(64);
const a={pdf_sha256:hash,source_page:1,ledger_cents:1184,invoice:'INV-01',invoice_cents:1234};
const b={invoice:'INV-02',source_page:2,invoice_cents:7650,pdf_sha256:hash,ledger_cents:7700};
const parse=invoices=>settlementTool.inputSchema.parse({invoices}).invoices;

test('the exporter maps named fields and preserves both offsetting variances',()=>{
  assert.deepEqual(settlementRows(parse([b,a])),[
    ['invoice','invoice_cents','ledger_cents','delta_cents','matching_evidence_page','pdf_sha256'],
    ['INV-02',7650,7700,-50,2,hash],['INV-01',1234,1184,50,1,hash],
  ]);
});

test('rejects manual variances, fractional cents, duplicates and oversized differences',()=>{
  assert.throws(()=>parse([{...a,delta_cents:0}]));
  assert.throws(()=>parse([{...a,invoice_cents:12.34}]));
  assert.throws(()=>settlementRows(parse([a,a])),/Duplicate/);
  assert.throws(()=>settlementRows(parse([{...a,invoice_cents:999999999999999,ledger_cents:-1}])),/precision/);
});
