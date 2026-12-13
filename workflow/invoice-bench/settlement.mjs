import {z} from 'zod';

// Excel guarantees 15 significant decimal digits for numeric cells.
const limit = 999_999_999_999_999;
const cents = z.int().min(-limit).max(limit);
const entry = z.strictObject({
  invoice: z.string().min(1).regex(/^[^=]/),
  invoice_cents: cents,
  ledger_cents: cents,
  source_page: z.int().positive().max(limit),
  pdf_sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export const settlementTool = {
  description: 'Save summary.xlsx from one named record per invoice. Supply integer cents and original PDF evidence. The exporter computes signed variances and writes the finance column layout.',
  inputSchema: z.strictObject({invoices: z.array(entry).min(1)}),
};

export function settlementRows(invoices) {
  const rows = [['invoice','invoice_cents','ledger_cents','delta_cents','matching_evidence_page','pdf_sha256']];
  const seen = new Set();
  for (const {invoice,invoice_cents,ledger_cents,source_page,pdf_sha256} of invoices) {
    if (seen.has(invoice)) throw Error('Duplicate invoice identifier: '+invoice);
    seen.add(invoice);
    const delta = invoice_cents - ledger_cents;
    if (Math.abs(delta) > limit) throw Error('Variance exceeds Excel numeric precision');
    rows.push([invoice,invoice_cents,ledger_cents,delta,source_page,pdf_sha256]);
  }
  return rows;
}
