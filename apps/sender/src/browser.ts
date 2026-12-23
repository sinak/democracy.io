import { chromium, type Browser } from 'playwright';
import { fillForm } from '@dio/form-filler';
import type { RunLetter } from './queue.ts';

export function browserRunner(options: {
  artifactsDir?: string;
  allowHosts?: string[];
  executablePath?: string;
  chromiumSandbox?: boolean;
  timeoutMs?: number;
} = {}) {
  let current: Promise<Browser> | undefined;
  function browser() {
    if (!current) {
      current = chromium.launch({
        // The sender drains active letters before closing Chromium.
        handleSIGTERM: false,
        chromiumSandbox: options.chromiumSandbox ?? true,
        executablePath: options.executablePath,
      }).then((instance) => {
        instance.once('disconnected', () => { current = undefined; });
        return instance;
      }, (error) => {
        current = undefined;
        throw error;
      });
    }
    return current;
  }

  const run: RunLetter = async (member, fields, control) => {
    const instance = await browser();
    control.signal.throwIfAborted();
    const { outcome, field } = await fillForm(instance, member, fields, {
      ...control, strict: true, send: true, allowHosts: options.allowHosts, timeoutMs: options.timeoutMs,
      artifactsDir: /^\s*TEST\b/i.test(fields.$SUBJECT) ? options.artifactsDir : undefined,
    });
    return { outcome, field };
  };
  return { run, close: async () => (await current)?.close() };
}
