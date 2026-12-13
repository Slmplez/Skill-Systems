---
name: extraction
description: Extract invoice identifiers and integer cents from PDF pages with source references.
---
Parse one invoice line per page. Carry the independent ledger forward unchanged.
```js
const lines = input.source.pages.map((text, i) => {
  const m = /^(INV-\d+) (\d+) cents$/.exec(text);
  if (!m) throw Error("unrecognized invoice on page " + (i+1));
  return {invoice:m[1], cents:Number(m[2]), page:i+1, source:input.source.sha256};
});
return {
  outputs:{"lines.json":lines, "ledger.json":input.ledger},
  next:{goal:"reconcile ledger build spreadsheet workbook",
        inputs:["lines.json","ledger.json"],expected:["summary.xlsx","differences.json"]}
};
```
