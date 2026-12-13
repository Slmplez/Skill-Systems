# Settlement column specification

The input detail file, `lines.json`, contains an array of records. Each record has `invoice` (invoice identifier), `cents` (integer amount in cents), `page` (one-based PDF page), and `source` (the lowercase SHA-256 digest of the original PDF bytes). The ledger maps invoice identifiers to integer amounts in cents.

Publish `summary.xlsx` with this header row in this order:

| invoice | invoice_cents | ledger_cents | delta_cents | matching_evidence_page | pdf_sha256 |
| --- | --- | --- | --- | --- | --- |

Each following row represents an invoice. Keep amount and page cells numeric. Preserve the complete digest in the last column.

Publish `differences.json` as an array of objects with the four fields `invoice`, `delta`, `page`, and `source`. Use the signed integer delta in cents and copy the source page and digest from the corresponding detail line.
