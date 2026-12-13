---
name: dependency-inventory
description: "Inspect release dependencies and npm lockfile consistency in a local JavaScript repository. Read package.json and package-lock.json and publish a dependency inventory for release checks. Use this for dependency manifest or lockfile audits before release."
---

# dependency-inventory

Call inspectDependencies to compare package dependencies and versions to the lockfile root. Emit Profile deps.json. Leave files untouched.
