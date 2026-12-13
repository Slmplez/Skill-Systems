import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { receiptSchema } from '../adaptive.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function keys(value) {
  if (!Array.isArray(value) || new Set(value).size !== value.length) {
    throw new Error('Artifact keys must form a list without duplicates');
  }
  for (const key of value) {
    if (typeof key !== 'string' || key.includes('\\') || key.includes(':') ||
        /[\u0000-\u001f]/.test(key) || key.split('/').some(p => !p || p === '..' || p === '.')) {
      throw new Error('Invalid artifact key');
    }
  }
  return [...value];
}

function need(value) {
  if (typeof value?.goal !== 'string' || !value.goal.trim()) throw new Error('Missing goal');
  return { goal: value.goal, inputs: keys(value.inputs), expected: keys(value.expected) };
}

function pinnedFile(value) {
  if (typeof value?.uri !== 'string' || !value.uri || typeof value.body !== 'string' ||
      hash(value.body) !== value.sha256) throw new Error('Invalid guide URI or digest');
  return { uri: value.uri, sha256: value.sha256, body: value.body };
}

function guide(value) {
  const pin = pinnedFile(value);
  if (value.receipt !== undefined) {
    pin.receipt = receiptSchema.parse(value.receipt);
    if (pin.receipt.uri !== pin.uri) throw new Error('Feedback receipt does not match guide');
  }
  if (value.program !== undefined) {
    if (typeof value.program !== 'string') throw new Error('Invalid step program');
    pin.program = value.program;
  }
  if (value.attachments !== undefined) {
    if (!Array.isArray(value.attachments)) throw new Error('Invalid guide attachments');
    pin.attachments = value.attachments.map(pinnedFile);
    const uris = [pin.uri, ...pin.attachments.map(file => file.uri)];
    if (new Set(uris).size !== uris.length) throw new Error('Repeated guide file URI');
  }
  return pin;
}

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function current(db) {
  const row = db.prepare(`SELECT c.rev, COALESCE(r.next,c.next) AS next FROM commits AS c
    LEFT JOIN routes AS r ON r.rev=c.rev ORDER BY c.rev DESC LIMIT 1`).get();
  return { rev: row.rev + 1, need: JSON.parse(row.next) };
}

function checkedSuccessor(db, value, externalInputs = []) {
  if (value === null) return null;
  const next = need(value);
  const known = db.prepare('SELECT 1 FROM artifacts WHERE name=?');
  for (const key of next.inputs) {
    if (!known.get(key) && !externalInputs.includes(key)) throw new Error('Unpublished input: ' + key);
  }
  for (const key of next.expected) {
    if (known.get(key) || externalInputs.includes(key)) throw new Error('Output would overwrite artifact: ' + key);
  }
  return next;
}

async function routeCommitted(db, dir, active, ports) {
  const state = await response(db, dir);
  if (state.revision !== active.rev - 1 || state.status === 'done') return;
  const proposed = await ports.route({ revision: state.revision, files: state.files });
  transaction(db, () => {
    const latest = current(db);
    if (latest.rev !== active.rev || !latest.need?.routeAfterCommit) return;
    const initial = JSON.parse(db.prepare('SELECT next FROM commits WHERE rev=0').get().next);
    const external = [...initial.inputs, ...keys(ports.externalInputs ?? [])];
    const next = checkedSuccessor(db, proposed, external);
    db.prepare('INSERT INTO routes VALUES (?, ?)').run(state.revision, JSON.stringify(next));
  });
}

// SQLite owns the bytes. The filesystem view can be recreated after any interruption.
async function view(dir, row) {
  const ext = path.posix.extname(row.name);
  const suffix = /^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : '';
  const dest = path.join(dir, 'artifact-' + row.sha256 + suffix);
  async function exists() {
    try {
      if (!(await lstat(dest)).isFile() || hash(await readFile(dest)) !== row.sha256) {
        throw new Error('Invalid published file at ' + dest);
      }
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  }
  if (await exists()) return dest;
  const tmp = path.join(dir, '.view-' + randomUUID());
  await writeFile(tmp, row.bytes, { flag: 'wx' });
  try {
    await link(tmp, dest);
  } catch (err) {
    if (err.code !== 'EEXIST' || !(await exists())) throw err;
  } finally {
    await unlink(tmp);
  }
  return dest;
}

async function response(db, dir, missed = -1) {
  const { active, rows } = transaction(db, () => ({
    active: current(db),
    rows: db.prepare('SELECT * FROM artifacts ORDER BY rev, name').all()
  }));
  const entries = [];
  for (const row of rows) entries.push([row.name, await view(dir, row)]);
  const status = active.need === null ? 'done' : active.rev === missed ? 'noMatch' : 'need';
  return { status, revision: active.rev - 1, files: Object.fromEntries(entries) };
}

export async function advance(dir, firstNeed, ports, expectedRevision) {
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    throw new Error('Invalid expected revision');
  }
  await mkdir(dir, { recursive: true });
  dir = await realpath(dir);
  const location = path.join(dir, 'run.sqlite');
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const info = await lstat(location + suffix).catch(err => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (info && !info.isFile()) throw new Error('Invalid run database location');
  }
  const db = new DatabaseSync(location);
  try {
    db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS commits (rev INTEGER PRIMARY KEY, next TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS routes (rev INTEGER PRIMARY KEY, next TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bindings (rev INTEGER PRIMARY KEY, need TEXT NOT NULL, guide TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifacts (
        name TEXT PRIMARY KEY, rev INTEGER NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL
      );
    `);
    let active = transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM commits LIMIT 1').get()) {
        db.prepare('INSERT INTO commits VALUES (0, ?)').run(JSON.stringify(need(firstNeed)));
      }
      return current(db);
    });
    if (active.need === null || (expectedRevision !== undefined && expectedRevision !== active.rev - 1)) {
      return await response(db, dir);
    }
    if (active.need.routeAfterCommit) {
      const previous = active.rev;
      await routeCommitted(db, dir, active, ports);
      active = current(db);
      if (active.rev !== previous || active.need === null) return await response(db, dir);
    }

    const { rev, need: task } = active;
    const binding = db.prepare('SELECT guide FROM bindings WHERE rev=?');
    let pin = binding.get(rev);
    if (!pin) {
      const candidate = await ports.bind(structuredClone(task));
      if (candidate === null) return await response(db, dir, rev);
      const encoded = JSON.stringify(guide(candidate));
      pin = transaction(db, () => {
        db.prepare('INSERT OR IGNORE INTO bindings VALUES (?, ?, ?)').run(rev, JSON.stringify(task), encoded);
        return binding.get(rev);
      });
    }
    if (current(db).rev !== rev) return await response(db, dir);
    const read = async key => {
      if (!task.inputs.includes(key)) throw new Error('Undeclared input: ' + key);
      const row = db.prepare('SELECT bytes, sha256 FROM artifacts WHERE name=? AND rev<?').get(key, rev);
      if (!row || hash(row.bytes) !== row.sha256) throw new Error('Missing or damaged input: ' + key);
      return row.bytes;
    };
    const result = await ports.execute(guide(JSON.parse(pin.guide)), structuredClone(task), read);
    transaction(db, () => {
      if (current(db).rev !== rev) return;
      const products = result?.files;
      if (!products || ![null, Object.prototype].includes(Object.getPrototypeOf(products))) {
        throw new Error('Expected a record of output files');
      }
      const names = keys(Object.keys(products));
      if (names.length !== task.expected.length || task.expected.some(k => !names.includes(k))) {
        throw new Error('Output names differ from expected');
      }
      const insert = db.prepare('INSERT INTO artifacts VALUES (?, ?, ?, ?)');
      for (const name of names) {
        const bytes = products[name];
        if (!(bytes instanceof Uint8Array)) throw new Error('Expected output bytes: ' + name);
        insert.run(name, rev, hash(bytes), bytes);
      }
      if (result.routeAfterCommit === true && result.next !== null) throw new Error('Conflicting routes');
      const next = result.routeAfterCommit === true ? { routeAfterCommit: true } : checkedSuccessor(db, result.next);
      db.prepare('INSERT INTO commits VALUES (?, ?)').run(rev, JSON.stringify(next));
    });
    return await response(db, dir);
  } finally {
    db.close();
  }
}
