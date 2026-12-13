---
name: release-readiness-report
description: "Combine a dependency inventory and executed test results into a release readiness report. Use this for producing the final repository release-check report after parallel verification."
---

# release-readiness-report

Read committed deps.json and tests.json. Call buildReport to emit readiness.json. needsReview is true if either gate failed.
