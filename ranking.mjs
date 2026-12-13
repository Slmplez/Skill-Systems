// BM25F. Short identifiers and curated aliases carry more evidence than prose.
// The field length penalty is relative to other nonempty values of that field.
const fields = [
  {weight: 6, b: 0.25},   // name
  {weight: 3, b: 0.5},    // description
  {weight: 5, b: 0.25},   // URI-specific vocabulary
  {weight: 0.75, b: 0.7}, // optional Markdown body
];
const k1 = 2;
const stop = new Set(('a an and are as at be been but by can do for from had has have how i if in into is it its ' +
  'me my of on or our please should so that the their them then these this to us was we were what when which ' +
  'will with would you your 的 和 是 我 把 在 与 了 并 请 给 用 这个 一个').split(' '));
const segmenter = new Intl.Segmenter('zh', {granularity: 'word'});

function singular(term) {
  if (!term.endsWith('s') || !/^[a-z]{4,}$/.test(term)) return term;
  if (term.length > 4 && term.endsWith('ies')) return term.slice(0, -3) + 'y';
  if (/(?:ch|sh|ss|zz|x)es$/.test(term)) return term.slice(0, -2);
  if (/(?:ss|is|us|ics)$/.test(term)) return term;
  return term.slice(0, -1);
}

export function termCounts(text) {
  const frequencies = new Map();
  // Keep names such as C# and C++ distinct. Dots, hyphens and underscores
  // delimit identifiers so prose can match package names and file paths.
  const normalized = text.normalize('NFKC').replace(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]+/gu,
    part => ' ' + Array.from(segmenter.segment(part), token => token.segment).join(' ') + ' ',
  );
  let length = 0;
  for (const word of normalized.match(/[\p{L}\p{N}]+(?:\+\+|#)?/gu) ?? []) {
    const term = word.toLowerCase();
    if (term.length > 80 || stop.has(term)) continue;
    const key = singular(term);
    frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
    length++;
  }
  return {frequencies, length};
}

function buildPostings(entries, vocabulary) {
  const terms = new Map();
  const lengths = fields.map(() => new Uint32Array(entries.length));
  const totals = fields.map(() => ({length: 0, count: 0}));
  entries.forEach(({uri, frontmatter, body}, doc) => {
    const values = [frontmatter.name, frontmatter.description, vocabulary[uri], body];
    values.forEach((value, field) => {
      if (!value) return;
      const {frequencies, length} = termCounts(value);
      if (!length) return;
      lengths[field][doc] = length;
      totals[field].length += length;
      totals[field].count++;
      for (const [term, frequency] of frequencies) {
        let matches = terms.get(term);
        if (!matches) {
          matches = [];
          terms.set(term, matches);
        }
        matches.push(doc, field, frequency);
      }
    });
  });

  // Turn each posting list's (document, field, frequency) triples into
  // (document, score) pairs once. Documents are contiguous by construction.
  const averages = totals.map(({length, count}) => count ? length / count : 1);
  for (const [term, matches] of terms) {
    const scores = [];
    for (let i = 0; i < matches.length;) {
      const doc = matches[i];
      let tf = 0;
      while (i < matches.length && matches[i] === doc) {
        const field = matches[i + 1];
        const {weight, b} = fields[field];
        const penalty = 1 - b + b * lengths[field][doc] / averages[field];
        tf += weight * matches[i + 2] / penalty;
        i += 3;
      }
      scores.push(doc, (k1 + 1) * tf / (k1 + tf));
    }
    const documentFrequency = scores.length / 2;
    const idf = Math.log((entries.length + 1) / (documentFrequency + 0.5));
    for (let i = 1; i < scores.length; i += 2) scores[i] *= idf;
    terms.set(term, scores);
  }
  return terms;
}

export function rankIndex(entries, vocabulary = {}) {
  const documents = entries.map(({uri, frontmatter: {name, description}}) => ({uri, name, description}));
  const postings = buildPostings(entries, vocabulary);
  const scores = new Float64Array(documents.length);
  const touched = new Uint32Array(documents.length);

  return function search(query, limit = 5) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw RangeError('Expected a nonnegative result limit');
    if (!limit) return [];
    let count = 0;
    for (const [term, frequency] of termCounts(query).frequencies) {
      const list = postings.get(term);
      if (!list) continue;
      // Bound the influence of repeated words in long requests.
      const queryWeight = 2 * frequency / (frequency + 1);
      for (let i = 0; i < list.length; i += 2) {
        const doc = list[i];
        if (scores[doc] === 0) touched[count++] = doc;
        scores[doc] += queryWeight * list[i + 1];
      }
    }

    // Only visit matching documents. Keep a bounded top-k, with stable ties.
    const top = [];
    for (let i = 0; i < count; i++) {
      const doc = touched[i];
      const score = scores[doc];
      scores[doc] = 0;
      let rank = top.length;
      while (rank > 0 && (score > top[rank-1].score ||
        (score === top[rank-1].score && doc < top[rank-1].doc))) rank--;
      if (rank < limit) {
        top.splice(rank, 0, {doc, score});
        if (top.length > limit) top.pop();
      }
    }
    return top.map(({doc, score}) => ({...documents[doc], score}));
  };
}
