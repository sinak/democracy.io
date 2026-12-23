import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signRelayRequest } from '@dio/core';
import type { Letter } from '../src/queue.ts';

export const secret = 'sender-test-012345678901234567890123456789';
export const fill = '/fill-out-form';
export const retrieve = '/retrieve-form-elements';
export const ok = { status: 'success' };
export const failed = { status: 'error', message: 'An error has occurred while filling out the remote form' };
export const uncertain = { status: 'error', message: 'submitted_unconfirmed' };

export function listen(server: Server): Promise<string> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  }));
}

export function letter(office = 'X000001'): Letter {
  return {
    bio_id: office, submission_id: crypto.randomUUID(), campaign_tag: 'private-tag',
    fields: {
      $SUBJECT: 'A private subject', $MESSAGE: 'My private message', $PHONE: '555-0123',
      $TOPIC: 'Science', $EMAIL: 'private@example.com', $NAME_FIRST: 'Florence', $NAME_PREFIX: 'Mx.',
      $ADDRESS_STREET: '100 Main Street',
    },
  };
}

export async function post(url: string, data: unknown, path = fill, key = secret, time?: number) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  const headers = await signRelayRequest(key, 'POST', path, body, time);
  const res = await fetch(url + path, { method: 'POST', headers, body });
  return { status: res.status, body: await res.json() };
}

export function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}
