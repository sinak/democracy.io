import { createConnection, isIPv4 } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

const gateway = process.argv[2];
if (!isIPv4(gateway)) throw new Error('Missing IPv4 bridge gateway.');

async function waitForHealth() {
  for (let i = 0; i < 15; i++) {
    const response = await fetch('http://127.0.0.1:8788/health', { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) return;
    await wait(1000);
  }
  throw new Error('Sender health check failed.');
}

function expectBlocked(host, port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port, timeout: 2000 });
    // The rules drop packets, so only silence counts. A refusal means something answered.
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`Firewall check failed. Connected to ${host}:${port}.`));
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve();
    });
    socket.once('error', (error) => reject(new Error(`Firewall check failed. ${host}:${port} answered (${error.code}).`)));
  });
}

await waitForHealth();
await Promise.all([expectBlocked('169.254.169.254', 80), expectBlocked(gateway, 22)]);
// Use a hostname so this also checks public DNS.
const response = await fetch('https://example.com/', { signal: AbortSignal.timeout(10000) });
if (!response.ok) throw new Error(`Public HTTPS check failed (HTTP ${response.status}).`);
