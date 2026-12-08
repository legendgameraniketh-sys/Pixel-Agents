// Recognising "you've used up your plan" errors from any of the AI CLIs, and when they reset.
//
// The exact wording differs per tool and changes over time, so this looks for the common phrases
// ("usage limit reached", "rate limit", "quota exceeded", "out of credits", HTTP 429 …) and only
// in a FAILED run, never in a normal answer that happens to mention rate limits.

const LIMIT_RE = new RegExp([
  'usage limit', 'limit (?:reached|exceeded|hit)', 'reached (?:your|the) [\\w -]*limit', 'hit (?:your|the) [\\w -]*limit',
  'rate[ -]?limit', 'quota (?:exceeded|exhausted|reached)', 'exceeded (?:your|the) [\\w -]*quota', 'insufficient (?:quota|credits)',
  'out of (?:credits|usage|quota)', 'credits? (?:exhausted|exceeded|depleted|used up)', 'no (?:remaining|more) (?:credits|quota|usage)',
  'too many requests', '\\b429\\b', 'resource[_ ]exhausted', 'weekly limit', '5-hour limit', 'five[- ]hour limit',
].join('|'), 'i');

function isLimitError(text) {
  return LIMIT_RE.test(String(text || ''));
}

// "resets 3pm", "resets at 15:40", "try again in 2 hours 5 minutes", "in 3 days", "…|1733400000"
function parseReset(text, now = Date.now()) {
  const t = String(text || '');
  const epoch = t.match(/\|(\d{10})(?:\b|$)/);
  if (epoch) return +epoch[1] * 1000;

  const units = { d: 86400e3, day: 86400e3, h: 3600e3, hr: 3600e3, hour: 3600e3, m: 60e3, min: 60e3, minute: 60e3, s: 1e3, sec: 1e3, second: 1e3 };
  const rel = t.match(/(?:in|after)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)/i);
  if (rel) {
    let ms = 0;
    for (const [, n, u] of rel[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)) {
      ms += +n * (units[u.toLowerCase().replace(/s$/, '')] || units[u.toLowerCase()] || 0);
    }
    if (ms > 0) return now + ms;
  }

  const at = t.match(/resets?\s+(?:at\s+|on\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (at) {
    let h = +at[1]; const m = +(at[2] || 0); const ap = (at[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h < 24 && m < 60) {
      const d = new Date(now); d.setHours(h, m, 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
  }
  return null;
}

// A connection problem (Wi-Fi/VPN switching, firewall or antivirus hiccup, server unreachable).
const NET_RE = /\bECONN(RESET|REFUSED|ABORTED)\b|\bETIMEDOUT\b|\bENOTFOUND\b|\bEAI_AGAIN\b|os error 100(13|51|53|54|60|61)|error sending request for url|tcp connect error|network (is )?unreachable|could not connect|failed to connect|connection (was )?(reset|refused|closed|timed out)|socket hang up|getaddrinfo|stream disconnected/i;
function isNetworkError(text) {
  return NET_RE.test(String(text || ''));
}

module.exports = { isLimitError, parseReset, isNetworkError };
