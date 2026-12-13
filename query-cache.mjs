import {hash} from 'node:crypto';

// A cache belongs to one method on one published snapshot. In-flight callers
// share the same inference. Errors are never retained for a subsequent request.
export function cacheSearch(search, capacity) {
  if (!Number.isSafeInteger(capacity) || capacity < 0) throw RangeError('Expected a nonnegative cache capacity');
  if (capacity === 0) return search;
  const recent = new Map();
  return (query, limit=5) => {
    const key = limit + ':' + hash('sha256', query);
    let result = recent.get(key);
    if (result) recent.delete(key);
    else {
      result = Promise.resolve().then(()=>search(query,limit)).catch(error=>{
        if (recent.get(key) === result) recent.delete(key);
        throw error;
      });
    }
    recent.set(key,result);
    if (recent.size>capacity) recent.delete(recent.keys().next().value);
    return result;
  };
}
