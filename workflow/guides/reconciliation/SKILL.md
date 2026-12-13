---
name: reconciliation
description: Reconcile amounts against a ledger and build a spreadsheet workbook and variance list.
---
The difference in cents is the invoice amount minus the ledger amount. Produce a letter only for discrepancies.
```js
const ledger = input["ledger.json"];
const rows = [["invoice","invoice_cents","ledger_cents","delta_cents","page","pdf_sha256"]];
const differences = [];
for (const line of input["lines.json"]) {
  const recorded = ledger[line.invoice];
  if (!Number.isSafeInteger(recorded)) throw Error("missing ledger entry");
  const delta = line.cents - recorded;
  rows.push([line.invoice,line.cents,recorded,delta,line.page,line.source]);
  if (delta) differences.push({...line,delta});
}
return {
  outputs:{"summary.xlsx":rows,"differences.json":differences},
  next:differences.length ? {
    goal:"draft discrepancy correspondence letter",inputs:["differences.json"],expected:["explanation.docx"]
  } : null
};
```
