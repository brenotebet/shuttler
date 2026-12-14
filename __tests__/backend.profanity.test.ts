// __tests__/backend.profanity.test.ts
// backend/profanity.ts is the authoritative server-side check, hand-copied
// from src/utils/profanity.ts because the backend tsconfig can't import ../src.
// These tests run the server copy against the same cases as the client copy
// and fail if the two blocklists or leet maps drift apart.

import fs from 'fs';
import path from 'path';
import { containsProfanity as serverCheck } from '../backend/profanity';
import { containsProfanity as clientCheck } from '../src/utils/profanity';

const CLEAN = [
  'Main Entrance', 'McKendree University', 'Morning Loop', 'Library Stop',
  'class schedule', 'AI assistant', 'Scunthorpe', 'Cockburn Street', 'grass',
  'analysis', 'Shitake',
];

const PROFANE = [
  'fuck', 'this is shit', 'Bitch Stop', 'sh1t', '@sshole', 'f4ggot',
  'f u c k', 's.h.i.t', 'f-u-c-k off', 'fuuuck', 'shiiit', 'ffffuck off',
];

describe('backend containsProfanity', () => {
  it('returns false for empty and clean text', () => {
    expect(serverCheck('')).toBe(false);
    expect(serverCheck(null)).toBe(false);
    expect(serverCheck(undefined)).toBe(false);
    for (const text of CLEAN) expect(serverCheck(text)).toBe(false);
  });

  it('flags profanity and its obfuscated forms', () => {
    for (const text of PROFANE) expect(serverCheck(text)).toBe(true);
  });

  it('gives the same verdict as the client copy', () => {
    for (const text of [...CLEAN, ...PROFANE]) {
      expect(serverCheck(text)).toBe(clientCheck(text));
    }
  });
});

// Pull the `const NAME ... = [ ... ];` or `{ ... };` literal out of a source
// file and strip comments and whitespace, so only the entries are compared.
function literalOf(file: string, name: string): string {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const match = source.match(new RegExp(`const ${name}\\b[^=]*=\\s*([\\[{][\\s\\S]*?[\\]}]);`));
  if (!match) throw new Error(`${name} not found in ${file}`);
  return match[1].replace(/\/\/.*$/gm, '').replace(/\s+/g, '');
}

describe('backend and client profanity copies', () => {
  it.each(['BLOCKLIST', 'LEET_MAP'])('have the same %s', (name) => {
    expect(literalOf('backend/profanity.ts', name)).toBe(literalOf('src/utils/profanity.ts', name));
  });
});
