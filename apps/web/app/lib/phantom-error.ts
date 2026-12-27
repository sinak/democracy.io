// Phantom can echo any part of a letter. Even a word ending in "Error" can be user input.
const EXCEPTION = /\b(?:NoMethodError|ArgumentError|RuntimeError|TypeError|NameError|KeyError|StandardError|SocketError|EOFError|JSON::ParserError|OpenSSL::SSL::SSLError|ActiveRecord::StatementInvalid|PG::ConnectionBad|Faraday::ConnectionFailed|Net::ReadTimeout|Net::OpenTimeout|Timeout::Error)\b/;
const ERRNO = /\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE|ENOENT|EMFILE|ENOSPC)\b/;

export function phantomReason(body: string): string | null {
  const text = body.slice(0, 4096);
  const reason = text.match(EXCEPTION)?.[0] ?? text.match(ERRNO)?.[0];
  if (reason) return reason;
  const status = text.match(/\bHTTP(?:\/\d(?:\.\d)?)?\s+([45]\d\d)\b/i);
  if (status) return `HTTP ${status[1]}`;
  return /\b(?:timeout|timed out)\b/i.test(text) ? "timeout" : null;
}
