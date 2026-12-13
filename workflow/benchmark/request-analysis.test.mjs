import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sha} from './common.mjs';
import {checkUserOrder,validateAnalysis} from './request-analysis.mjs';
import {tasks} from './tasks.mjs';

const request='先核对依赖清单和锁文件，再运行现有的 Node 回归测试。';
const order=[{before:'inspectDependencies',after:'runTests',evidence:request}];
const dependency={id:'deps',tool:'inspectDependencies',after:[]};
const testJob={id:'tests',tool:'runTests',after:[]};

test('returning the completed job result does not require a status transformation',()=>{
  const request=tasks.find(task=>task.id==='async-restart').request;
  const evidence='return the recorded test result after it finishes';
  const edge={before:'runTests',after:'summarizeStatus',evidence};
  assert.doesNotThrow(()=>checkUserOrder([testJob],[edge],request));
  for(const ambiguous of [
    request+' Also create a separate status summary.',
    'Summarize the release status, then '+request,
    request.replace('return the recorded','summarize and return the recorded')
  ]){
    assert.throws(()=>checkUserOrder([testJob],[edge],ambiguous),{code:'USER_ORDER_VIOLATION'});
  }
  assert.throws(()=>checkUserOrder([], [edge],request),{code:'USER_ORDER_VIOLATION'});
});

test('explicit order rejects a plan with independent root steps',()=>{
  assert.throws(()=>checkUserOrder([dependency,testJob],order),
    {code:'USER_ORDER_VIOLATION',message:/inspectDependencies to finish before runTests/});
});
test('transitive order is accepted and unconstrained steps can remain parallel',()=>{
  const middle={id:'mid',tool:'listTestScripts',after:['deps']};
  assert.doesNotThrow(()=>checkUserOrder([dependency,middle,{...testJob,after:['mid']}],order));
  assert.doesNotThrow(()=>checkUserOrder([dependency,testJob],[]));
});
test('order evidence is tied to an exact source request and literal quote',()=>{
  const record={requestSha256:sha(request),order};
  assert.equal(validateAnalysis(record,request),record);
  assert.throws(()=>validateAnalysis(record,request+'extra'),/does not match/);
  const paraphrase={...record,order:[{...order[0],evidence:'先测试再核对'}]};
  assert.throws(()=>validateAnalysis(paraphrase,request),/Invalid user order evidence/);
});
