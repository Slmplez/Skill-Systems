import {ask,shape,string,strings} from '../live/model.mjs';
import {sha} from './common.mjs';
import {specs} from './tasks.mjs';

export const capabilities=Object.entries(specs).map(([tool,spec])=>({
  tool,requires:spec.requires,produces:spec.produces,async:!!spec.async
}));
const operation={type:'string',enum:Object.keys(specs)};
const orderSchema={type:'array',items:shape({before:operation,after:operation,evidence:string})};

// Recognize a complete, single-action request. Matching the evidence fragment alone
// could discard a separate reporting requirement elsewhere in the user's request.
const runTestsClause=/^(?:please )?run (?:this repository['’]s |the )?(?:existing )?(?:offline )?(?:node )?(?:regression )?tests?(?: as a background job| in the background)?(?:,? and|,? then) $/i;
const returnResultClause=/^return (?:the |its )?(?:recorded )?(?:test results?|tests\.json)(?: (?:after|once) (?:it|the job) (?:finishes|completes))?$/i;

export function returnsTestArtifact(request,edge){
  if(edge.before!=='runTests'||edge.after!=='summarizeStatus'||
    !specs.runTests.async||specs.runTests.produces!=='tests.json'||!request)return false;
  const text=request.trim().replace(/[.!]$/,'');
  const start=text.search(/\breturn\b/i);
  if(start<0||!runTestsClause.test(text.slice(0,start)))return false;
  const delivery=text.slice(start);
  return returnResultClause.test(delivery)&&edge.evidence?.replace(/[.!]$/,'')===delivery;
}

export function validateAnalysis(record,request){
  if(record?.requestSha256!==sha(request)||!Array.isArray(record.order)){
    throw Error('Request analysis does not match the original task');
  }
  for(const edge of record.order){
    if(!Object.hasOwn(specs,edge.before)||!Object.hasOwn(specs,edge.after)||edge.before===edge.after||
      typeof edge.evidence!=='string'||!edge.evidence.trim()||!request.includes(edge.evidence)){
      throw Error('Invalid user order evidence in request analysis');
    }
  }
  return record;
}

export async function analyzeRequest(log,request,{repository,includeQueries=true}={}){
  const instructions='Identify only explicit user instructions that require one tool step to finish before another starts. Output before and after as registered tool names and a verbatim substring of the request as evidence. Ordinary task lists, the order of values inside a file, and implied data dependencies do not count. Use an empty order array if the user did not specify execution order.';
  const schema=includeQueries?shape({queries:strings,order:orderSchema}):shape({order:orderSchema});
  const answer=await ask(log,includeQueries?'analyze-request':'extract-order',instructions+(includeQueries?
    ' Also generate concise search queries for the individual skills needed, including any conditional capability. Use normal search terms rather than tool identifiers. Use the user language or English keywords as appropriate. Return 1 to 8 queries. When no capability is known, search for the capability described in the request.':''),
    {request,repository,capabilities,asyncCompletion:'An async step waits for its job and returns its declared artifact. Returning that result unchanged is part of that step. A separately requested transformation is another action.'},schema);
  const record={requestSha256:sha(request),order:answer.order};
  if(includeQueries){
    record.queries=[...new Set(answer.queries.map(query=>query.trim()))];
    if(!record.queries.length||record.queries.length>8||record.queries.some(query=>!query||query.length>1000)){
      throw Error('Model generated an invalid query list');
    }
  }
  return validateAnalysis(record,request);
}

export function checkUserOrder(steps,order,request){
  const byId=new Map(steps.map(step=>[step.id,step]));
  const byTool=new Map(steps.map(step=>[step.tool,step]));
  function predecessors(step){
    const visited=new Set();
    const pending=[...step.after];
    while(pending.length){
      const id=pending.pop();
      if(visited.has(id))continue;
      visited.add(id);
      if(byId.has(id))pending.push(...byId.get(id).after);
    }
    return visited;
  }
  for(const edge of order){
    const first=byTool.get(edge.before);
    const second=byTool.get(edge.after);
    if(first&&!second&&returnsTestArtifact(request,edge))continue;
    if(!first||!second||!predecessors(second).has(first.id)){
      const error=Error('User order requires '+edge.before+' to finish before '+edge.after+': '+edge.evidence);
      error.code='USER_ORDER_VIOLATION';
      throw error;
    }
  }
}
