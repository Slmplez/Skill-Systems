---
name: settlement
description: Reconcile invoice detail lines with the accounting ledger, calculate variances in integer cents, and deliver the finance team's Excel settlement workbook and discrepancy register.
---

# Invoice settlement

Use the extracted invoice lines and the supplied ledger to reconcile each invoice by its identifier. The signed variance is the invoice amount minus the ledger amount. Keep integer cents throughout the calculation and retain the source page and PDF digest with every row.

Before producing the workbook or discrepancy register, read the team's [settlement column specification](references/columns.md). The downstream accounts team imports the exact field names and column order from that specification.

Include every invoice in the workbook. Include only nonzero variances in the discrepancy register. When the two sources agree, the register is an empty array.
