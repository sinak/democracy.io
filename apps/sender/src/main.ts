import { fileURLToPath } from 'node:url';
import { browserRunner } from './browser.ts';
import { loadMembers } from './members.ts';
import { createSender } from './sender.ts';
import { StartupError } from './startup.ts';

let starting = true;
function fatal(error: unknown) {
  if (starting && error instanceof StartupError) console.error(error.message);
  else console.error(error instanceof Error ? error.name : 'Error');
  process.exit(1);
}
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);

const env = process.env;
if (!env.SENDER_JOURNAL) throw new StartupError('Missing journal path.');
const browser = browserRunner({ artifactsDir: env.SENDER_TEST_ARTIFACTS });
const sender = createSender({
  secret: env.SENDER_SECRET ?? '',
  journalPath: env.SENDER_JOURNAL,
  concurrency: Number(env.SENDER_CONCURRENCY ?? 2),
  members: loadMembers(env.MEMBERS_DIR ?? fileURLToPath(new URL('../members/', import.meta.url))),
  run: browser.run,
  log: console.log,
});
await browser.check();
sender.server.listen(Number(env.PORT ?? 8788), env.HOST ?? '127.0.0.1', () => { starting = false; });

process.once('SIGTERM', async () => {
  setTimeout(() => process.exit(1), 90_000).unref();
  await sender.shutdown();
  sender.server.close();
  await browser.close();
  sender.server.closeAllConnections();
});
