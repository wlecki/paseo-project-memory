/**
 * Refuses text that looks like a credential, since memory goes to model providers in later
 * prompts. It only knows common shapes, so it can miss secrets. It can't spot private details like
 * client names.
 */

/** Tokens with a fixed shape. The shape is enough, wherever it appears in the text. */
const TOKENS: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
  ["a private key", /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ["a GitLab token", /\bglpat-[A-Za-z0-9_-]{20,}/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["a Slack token", /\bxox[abeprs]-[A-Za-z0-9-]{10,}/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}/],
  ["a Stripe key", /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  // The digit keeps out names like sk-loading-spinner-container.
  ["an API key", /\bsk-(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{20,}/],
  ["a JSON web token", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];

/** `password: x`, `DB_PASSWORD='x'`, `"apiKey" => "x"` and PHP's `define('DB_PASSWORD', 'x')`. */
const ASSIGNMENT =
  /(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|secret[_-]?key)(?:["'`]?\s{0,5}(?:=>|=|:)\s{0,5}|["']\s{0,5},\s{0,5}(?=["']))["'`]?([^\s"'`,;]{8,200})/gi;
/** `scheme://user:password@host` */
const URL_LOGIN = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,100}:([^\s/@]{8,200})@/gi;
/** Variables, placeholders, code and links that say where a secret is, not what it is. */
const REFERENCE = /^(?:[$<{%*([]|process\.|import\.|os\.|env[.([]|getenv|op:\/\/|https?:|[~./]|1password\b)/i;
/** A name like R2_ACCESS_KEY_ID. Case matters here, so it's not part of REFERENCE. */
const VARIABLE_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** A letter and a digit, so words like "password: required" and local logins like postgres:postgres pass. */
function looksLikeCredential(value: string): boolean {
  return !REFERENCE.test(value) && !VARIABLE_NAME.test(value) && /[a-z]/i.test(value) && /\d/.test(value);
}

/** What the text seems to contain ("a GitHub token"), or null. Never returns the secret itself. */
export function findSecret(text: string): string | null {
  for (const [name, pattern] of TOKENS) if (pattern.test(text)) return name;
  for (const match of text.matchAll(URL_LOGIN)) if (looksLikeCredential(match[1])) return "a login in a URL";
  for (const match of text.matchAll(ASSIGNMENT)) if (looksLikeCredential(match[1])) return "a password or key";
  return null;
}
