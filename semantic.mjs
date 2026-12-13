import {spawn} from 'node:child_process';
import {hash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

// Weighted reciprocal rank fusion keeps the different score scales independent.
// A translated query supplements the original lexical list. SkillRet understands
// Chinese directly, so its dense query never needs a round trip through English.
export function hybridIndex(ranked, dense, kind, translator) {
  return async function search(query, limit=5) {
    const original = ranked(query, 50);
    const exact = original.find(hit => hit.name.toLowerCase() === query.trim().toLowerCase());
    const strong = (original[0]?.score ?? 0) >= 26;
    const han = /\p{Script=Han}/u.test(query);
    const translate = translator && han && query.length <= 480 && (kind === 'edge' || !strong);
    const text = translate ? await translator.translate(query) : query;
    const translated = text !== query ? ranked(text, 50) : [];
    const semantic = await dense(kind === 'skillret' ? query : text, 50);
    const best = semantic[0]?.score ?? 0;
    const confident = kind === 'skillret' ? best - (semantic.at(-1)?.score ?? 0) >= 0.16
      : best >= (kind === 'edge' ? 0.70 : 0.86);
    // Calibrated for a large catalog. A small catalog cannot supply a 50th neighbor.
    // A detailed cross-language request can have little word overlap with English descriptions.
    const detailed = han && query.replace(/\s/g, '').length >= 30;
    if (!exact && !strong && (translated[0]?.score ?? 0) < 26 && !confident && !detailed && semantic.length === 50) return [];
    return fuse([[original, strong ? 1.6 : 0.35], [translated, 0.9],
      [semantic, kind === 'skillret' ? 1.6 : 1], [exact ? [exact] : [], 4]], limit);
  };
}

function fuse(lists, limit) {
  const merged = new Map();
  for (const [ranking, weight] of lists) {
    ranking.forEach((hit, i) => {
      const score = (merged.get(hit.uri)?.score ?? 0) + weight / (4 + i);
      merged.set(hit.uri, {...hit, score});
    });
  }
  return [...merged.values()].sort((a,b) => b.score-a.score).slice(0,limit);
}
const localPython = process.platform === 'win32' ? '.hub-cache/venv/Scripts/python.exe' : '.hub-cache/venv/bin/python';

export function startEncoder(directory, kind='e5') {
  if (!['e5','edge','skillret'].includes(kind)) throw Error('Unknown embedding model: ' + kind);
  const gpu = kind === 'skillret';
  const dimensions = gpu ? 1024 : 384;
  directory ??= '.hub-cache/' + (gpu ? 'skillret-embed' : kind);
  const env = gpu ? path.join(directory, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python') : localPython;
  const python = process.env.SKILLS_HUB_PYTHON || (existsSync(env) ? env : 'python');
  const child = spawn(python, ['-I','-u', fileURLToPath(new URL('./encode.py', import.meta.url)), directory, kind],
    {windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']});
  const pending = [];
  let failure;
  function fail(error) {
    failure ??= error;
    for (const item of pending.splice(0)) item.reject(failure);
    if (child.pid && child.exitCode === null && !child.killed) child.kill();
  }
  child.once('error', fail);
  child.stdin.on('error', fail);
  child.stdout.on('error', fail);
  const closed = new Promise(resolve => child.once('close', code => {
    fail(Error(kind + ' worker stopped with code ' + code));
    resolve();
  }));
  createInterface({input:child.stdout}).on('line', line => {
    const item = pending.shift();
    const bytes = Buffer.from(line, 'base64');
    if (!item || bytes.length !== item.floats * 4) {
      const error = Error('Unexpected embedding response');
      item?.reject(error);
      return fail(error);
    }
    item.resolve(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4));
  });
  function request(payload, floats) {
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      if (pending.length >= 128) return reject(Error('Embedding worker busy, retry later'));
      const line=JSON.stringify(payload);
      pending.push({resolve, reject, floats});
      child.stdin.write(line + '\n');
    });
  }
  const encode=(texts,long=false)=>request(long ? {texts} : texts,texts.length*dimensions);
  function offsets(matrix) {
    if (!gpu) throw Error('Neighbor correction requires SkillRet');
    const vectors=Buffer.from(matrix.buffer,matrix.byteOffset,matrix.byteLength).toString('base64');
    return request({vectors},matrix.length/dimensions);
  }
  return {kind,dimensions,encode,offsets, close() {fail(Error('Embedding worker closed')); return closed;}};
}

// Keep vectors only for the most recent catalog of this worker. A new URI due
// to an attachment update can reuse a document vector, never the old result URI.
const documentCache = new WeakMap();
async function embedDocuments(encoder, texts, entries, manifest, long) {
  const {dimensions} = encoder;
  // Dynamic int8 quantization depends on the complete batch composition.
  if (encoder.kind === 'e5') return encoder.encode(texts);
  const previous = documentCache.get(encoder);
  const next = new Map();
  const vectors = new Float32Array(texts.length * dimensions);
  const unseen = [];
  const keys = [];
  for (let i=0;i<texts.length;i++) {
    const digest = manifest ? entries[i].resources.find(r=>r.uri===entries[i].uri).digest : '';
    const key = hash('sha256', JSON.stringify([texts[i],digest,long]));
    keys.push(key);
    const old = previous?.get(key) ?? encoder.cache?.get(key);
    if (old) vectors.set(old,i*dimensions);
    else unseen.push(i);
    next.set(key,vectors.subarray(i*dimensions,(i+1)*dimensions));
  }
  // Probe an empty catalog too, so a broken installation fails at startup.
  if (!unseen.length && !previous) await encoder.encode([]);
  for (let offset=0; offset<unseen.length; offset+=128) {
    const batch = unseen.slice(offset,offset+128);
    const metadata = await encoder.encode(batch.map(i=>texts[i]));
    const fullTexts = manifest && await Promise.all(batch.map(async i=>
      texts[i] + ' | ' + (await manifest(entries[i])).trim()));
    const body = fullTexts && await encoder.encode(fullTexts);
    const extended = long && await encoder.encode(fullTexts,true);
    for (let j=0;j<batch.length;j++) {
      const target = batch[j]*dimensions;
      if (!body) {
        vectors.set(metadata.subarray(j*dimensions,(j+1)*dimensions),target);
      } else {
        let norm = 0;
        for (let d=0;d<dimensions;d++) {
          const idx=j*dimensions+d;
          const value=extended ? (metadata[idx]+body[idx]+extended[idx])/3 : (metadata[idx]+body[idx])*0.5;
          vectors[target+d]=value;
          norm+=value*value;
        }
        if (!(norm>0)) throw Error('Invalid fused embedding');
        const scale = 1/Math.sqrt(norm);
        for (let d=0;d<dimensions;d++) vectors[target+d]*=scale;
      }
      encoder.cache?.put(keys[batch[j]],vectors.subarray(target,target+dimensions));
    }
  }
  documentCache.set(encoder,next);
  return vectors;
}

export async function denseIndex(entries, vocabulary, encoder, manifest, long=false, neighbors=false) {
  const docs = entries.map(({uri, frontmatter:{name, description}}) => ({uri, name, description}));
  const {kind, dimensions} = encoder;
  const texts = docs.map(({uri, name, description}) => kind === 'e5'
    ? ('passage: ' + name.replace(/[-_]/g, ' ') + '. ' + description + ' ' + (vocabulary[uri] ?? '')).trimEnd()
    : name.trim() + ' | ' + description.trim());
  const prefix = kind === 'skillret'
    ? 'Instruct: Given a skill search query, retrieve relevant skills that match the query\nQuery: '
    : kind === 'e5' ? 'query: ' : '';
  if (long && (!manifest || kind!=='skillret')) throw Error('Long-context fusion needs SkillRet and manifest access');
  const vectors = await embedDocuments(encoder,texts,entries,manifest,long);
  // Offsets depend on the entire catalog, including unchanged skill vectors.
  const bias=neighbors && docs.length>10 ? await encoder.offsets(vectors) : null;
  if (bias && (bias.length!==docs.length || !bias.every(Number.isFinite))) throw Error('Invalid neighbor offsets');
  return async function search(query, limit = 5) {
    if (!query.trim() || !limit || !docs.length) return [];
    const vector = await encoder.encode([prefix + query.trim()],long);
    const top = [];
    for (let i = 0; i < docs.length; i++) {
      let score = 0;
      const offset = i * dimensions;
      for (let j = 0; j < dimensions; j++) score += vector[j] * vectors[offset + j];
      if (bias) score-=bias[i];
      if (top.length === limit && score <= top.at(-1).score) continue;
      let rank = top.length;
      while (rank > 0 && score > top[rank-1].score) rank--;
      top.splice(rank, 0, {...docs[i], score});
      if (top.length > limit) top.pop();
    }
    return top;
  };
}
