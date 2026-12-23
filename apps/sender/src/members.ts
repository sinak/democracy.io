import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIOGUIDE, FIELD_STEPS, SUBMITS, allowedUrl, option, parseMember, type Item, type Member } from '@dio/form-filler/steps';
import { StartupError } from './startup.ts';

function optionsHash(field: string, item: Item) {
  const options = item.options;
  if (options == null) return null;
  if (Array.isArray(options)) return options.map(String);
  if (typeof options === 'string') {
    if (field === '$ADDRESS_STATE_POSTAL_ABBREV' && options === 'US_STATES') return options;
    throw new Error('Unknown option set.');
  }
  if ((field === '$MESSAGE' || field === '$SUBJECT') && Object.hasOwn(options, 'max_length')) {
    const limit = Number(options.max_length);
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('Invalid length limit.');
    return { max_length: limit };
  }
  return Object.fromEntries(Object.entries(options).map(([label, value]) => [label, String(value)]));
}

export function formEntry(member: Member) {
  const required_actions = [];
  const seen = new Set<string>();
  for (const step of member.steps) {
    if (!FIELD_STEPS.has(step.kind)) continue;
    for (const item of step.items) {
      const value = item.value;
      if (typeof value !== 'string' || !value.startsWith('$') || seen.has(value)) continue;
      if (item.required !== true && value !== '$MESSAGE' && value !== '$SUBJECT') continue;
      seen.add(value);
      required_actions.push({ value, maxlength: null, options_hash: optionsHash(value, item) });
    }
  }
  return { required_actions };
}

export function checkFields(member: Member, fields: Record<string, string>) {
  const missing = formEntry(member).required_actions.map((a) => a.value).filter((key) => !fields[key]?.trim());
  if (missing.length) return `Missing parameters (${missing.join(', ')}).`;
  for (const step of member.steps) {
    if (!FIELD_STEPS.has(step.kind)) continue;
    for (const item of step.items) {
      const max = Number(option(item, 'max_length'));
      const field = item.value;
      if (typeof field === 'string' && field.startsWith('$') && max > 0 && fields[field]?.length > max) {
        return `over_limit (${field})`;
      }
    }
  }
}

export function loadMembers(dir: string, allowHosts: string[] = []) {
  const members = new Map<string, Member>();
  let files;
  try {
    files = readdirSync(dir);
  } catch {
    throw new StartupError('Could not read the members directory.');
  }
  for (const file of files) {
    if (!/^[A-Z]\d{6}\.yaml$/.test(file)) throw new StartupError('Invalid member filename.');
    try {
      const member = parseMember(readFileSync(join(dir, file), 'utf8'));
      const { bioguide, steps, success } = member;
      const visits = steps.filter((s) => s.kind === 'visit');
      const submit = steps.some((s) =>
        (s.kind === 'click_on' && s.items[0]?.selector) ||
        (s.kind === 'javascript' && s.items.some((item) => SUBMITS.test(String(item.value)))),
      );
      if (!BIOGUIDE.test(bioguide) || file !== `${bioguide}.yaml` ||
          !visits.length || visits.some((s) => !allowedUrl(s.url ?? '', allowHosts, true)) ||
          !submit || steps.some((s) => s.kind === 'recaptcha') ||
          typeof success?.body?.contains !== 'string' || !success.body.contains.trim()) {
        throw new Error('Invalid member file.');
      }
      formEntry(member);
      members.set(bioguide, member);
    } catch {
      throw new StartupError(`Invalid member file ${file}.`);
    }
  }
  return members;
}
