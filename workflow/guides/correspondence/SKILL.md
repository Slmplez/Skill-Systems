---
name: correspondence
description: Draft a discrepancy correspondence letter citing the source document and page.
---
Report each signed difference and its source page.
```js
const paragraphs = input["differences.json"].map(d =>
  d.invoice + ": discrepancy " + d.delta + " cents; page " + d.page + "; source " + d.source);
return {outputs:{"explanation.docx":paragraphs},next:null};
```
