// Every page loads js/consent-analytics.js and carries a Cookie settings
// control. Walks every .html file in the site, subfolders included.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'js', 'consent-analytics.js');

// Google Search Console's site-verification file. Google checks its content
// byte for byte, so it carries nothing else. It is not a page anyone reads.
const VERIFICATION = {
  'googlefd2ff8ec335b3636.html': 'google-site-verification: googlefd2ff8ec335b3636.html',
};

function htmlFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...htmlFiles(p));
    else if (e.name.toLowerCase().endsWith('.html') || e.name.toLowerCase().endsWith('.htm')) out.push(p);
  }
  return out;
}

const files = htmlFiles(ROOT);

test('the walk finds the whole site', () => {
  assert.ok(files.length >= 66, `found ${files.length} html files`);
  assert.ok(files.some((f) => f.includes(`${path.sep}nebulajmsarchives${path.sep}`)), 'subfolders included');
});

for (const file of files) {
  const rel = path.relative(ROOT, file);
  const raw = fs.readFileSync(file, 'utf8');
  // An include or a control inside an HTML comment does not count.
  const body = raw.replace(/<!--[\s\S]*?-->/g, '');
  if (Object.prototype.hasOwnProperty.call(VERIFICATION, rel)) {
    test(`${rel} is the unchanged verification file`, () => {
      assert.equal(raw.trim(), VERIFICATION[rel]);
    });
    continue;
  }
  test(`${rel} loads the consent script and has Cookie settings`, () => {
    const srcs = [...body.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]);
    const resolved = srcs.map((s) => (s.startsWith('/') ? path.join(ROOT, s) : path.resolve(path.dirname(file), s)));
    assert.ok(resolved.includes(SCRIPT), `no <script src> resolving to js/consent-analytics.js (found: ${srcs.join(', ') || 'none'})`);
    assert.match(body, /<(button|a)\b[^>]*\bdata-cookie-settings\b[^>]*>\s*Cookie settings\s*<\/(button|a)>/, 'no Cookie settings control');
    // A page with its own look (not a redirect) also loads the banner styles.
    if (!/http-equiv="refresh"/i.test(body)) {
      const css = [...body.matchAll(/<link\b[^>]*\bhref="([^"]+consent\.css)"/gi)].map((m) => path.resolve(path.dirname(file), m[1]));
      assert.ok(css.includes(path.join(ROOT, 'css', 'consent.css')), 'no css/consent.css');
    }
  });
}

test('no page loads gtag.js directly, outside the consent script', () => {
  for (const file of files) {
    const body = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(body, /googletagmanager\.com|gtag\(/, path.relative(ROOT, file));
  }
});
