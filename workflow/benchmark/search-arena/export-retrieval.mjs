import {makeIndex} from '../../../hub.mjs';
import {cases, documents, entries, corpusSha256 as corpusHash, tags} from './fixtures.mjs';

const questions = cases.map(({group, ...question}) => ({
  ...question, suite: group === 'existing' ? 'original' : group,
}));
const lexical = {};
for (const tagged of [false,true]) {
  const {search} = makeIndex(entries,tagged,tags);
  lexical[tagged ? 'tagged' : 'plain'] = questions.map(row => search(row.query).map(item => item.uri));
}
console.log(JSON.stringify({corpusHash,documents,questions,lexical}));
