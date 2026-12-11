/**
 * What Satori may fetch while drawing a card (render.server.ts). Letters our fonts lack (other
 * scripts) are drawn in the bundled Noto Sans or left out: no text goes to Google Fonts. A few
 * emoji come from Twemoji; a slow or missing one is left out rather than failing the image.
 */
const MAX_EMOJI = 12;

type Next = () => Promise<unknown>;

const BLANK = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')}`;

export function limitedAssets() {
  let emoji = 0;
  return async (code: string, _segment: string, next: Next): Promise<[] | string> => {
    if (code !== "emoji") return [];
    // An emoji we can't fetch is drawn as nothing, not as a box.
    if (++emoji > MAX_EMOJI) return BLANK;
    const timeout = new Promise<string>((resolve) => setTimeout(() => resolve(BLANK), 3000));
    return Promise.race([next().then((r) => (typeof r === "string" ? r : BLANK), () => BLANK), timeout]);
  };
}
