import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/config/env.ts';
import { findSensitiveContent } from '../src/safety/content-scan.ts';

function filesUnder(dir: string): string[] {
  const abs = path.join(REPO_ROOT, dir);
  return readdirSync(abs).flatMap((name) => {
    const p = path.join(abs, name);
    return statSync(p).isDirectory() ? filesUnder(path.join(dir, name)) : [path.join(dir, name)];
  });
}

describe('content scanner', () => {
  it('flags common secrets, real-looking emails and home paths', () => {
    expect(findSensitiveContent('alex@example.com wrote from example.org')).toEqual([]);
    expect(findSensitiveContent('key sk-abcdefghijklmnopqrstu')).toContain('openai_key');
    expect(findSensitiveContent('mail jane@gmail.com')).toContain('non_example_email');
    expect(findSensitiveContent('/Users/someone/notes.md')).toContain('home_path');
    expect(findSensitiveContent('call 503-555-0142')).toContain('phone_number');
    expect(findSensitiveContent('see https://docs.real-company.io/x')).toContain('non_example_url');
    expect(findSensitiveContent('see https://docs-share.example.net/r/1, auth PA-2026-0418827')).toEqual([]);
  });
});

describe('committed synthetic content', () => {
  const committed = [...filesUnder('fixtures/synthetic'), ...filesUnder('evaluation'), ...filesUnder('traces/examples')];

  it.each(committed)('%s contains no sensitive content', (file) => {
    expect(findSensitiveContent(readFileSync(path.join(REPO_ROOT, file), 'utf8'))).toEqual([]);
  });

  it('example traces are explicitly marked synthetic and sanitized', () => {
    for (const file of filesUnder('traces/examples')) {
      if (file.endsWith('README.md')) continue;
      expect(file.endsWith('.json'), `${file}: only .json traces are allowed`).toBe(true);
      const trace = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
      expect(trace, file).toMatchObject({ synthetic: true, sanitized: true });
    }
  });

  it('.env.example contains no secret values', () => {
    const env = readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8');
    for (const key of ['OPENAI_API_KEY', 'TREG_API_KEY', 'GRAPHIFY_API_KEY']) {
      expect(env).toMatch(new RegExp(`^${key}=$`, 'm'));
    }
  });
});

describe('runtime requirements', () => {
  it('.nvmrc names a Node major allowed by package.json engines', () => {
    const nvmrc = readFileSync(path.join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
    const engines = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).engines.node as string;
    expect(engines).toContain(`^${nvmrc}.`);
  });
});
