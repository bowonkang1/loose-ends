/**
 * Heuristic scan for content that must not be committed in synthetic fixtures
 * or sanitized example traces. It catches common mistakes; it is not a proof
 * that a file is free of personal data.
 */
const SECRET_PATTERNS: [string, RegExp][] = [
  ['openai_key', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['github_token', /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ['aws_access_key', /\bAKIA[0-9A-Z]{16}\b/],
  ['slack_token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['bearer_token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/],
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['home_path', /(\/Users\/|\/home\/|C:\\Users\\)[^\s/\\]+/],
];

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const SAFE_EMAIL_DOMAIN = /(^|\.)example\.(com|org|net)$/i;

export function findSensitiveContent(text: string): string[] {
  const findings = SECRET_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
  for (const match of text.matchAll(EMAIL)) {
    if (!SAFE_EMAIL_DOMAIN.test(match[1]!)) {
      findings.push('non_example_email');
      break;
    }
  }
  return findings;
}
