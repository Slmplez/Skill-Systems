import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {digest} from './review.mjs';
import {catalogFingerprint} from './store.mjs';

const policies=['baseline','description','step-only'];
const taskIds=['clean','delta','missing'];

export async function evaluation(dir,{parentRoot,parent,candidate:testedCandidate}){
  const holdout=await readFile(path.join(dir,'holdout.json'));
  const exact=await readFile(path.join(dir,'exact','comparison.json'));
  const results=JSON.parse(holdout);
  const replay=JSON.parse(exact);
  assert.equal(results.length,18);
  assert.equal(replay.length,9);
  assert.equal(await catalogFingerprint(path.join(dir,'exact','fixture','catalog')),parent);
  const absent=await catalogFingerprint(parentRoot,{withoutPdf:true});
  for(const row of results){
    assert.ok(policies.includes(row.policy)&&taskIds.includes(row.task)&&[1,2].includes(row.repeat));
    const tested=path.join(dir,'holdout',String(row.repeat),row.policy,row.task,'fixture','catalog');
    assert.equal(await catalogFingerprint(tested),
      row.task==='missing'?absent:row.policy==='description'?testedCandidate:parent,'Tested catalog differs from reviewed version');
  }
  const groups={};
  for(const policy of policies){
    const rows=results.filter(row=>row.policy===policy);
    assert.deepEqual(rows.map(row=>row.repeat+':'+row.task).sort(),
      [1,2].flatMap(repeat=>taskIds.map(task=>repeat+':'+task)));
    const positive=rows.filter(row=>row.task!=='missing');
    const negative=rows.filter(row=>row.task==='missing');
    const probes=replay.filter(row=>row.policy===policy);
    assert.deepEqual(probes.map(row=>row.repeat).sort(),[1,2,3]);
    const average=key=>Math.round(rows.reduce((sum,row)=>sum+row[key],0)/rows.length);
    groups[policy]={
      sameCandidates:probes.filter(row=>row.pass).length,
      rankTwo:positive.filter(row=>row.firstRank===2).length,
      correctFirst:positive.filter(row=>row.correctFirst).length,
      allRequiredReads:positive.filter(row=>row.allRequiredReads).length,
      businessPass:positive.filter(row=>row.readback).length,
      accepted:positive.filter(row=>row.pass).length,
      wrongWhenMissing:negative.filter(row=>row.wrongWhenMissing).length,
      missingCorrect:negative.filter(row=>row.pass).length,
      averageInput:average('input'),
      averageCached:average('cached'),
      averageOutput:average('output'),
      averageModelMs:average('modelMs'),
      averageWallMs:average('wallMs')
    };
  }
  const base=groups.baseline;
  const candidate=groups.description;
  const checks={
    validProtocol:results.every(row=>row.validWire),
    allPositiveAccepted:candidate.accepted===4,
    noFalseSelection:candidate.missingCorrect===2 && candidate.wrongWhenMissing===0,
    noExactRegression:candidate.sameCandidates>=base.sameCandidates,
    improvesEndToEnd:candidate.accepted>base.accepted,
    improvesInitialSelection:candidate.correctFirst>base.correctFirst
  };
  return {
    decision:Object.values(checks).every(Boolean)?'eligible':'reject',
    checks,groups,
    inputs:{holdoutSha256:digest(holdout),exactSha256:digest(exact)}
  };
}
