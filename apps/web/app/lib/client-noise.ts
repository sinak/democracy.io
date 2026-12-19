// Errors caused by browser extensions, ad blockers, in-app browsers, old browsers or the network, not by our code.
// Its own small module: report-error.ts (in every page) needs it without the rest of error-privacy.ts.
export const CLIENT_NOISE = [
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  /extension:\/\//i,
  /Failed to fetch|NetworkError|Load failed|network error/i,
  /^Non-Error (promise rejection|thrown)/i,
  /Importing a module script failed|error loading dynamically imported module/i,
  // Safari can attribute the Dark Reader extension's injected script to the page itself.
  /^Can't find variable: DarkReader$/,
  // Globals that in-app and wallet browsers inject into every page and then trip over
  // (Chrome and Firefox on iOS, crypto wallets, Facebook/Instagram, Edge on iOS). Our code uses none of them.
  /__gCrWeb|__firefox__|window\.ethereum|_AutofillCallbackHandler|instantSearchSDKJSBridgeClearHighlight/,
];

export function isClientNoise(message: string, stack?: string | null): boolean {
  return (stack ? /extension:\/\//.test(stack) : false) || CLIENT_NOISE.some((re) => re.test(message));
}
