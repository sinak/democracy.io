import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import { LEGACY_URL_SCRIPT } from "../app/lib/legacy-urls";

function startup(pathname: string, native?: typeof TextEncoderStream) {
  const browser = createContext({
    location: { pathname, hash: "" },
    ReadableStream,
    TransformStream,
    TextEncoder,
    ...(native && { TextEncoderStream: native }),
  });
  browser.window = browser;
  runInContext(LEGACY_URL_SCRIPT, browser);
  return browser;
}

it.each(["/", "/write"])("streams React Router hydration data without native TextEncoderStream on %s", async (path) => {
  const browser = startup(path);
  // React Router's inline bootstrap runs before the client bundle can install a fallback.
  const stream = runInContext(`
    new ReadableStream({ start(controller) {
      controller.enqueue("café \\ud83d");
      controller.enqueue("\\uddf3!\\ud800");
      controller.close();
    }}).pipeThrough(new TextEncoderStream())
  `, browser);
  expect(await new Response(stream).text()).toBe("café 🗳!\uFFFD");
});

it("keeps the browser's native encoder stream when present", () => {
  expect(startup("/", TextEncoderStream).TextEncoderStream).toBe(TextEncoderStream);
});
