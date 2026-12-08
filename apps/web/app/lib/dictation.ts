/**
 * Helpers for the browser's built-in speech recognition (Web Speech API).
 * Kept free of React so they can be unit tested.
 */

/**
 * Chrome on Android (and sometimes Safari on iOS) repeats earlier words in each new
 * final result ("hello", then "hello world"), or sends the same final twice.
 * Given the last final we used and a new one, return only the new words to append.
 */
export function newWords(previousFinal: string, nextFinal: string): string {
  const prev = previousFinal.trim();
  const next = nextFinal.trim();
  if (!prev) return next;
  if (next.toLowerCase().startsWith(prev.toLowerCase())) return next.slice(prev.length).trim();
  return next;
}

/** What to tell the person when recognition fails. null = say nothing (they stopped it). */
export function dictationErrorMessage(code: string): string | null {
  switch (code) {
    case "aborted":
      return null;
    case "no-speech":
      return "We didn't hear anything. Tap the microphone and try again.";
    case "audio-capture":
      return "We couldn't find a microphone. You can type instead.";
    case "not-allowed":
      return "Microphone access is blocked. Allow it in your browser's site settings, or type instead.";
    case "service-not-allowed":
      return "Voice notes aren't available here. On an iPhone or iPad, turn on Dictation in Settings, then try again. Or type instead.";
    case "network":
      return "Your browser couldn't reach its speech service, so voice notes aren't working right now. You can type instead.";
    case "language-not-supported":
      return "Your browser can't take voice notes in English. You can type instead.";
    default:
      return "Voice notes stopped working. You can type instead.";
  }
}
