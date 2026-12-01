const crypto = require('crypto');

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const CODE_REGEX = /^[a-zA-Z0-9_-]{3,32}$/;
const RESERVED_CODES = new Set(['api', 'docs', 'health']);

function generateCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return result;
}

function isValidCodeFormat(code) {
  if (typeof code !== 'string') return false;
  if (!CODE_REGEX.test(code)) return false;
  return !RESERVED_CODES.has(code.toLowerCase());
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
    return false;
  }
  try {
    const parsed = new URL(value);
    const isHttpProtocol = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    return isHttpProtocol && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function formatLink(row, baseUrl) {
  return {
    code: row.code,
    originalUrl: row.original_url,
    shortUrl: `${baseUrl}/${row.code}`,
    clicks: row.clicks,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

module.exports = {
  generateCode,
  isValidCodeFormat,
  isValidHttpUrl,
  formatLink,
};