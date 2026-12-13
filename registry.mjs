import {isUtf8} from 'node:buffer';
import {hash} from 'node:crypto';
import {lstat, mkdir, realpath} from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {SKILL_LIMITS, SkillsExtension, skillEntry} from '@modelcontextprotocol/server/ext/skills';
import {nodeSkillFiles} from '@modelcontextprotocol/server/ext/skills/node';

async function captureSkill(source, directory, store) {
  if (typeof source !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(source)) {
    throw new Error('A source must start with a letter or digit and contain only letters, digits, dots, underscores and hyphens');
  }
  if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a skill directory, not a link');
  const root = await realpath(directory);
  const relative = path.relative(root, store);
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    throw new Error('Keep the registry outside the skill directory');
  }
  const name = path.basename(root);
  const adapter = nodeSkillFiles(root);
  const files = new Map();
  const blobs = new Map();
  let size = 0;
  async function walk(folder) {
    for (const child of await adapter.list(folder)) {
      const file = path.posix.join(folder, child.name);
      if (child.kind === 'unsupported') throw new Error('Unsupported skill member: ' + file);
      if (child.kind === 'directory') {
        await walk(file);
        continue;
      }
      if (folder && child.name === 'SKILL.md') throw new Error('Nested skill: ' + file);
      if (files.size >= SKILL_LIMITS.files) throw new Error('Skill exceeds the file count limit');
      if (size + (await lstat(path.join(root, file))).size > SKILL_LIMITS.bytes) {
        throw new Error('Skill exceeds the byte limit');
      }
      const bytes = await adapter.read(file);
      size += bytes.length;
      if (size > SKILL_LIMITS.bytes) throw new Error('Skill exceeds the byte limit');
      files.set(file, bytes);
    }
  }
  await walk('');
  // Hash the relative paths and the very same bytes that will be published.
  const manifest = [...files.keys()].sort().map(file => {
    const bytes = files.get(file);
    const digest = 'sha256:' + hash('sha256', bytes);
    blobs.set(digest, bytes);
    return [file, digest];
  });
  const revision = hash('sha256', JSON.stringify(manifest));
  const entry = await skillEntry(`hub/${source}/${revision}/${name}`, Object.fromEntries(files));
  return {entry, blobs, binding:{source, name, revision, uri:entry.uri}};
}

export async function openRegistry(directory) {
  await mkdir(directory, {recursive:true});
  const store = await realpath(directory);
  const db = new DatabaseSync(path.join(store, 'registry.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS blobs(digest TEXT PRIMARY KEY, content BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS files(uri TEXT PRIMARY KEY, digest TEXT NOT NULL REFERENCES blobs(digest));
    CREATE TABLE IF NOT EXISTS revisions(uri TEXT PRIMARY KEY, entry TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS heads(
      source TEXT NOT NULL, name TEXT NOT NULL, uri TEXT NOT NULL REFERENCES revisions(uri),
      generation INTEGER UNIQUE NOT NULL, PRIMARY KEY(source, name)
    );
  `);
  const latest = db.prepare('SELECT COALESCE(MAX(generation),0) AS generation FROM heads');
  const generation = () => latest.get().generation;
  const getEntry = db.prepare('SELECT entry FROM revisions WHERE uri=?');
  const getFile = db.prepare('SELECT digest,content FROM files JOIN blobs USING(digest) WHERE uri=?');
  const putBlob = db.prepare('INSERT OR IGNORE INTO blobs VALUES(?,?)');
  const putFile = db.prepare('INSERT INTO files VALUES(?,?)');
  const putEntry = db.prepare('INSERT INTO revisions VALUES(?,?)');
  const publish = db.prepare(`
    INSERT INTO heads VALUES(?,?,?,?)
    ON CONFLICT(source,name) DO UPDATE SET uri=excluded.uri, generation=excluded.generation
    WHERE heads.uri <> excluded.uri
  `);

  function publishRevision(binding, insert) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!getEntry.get(binding.uri)) {
        if (!insert) throw Error('Unknown revision: ' + binding.uri);
        insert();
      }
      publish.run(binding.source, binding.name, binding.uri, generation() + 1);
      db.exec('COMMIT');
      return binding;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async function importSkill(source, skillDirectory) {
    const {entry, blobs, binding} = await captureSkill(source, skillDirectory, store);
    return publishRevision(binding, () => {
      for (const [digest, bytes] of blobs) putBlob.run(digest, bytes);
      for (const {uri, digest} of entry.resources) putFile.run(uri, digest);
      putEntry.run(entry.uri, JSON.stringify(entry));
    });
  }

  function bindingFor(uri) {
    const match = /^skill:\/\/hub\/([^/]+)\/([a-f0-9]{64})\/([^/]+)\/SKILL\.md$/.exec(uri);
    if (!match) throw Error('Expected a versioned skill URI');
    return {source:match[1], name:decodeURIComponent(match[3]), revision:match[2], uri};
  }
  function history() {
    return db.prepare(`SELECT r.uri, h.uri IS NOT NULL AS active FROM revisions r
      LEFT JOIN heads h ON r.uri=h.uri ORDER BY r.rowid DESC`).all()
      .map(({uri,active})=>({...bindingFor(uri),active:Boolean(active)}));
  }

  async function catalog() {
    // One statement snapshots the active descriptors and their change counter.
    // Exact lookups keep using the immutable tables, including previous revisions.
    const rows = db.prepare('SELECT generation,entry FROM heads JOIN revisions USING(uri) ORDER BY uri').all();
    const entries = rows.map(row => JSON.parse(row.entry));
    const source = {
      async list({cursor}) {
        const start = cursor ? entries.findIndex(entry => entry.uri > cursor) : 0;
        if (start < 0) return {skills:[]};
        const skills = entries.slice(start, start + 100);
        return start + skills.length < entries.length ? {skills, nextCursor:skills.at(-1).uri} : {skills};
      },
      async listResources() {
        return entries.map(({uri, frontmatter:{name, description}}) => ({
          uri, name, description, mimeType:'text/markdown'
        }));
      },
      async get(uri) {
        const row = getEntry.get(uri);
        return row && JSON.parse(row.entry);
      },
      async read(uri) {
        const row = getFile.get(uri);
        if (!row) return;
        if ('sha256:' + hash('sha256', row.content) !== row.digest) throw new Error('Corrupt skill file: ' + uri);
        if (!isUtf8(row.content)) return {bytes:row.content};
        const text = Buffer.from(row.content).toString('utf8');
        return uri.endsWith('.md') ? {text, mimeType:'text/markdown'} : {text};
      }
    };
    const extension = new SkillsExtension({source, baseUri:'skill://hub', strict:true});
    return {
      generation:rows.reduce((max, row) => Math.max(max, row.generation), 0),
      entries,
      async manifest(entry) {
        const file = await source.read(entry.uri);
        if (!file?.text) throw Error('Missing skill manifest: ' + entry.uri);
        return file.text;
      },
      attach:server => extension.attach(server)
    };
  }

  return {importSkill, history, activate:uri=>publishRevision(bindingFor(uri)), catalog, generation,
    close() { if (db.isOpen) db.close(); }};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, directory, ...args] = process.argv.slice(2);
  const arity = {import:2, list:0, activate:1};
  if (!directory || !Object.hasOwn(arity,command) || args.length!==arity[command] || args.some(arg=>!arg)) {
    console.error('Usage: node registry.mjs import <dir> <source> <skill-dir> | list <dir> | activate <dir> <revision-uri>');
    process.exitCode = 2;
  } else {
    const registry = await openRegistry(directory);
    try {
      const result = command==='list' ? registry.history() : command==='activate'
        ? registry.activate(args[0]) : await registry.importSkill(...args);
      console.log(JSON.stringify(result));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    } finally {
      registry.close();
    }
  }
}
