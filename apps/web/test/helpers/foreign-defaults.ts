/**
 * Runs `fn` as a browser abroad would: numbers and dates formatted without an
 * explicit locale or time zone come out German and in Kiritimati time (UTC+14).
 * Tests and CI run in en-US and UTC, the same as the server, so without this a
 * page that leans on the defaults prints the same text here and the bug (server
 * and browser disagreeing, React error 418) stays invisible.
 */
export async function withForeignDefaults<T>(fn: () => T | Promise<T>): Promise<T> {
  const number = Number.prototype.toLocaleString;
  const dateString = Date.prototype.toLocaleString;
  const dateDay = Date.prototype.toLocaleDateString;
  const dateTime = Date.prototype.toLocaleTimeString;
  const abroad = <F extends (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) => string>(real: F) =>
    function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return real.call(this, locales ?? "de-DE", options?.timeZone ? options : { ...options, timeZone: "Pacific/Kiritimati" });
    };
  Number.prototype.toLocaleString = function (this: number, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
    return number.call(this, locales ?? "de-DE", options);
  } as typeof number;
  Date.prototype.toLocaleString = abroad(dateString) as typeof dateString;
  Date.prototype.toLocaleDateString = abroad(dateDay) as typeof dateDay;
  Date.prototype.toLocaleTimeString = abroad(dateTime) as typeof dateTime;
  try {
    return await fn();
  } finally {
    Number.prototype.toLocaleString = number;
    Date.prototype.toLocaleString = dateString;
    Date.prototype.toLocaleDateString = dateDay;
    Date.prototype.toLocaleTimeString = dateTime;
  }
}
