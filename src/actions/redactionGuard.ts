export type RedactionPattern = 'at_sign' | 'uuid' | 'account_id';

export type RedactedSection = {
  redacted: true;
  jsonPath: string;
  pattern: RedactionPattern;
};

export type RedactionViolation = {
  jsonPath: string;
  pattern: RedactionPattern;
};

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const HEX_ACCOUNT_ID_RE = /\b[0-9a-f]{24,}\b/i;
const COLON_ACCOUNT_ID_RE = /\b[0-9a-z]{4,}:[0-9a-z-]{8,}\b/i;

function detectPattern(value: string, strictPipeline: boolean): RedactionPattern | null {
  if (strictPipeline ? value.includes('@') : EMAIL_RE.test(value)) return 'at_sign';
  if (UUID_RE.test(value)) return 'uuid';
  if (strictPipeline && value.includes('accountId')) return 'account_id';
  if (HEX_ACCOUNT_ID_RE.test(value) || COLON_ACCOUNT_ID_RE.test(value)) return 'account_id';
  return null;
}

function appendObjectPath(basePath: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
    return `${basePath}.${key}`;
  }
  return `${basePath}[${JSON.stringify(key)}]`;
}

/**
 * Recursively scans string VALUES only (never object keys) for forbidden patterns.
 * Returns the first violation path and pattern, or null if clean.
 */
export function findRedactionViolation(
  value: unknown,
  path: string,
  forbidAccountIdSubstring: boolean,
): RedactionViolation | null {
  if (typeof value === 'string') {
    const pattern = detectPattern(value, forbidAccountIdSubstring);
    return pattern ? { jsonPath: path, pattern } : null;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const violation = findRedactionViolation(
        value[i],
        `${path}[${i}]`,
        forbidAccountIdSubstring,
      );
      if (violation) return violation;
    }
    return null;
  }

  if (value && typeof value === 'object') {
    for (const [key, propValue] of Object.entries(value)) {
      const violation = findRedactionViolation(
        propValue,
        appendObjectPath(path, key),
        forbidAccountIdSubstring,
      );
      if (violation) return violation;
    }
  }

  return null;
}

/**
 * Guards each top-level section independently. Any section whose string values
 * match a forbidden pattern is replaced with { redacted: true, jsonPath, pattern },
 * leaving all other sections intact.
 */
export function guardProbeSections<T extends Record<string, unknown>>(
  sections: T,
): Record<string, unknown> {
  const guarded: Record<string, unknown> = {};

  for (const [sectionKey, sectionValue] of Object.entries(sections)) {
    const forbidAccountIdSubstring = sectionKey === 'pipeline';
    const violation = findRedactionViolation(
      sectionValue,
      sectionKey,
      forbidAccountIdSubstring,
    );
    guarded[sectionKey] = violation
      ? {
          redacted: true,
          jsonPath: violation.jsonPath,
          pattern: violation.pattern,
        }
      : sectionValue;
  }

  return guarded;
}
