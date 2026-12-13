// Offline counterfactual at the host's order guard, using frozen plan bytes.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkUserOrder} from '../benchmark/request-analysis.mjs';

const read = file => JSON.parse(readFileSync(file));
const base = 'results/benchmark-auto-v0/';
const directory = 'runs/2/async-restart/generated/';
const original = read(base + directory + 'plan.json');
const repaired = read(base + 'async-replay/' + directory + 'plan.json');
const guard = read(base + 'guard-proof.json');
const parallel = base + 'runs/1/release-clean/generated/';
assert.equal(original.analysisSha256, repaired.analysisSha256);

function outcome(steps, order) {
  try {
    checkUserOrder(steps, order);
    return 'allow';
  } catch (error) {
    if (error.code !== 'USER_ORDER_VIOLATION') throw error;
    return 'block';
  }
}

const cases = [
  ['async-repaired', repaired, read(base + directory + 'request-order.json').order, 'block', 'allow'],
  ['missing-required-after', read(guard.source), guard.order.order, 'block', 'allow'],
  ['parallel', read(parallel + 'plan.json'), read(parallel + 'request-order.json').order, 'allow', 'allow'],
];
for (const [name, plan, order, savedExpected, derivedExpected] of cases) {
  const steps = plan.answer.steps;
  const inferred = steps.flatMap(step => step.after.map(id => ({
    before: steps.find(other => other.id === id).tool,
    after: step.tool
  })));
  const saved = outcome(steps, order);
  const derived = outcome(steps, inferred);
  assert.equal(saved, savedExpected);
  assert.equal(derived, derivedExpected);
  console.log(JSON.stringify({name, saved, derived}));
}
