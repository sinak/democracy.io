import { createRelayServer } from './relay.ts';

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing required environment variable ${name}`);
    process.exit(1);
  }
  return value;
}

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';

const server = createRelayServer({
  secret: required('RELAY_SECRET'),
  potcBaseUrl: required('POTC_BASE_URL'),
  potcDebugKey: process.env.POTC_DEBUG_KEY || undefined,
  log: (line) => console.log(`${new Date().toISOString()} ${line}`),
});

server.listen(port, host, () => {
  console.log(`democracy.io relay listening on ${host}:${port}`);
});
