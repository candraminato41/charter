import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8');
const SITE = 'https://charterhome.dev/';

test('sitemap.xml names every public page once, and none marked noindex', () => {
  const listed = [...read('sitemap.xml').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  const pages = readdirSync(new URL('.', import.meta.url))
    // index.html is the storefront, on its own name; home.html is what charterhome.dev/ serves.
    .filter((f) => f.endsWith('.html') && f !== 'index.html' && !/<meta name="robots" content="noindex">/.test(read(f)))
    .map((f) => SITE + (f === 'home.html' ? '' : f.slice(0, -'.html'.length)));
  assert.ok(!pages.includes(SITE + 'allow'));
  assert.deepEqual([...listed].sort(), [...pages, SITE + 'llms.txt'].sort());
});

test('robots.txt shuts nothing out and points at the sitemap', () => {
  const lines = read('robots.txt').split('\n');
  assert.deepEqual(lines.filter((l) => /^(dis)?allow:/i.test(l)), ['Disallow:']);
  assert.ok(lines.includes(`Sitemap: ${SITE}sitemap.xml`));
});
