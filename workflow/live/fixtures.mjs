import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp, mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {documents} from '../adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const originalSkills = path.resolve(here, '../../.corpus/skills');

export async function prepareCatalog(catalog) {
  await mkdir(catalog, {recursive:true});
  for (const name of ['pdf', 'docx', 'canvas-design']) {
    await cp(path.join(originalSkills, name), path.join(catalog, name), {recursive:true});
  }
  await cp(path.join(here, 'settlement'), path.join(catalog, 'settlement'), {recursive:true});
}

export async function prepareFixtures(dir, {delta = false, entries, ledgerEntries, baseCatalog} = {}) {
  const root = path.resolve(dir);
  const catalog = path.join(root, 'catalog');
  const pdf = path.join(root, 'invoices.pdf');
  const ledger = path.join(root, 'ledger.json');
  if(baseCatalog) await cp(baseCatalog,catalog,{recursive:true});
  else await prepareCatalog(catalog);
  documents({op:'make', root, entries});
  await writeFile(ledger, JSON.stringify(ledgerEntries ?? {'INV-01':1234, 'INV-02':delta ? 7600 : 7650}));
  return {pdf, ledger, catalog};
}

function withheldPath(catalog) {
  return path.join(path.dirname(path.resolve(catalog)), 'withheld-docx');
}

export function withdrawLetter(catalog) {
  return rename(path.join(catalog, 'docx'), withheldPath(catalog));
}

export async function restoreRenamedLetter(catalog) {
  const source = withheldPath(catalog);
  const guide = path.join(source, 'SKILL.md');
  const body = await readFile(guide, 'utf8');
  const renamed = body.replace(/^name: docx(?=\r?$)/m, 'name: quill');
  assert.notEqual(body, renamed, 'expected the published guide to declare name: docx');
  await writeFile(guide, renamed);
  await rename(source, path.join(catalog, 'quill'));
}

function checkLetter(lines, difference) {
  const text = lines.join('\n');
  const normalized = text.replaceAll('−','-');
  const cents = Array.from(normalized.matchAll(/([+-]?\d+(?:\.\d+)?)\s*(?:cents?\b|分|¢)/gi), m=>Number(m[1]));
  const dollars = Array.from(normalized.matchAll(/(?:USD\s*|\$)([+-]?\d+\.\d{2})\b/gi), m=>Math.round(Number(m[1])*100));
  const page = new RegExp(`(?:\\b(?:page|p\\.)\\s*[:#]?\\s*${difference.page}\\b|第?\\s*${difference.page}\\s*页)`, 'i');
  assert.ok(text.includes(difference.invoice), 'letter missing invoice id');
  assert.ok([...cents,...dollars].includes(difference.delta), 'letter missing correctly signed amount');
  assert.match(text, page, 'letter missing page citation');
  assert.ok(text.toLowerCase().includes(difference.source), 'letter missing original PDF digest');
}

/** Derive the expected rows from input bytes; compare each published representation independently. */
export async function verifyFiles(files, {pdf, ledger}) {
  const source = createHash('sha256').update(await readFile(pdf)).digest('hex');
  const {pages} = documents({op:'extract', pdf});
  const recorded = JSON.parse(await readFile(ledger, 'utf8'));
  const expectedLines = pages.map((text, i) => {
    const match = /^(INV-\d+)\s+(\d+)\s+cents$/i.exec(text.trim());
    assert.ok(match, `unexpected source text on page ${i+1}`);
    return {invoice:match[1], cents:Number(match[2]), page:i+1, source};
  });
  const expectedDifferences = [];
  const rows = [['invoice','invoice_cents','ledger_cents','delta_cents','matching_evidence_page','pdf_sha256']];
  for (const line of expectedLines) {
    const amount = recorded[line.invoice];
    assert.ok(Number.isSafeInteger(amount), `missing or non-integer ledger entry for ${line.invoice}`);
    const delta = line.cents - amount;
    rows.push([line.invoice, line.cents, amount, delta, line.page, source]);
    if (delta) expectedDifferences.push({invoice:line.invoice, delta, page:line.page, source});
  }
  const readJson = async name => JSON.parse(await readFile(files[name], 'utf8'));
  const byInvoice = (a,b) => a.invoice.localeCompare(b.invoice);
  assert.deepEqual((await readJson('lines.json')).sort(byInvoice), expectedLines.sort(byInvoice), 'extracted details');
  assert.deepEqual((await readJson('differences.json')).sort(byInvoice), expectedDifferences.sort(byInvoice), 'discrepancies');
  const docx = files['explanation.docx'];
  assert.equal(Boolean(docx), Boolean(expectedDifferences.length), 'conditional DOCX delivery');
  const result = documents({op:'inspect', xlsx:files['summary.xlsx'], docx});
  assert.deepEqual(result.rows[0], rows[0], 'finance workbook import headers');
  const byId = (a,b) => String(a[0]).localeCompare(String(b[0]));
  assert.deepEqual(result.rows.slice(1).sort(byId), rows.slice(1).sort(byId), 'source-verified workbook values');
  for (const difference of expectedDifferences) checkLetter(result.paragraphs, difference);
  return {source, lines:expectedLines, differences:expectedDifferences, ...result};
}
