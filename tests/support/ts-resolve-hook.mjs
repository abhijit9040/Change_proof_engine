import { existsSync } from 'node:fs';
import { extname } from 'node:path/posix';

export async function resolve(specifier, context, nextResolve) {
  const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
  if (!isRelative || !context.parentURL?.startsWith('file:')) {
    return nextResolve(specifier, context);
  }

  const lastSegment = specifier.split('/').pop() ?? '';
  if (extname(lastSegment) !== '') {
    return nextResolve(specifier, context);
  }

  for (const suffix of ['.ts', '/index.ts']) {
    const candidate = new URL(`${specifier}${suffix}`, context.parentURL);
    if (existsSync(candidate)) {
      return nextResolve(candidate.href, context);
    }
  }

  return nextResolve(specifier, context);
}
