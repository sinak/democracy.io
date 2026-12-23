import type { FillOptions, Outcome } from '@dio/form-filler';
import type { Member, Step } from '@dio/form-filler/steps';
import type { POTCMessage } from '@dio/core';
import { checkFields } from './members.ts';
import { openJournal } from './journal.ts';
import { StartupError } from './startup.ts';

export type Letter = POTCMessage & { submission_id: string };
type Control = Required<Pick<FillOptions, 'signal' | 'beforeSubmit' | 'deadline' | 'onStep'>>;
export type RunLetter = (member: Member, fields: Letter['fields'], control: Control) => Promise<{ outcome: Outcome | 'busy'; field?: string }>;

export interface QueueConfig {
  members: Map<string, Member>;
  journalPath: string;
  run: RunLetter;
  concurrency?: number;
  waitMs?: number;
  prepareMs?: number;
  totalMs?: number;
}

const busy = { status: 503, body: { error: 'busy' }, outcome: 'busy' };
const success = { status: 200, body: { status: 'success' }, outcome: 'success' };
const failure = 'An error has occurred while filling out the remote form';
function error(message: string, outcome = message) {
  return { status: 200, body: { status: 'error', message }, outcome };
}
const unconfirmed = error('submitted_unconfirmed');
export const invalid = { status: 400, body: { error: 'bad_request' }, outcome: 'bad_request' };

type Answer = (typeof success | typeof busy | ReturnType<typeof error>) & { step?: Step };
interface Job {
  letter: Letter;
  member: Member;
  startBy: number;
  endBy: number;
  resolve: (answer: Answer) => void;
  timer: NodeJS.Timeout;
}

export function createQueue(config: QueueConfig) {
  // Leave a little room to flush the response before 85 seconds.
  const { members, concurrency = 2, waitMs = 25_000, prepareMs = 40_000, totalMs = 84_750 } = config;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new StartupError('Invalid concurrency.');
  const journal = openJournal(config.journalPath);
  const active = new Set<string>();
  const waiting: Job[] = [];
  const flights = new Map<string, { office: string; answer: Promise<Answer> }>();
  let stopping = false;

  function run(job: Job): Promise<Answer> {
    const { submission_id: id, bio_id: office, fields } = job.letter;
    const controller = new AbortController();
    let deadline = Math.min(Date.now() + prepareMs, job.endBy);
    let submitted = false;
    let step: Step | undefined;
    let final: Answer | undefined;

    return new Promise((resolve) => {
      let timer = setTimeout(expire, deadline - Date.now());
      function finish(answer: Answer) {
        if (final) return;
        const result = { ...answer, step };
        final = result;
        const state = !submitted ? 'not_submitted' : answer === success ? 'success' : 'unconfirmed';
        journal.record(id, office, state).catch(() => {}).then(() => {
          clearTimeout(timer);
          resolve(result);
        });
      }
      function expire() {
        controller.abort();
        finish(submitted ? unconfirmed : error(failure, 'not_submitted'));
        // Neither Playwright cleanup nor a stalled disk can hold the HTTP response.
        resolve(final!);
      }
      async function beforeSubmit(canSubmit?: () => boolean) {
        if (controller.signal.aborted || Date.now() >= deadline || final) throw new Error('Expired.');
        await journal.record(id, office, 'submitting');
        if (controller.signal.aborted || Date.now() >= deadline || final) throw new Error('Expired.');
        // A page handler may have tried to post while the journal was flushing.
        if (canSubmit && !canSubmit()) throw new Error('Navigation stopped.');
        submitted = true;
        deadline = job.endBy;
        clearTimeout(timer);
        timer = setTimeout(expire, deadline - Date.now());
      }
      async function execute() {
        const { outcome, field } = await config.run(job.member, fields, {
          beforeSubmit, signal: controller.signal, deadline: () => deadline, onStep: (s) => { step = s; },
        });
        if (Date.now() >= deadline) return expire();
        if (submitted) return finish(outcome === 'success' ? success : unconfirmed);
        if (outcome === 'busy') return finish(busy);
        if (outcome === 'captcha_required' || outcome === 'bot_wall') return finish(error(outcome));
        if (outcome === 'over_limit' && field) return finish(error(`over_limit (${field})`, 'over_limit'));
        finish(error(failure, 'not_submitted'));
      }
      execute().catch(() => finish(submitted ? unconfirmed : error(failure, 'not_submitted')));
    });
  }

  function remove(job: Job) {
    clearTimeout(job.timer);
    waiting.splice(waiting.indexOf(job), 1);
  }
  function pump() {
    while (!stopping && active.size < concurrency) {
      const job = waiting.find((j) => !active.has(j.letter.bio_id));
      if (!job) return;
      remove(job);
      if (Date.now() >= job.startBy) {
        job.resolve(busy);
        continue;
      }
      const office = job.letter.bio_id;
      active.add(office);
      run(job).then((answer) => {
        active.delete(office);
        job.resolve(answer);
        pump();
      });
    }
  }

  function submit(letter: Letter, arrival: number): Answer | Promise<Answer> {
    if (stopping) return busy;
    const { submission_id: id, bio_id: office } = letter;
    const flight = flights.get(id);
    if (flight) return flight.office === office ? flight.answer : invalid;
    const previous = journal.get(id);
    if (previous && previous.bioguide !== office) return invalid;
    if (previous?.state === 'success') return success;
    if (previous && previous.state !== 'not_submitted') return unconfirmed;

    const member = members.get(office);
    const issue = member && checkFields(member, letter.fields);
    if (!member || issue) {
      if (!previous) void journal.record(id, office, 'not_submitted').catch(() => {});
      if (!issue) return error('no_form_definition');
      return error(issue, issue.startsWith('over_limit') ? 'over_limit' : 'missing');
    }
    const endBy = arrival + totalMs;
    const startBy = Math.min(arrival + waitMs, endBy);
    if (Date.now() >= startBy || (waiting.length >= 10 && (active.has(office) || active.size >= concurrency))) return busy;

    // Register before pump can start a browser, including for queued letters.
    let resolve!: (answer: Answer) => void;
    const answer = new Promise<Answer>((done) => { resolve = done; });
    flights.set(id, { office, answer });
    const job: Job = {
      letter, member, startBy, endBy,
      resolve: (value) => {
        flights.delete(id);
        resolve(value);
      },
      timer: setTimeout(() => {
        remove(job);
        job.resolve(busy);
      }, startBy - Date.now()),
    };
    waiting.push(job);
    pump();
    return answer;
  }

  async function shutdown() {
    stopping = true;
    for (const job of waiting.splice(0)) {
      clearTimeout(job.timer);
      job.resolve(busy);
    }
    await Promise.all([...flights.values()].map((f) => f.answer));
    await journal.flush();
  }
  return { submit, shutdown, stopping: () => stopping };
}
