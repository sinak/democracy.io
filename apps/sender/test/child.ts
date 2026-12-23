// Only the test process accepts a local HTTP fixture instead of a Senate site.
import { browserRunner } from '../src/browser.ts';
import { loadMembers } from '../src/members.ts';
import { createSender } from '../src/sender.ts';
import { listen, secret } from './helpers.ts';

const [dir, journalPath, host] = process.argv.slice(2);
const allowHosts = [host];
const browser = browserRunner({
  allowHosts, executablePath: process.env.FORM_CHECK_CHROMIUM, chromiumSandbox: process.env.FORM_CHECK_SANDBOX !== '0',
});
const sender = createSender({ secret, journalPath, members: loadMembers(dir, allowHosts), run: browser.run });
listen(sender.server).then((url) => process.send!(url));
process.once('SIGTERM', async () => {
  await sender.shutdown();
  sender.server.close();
  await browser.close();
  process.disconnect();
});
