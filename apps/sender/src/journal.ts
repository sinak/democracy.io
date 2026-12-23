import { closeSync, constants, existsSync, fsyncSync, openSync, readFileSync, renameSync, truncateSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { BIOGUIDE } from '@dio/form-filler/steps';
import { StartupError } from './startup.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type State = 'submitting' | 'success' | 'unconfirmed' | 'not_submitted';
interface Entry {
  id: string;
  bioguide: string;
  state: State;
  at: string;
}

function syncDirectory(path: string) {
  const fd = openSync(dirname(path), 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function openJournal(path: string) {
  try {
    return loadJournal(path);
  } catch (error) {
    if (error instanceof StartupError) throw error;
    if (error instanceof SyntaxError) throw new StartupError('Invalid journal entry.');
    throw new StartupError('Could not open the sender journal.');
  }
}

function loadJournal(path: string) {
  const latest = new Map<string, Entry>();
  const cutoff = Date.now() - 90 * 86_400_000;
  if (!existsSync(path)) {
    writeFileSync(path, '', { flag: 'wx', mode: 0o600, flush: true });
    syncDirectory(path);
  }
  const data = readFileSync(path, 'utf8');
  const lines = data.split('\n');
  const tail = lines.pop()!;
  let rewrite = false;
  if (tail) {
    try {
      JSON.parse(tail);
      lines.push(tail);
      rewrite = true;
    } catch {
      truncateSync(path, Buffer.byteLength(data) - Buffer.byteLength(tail));
    }
  }

  const retained: string[] = [];
  for (const line of lines) {
    const entry: Entry = JSON.parse(line);
    if (!entry || Object.keys(entry).length !== 4 ||
        typeof entry.id !== 'string' || !UUID.test(entry.id) ||
        typeof entry.bioguide !== 'string' || !BIOGUIDE.test(entry.bioguide) ||
        typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at)) ||
        !['submitting', 'success', 'unconfirmed', 'not_submitted'].includes(entry.state)) {
      throw new StartupError('Invalid journal entry.');
    }
    entry.id = entry.id.toLowerCase();
    const previous = latest.get(entry.id);
    if (previous && previous.bioguide !== entry.bioguide) throw new StartupError('Conflicting offices in journal.');
    latest.set(entry.id, entry);
    if (Date.parse(entry.at) < cutoff) rewrite = true;
    else retained.push(line + '\n');
  }
  for (const [id, entry] of latest) {
    if (Date.parse(entry.at) < cutoff) latest.delete(id);
    else if (entry.state === 'submitting') entry.state = 'unconfirmed';
  }
  if (rewrite) {
    const temp = `${path}.${crypto.randomUUID()}.tmp`;
    writeFileSync(temp, retained.join(''), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, path);
    syncDirectory(path);
  }

  // Serialize writes across offices. Never append through a partial write.
  let pending = Promise.resolve();
  let size = Buffer.byteLength(retained.join(''));
  async function append(line: string) {
    const file = await open(path, constants.O_APPEND | constants.O_WRONLY);
    try {
      if ((await file.stat()).size !== size) throw new Error('Journal size changed.');
      await file.writeFile(line);
      size += Buffer.byteLength(line);
      await file.sync();
    } finally {
      await file.close();
    }
  }
  function record(id: string, bioguide: string, state: State) {
    const entry = { id, bioguide, state, at: new Date().toISOString() };
    // Keep the final answer even if the disk fails after the submit.
    latest.set(id, entry);
    const write = pending.then(() => append(JSON.stringify(entry) + '\n'));
    pending = write.catch(() => {});
    return write;
  }
  return { get: (id: string) => latest.get(id), record, flush: () => pending };
}
