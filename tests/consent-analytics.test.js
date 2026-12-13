// Tests for js/consent-analytics.js: the consent gate, the address GA4 is
// given, Decline, and withdrawal. Run with `npm test` (node:test, no deps).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ca = require('../js/consent-analytics.js');
const { makeWindow } = require('./fake-window.js');

const GA_URL = 'https://www.googletagmanager.com/gtag/js?id=G-GNGRWDJCJ3';
const KEY = ca.CONSENT_KEY;

function calls(win) {
  return (win.dataLayer || []).map((a) => Array.from(a));
}
function pageViews(win) {
  return calls(win).filter((c) => c[0] === 'event' && c[1] === 'page_view');
}

// ── The consent gate ──

test('before any choice: banner shown, no gtag.js request, no dataLayer, no page_view', () => {
  const f = makeWindow();
  ca.boot(f.win);
  assert.ok(f.banner(), 'banner shown');
  assert.equal(f.gaScripts().length, 0, 'no gtag.js script');
  assert.equal(f.win.dataLayer, undefined, 'no dataLayer');
  assert.equal(f.win.gtag, undefined, 'no gtag function');
});

test('loadGa itself refuses without consent, whoever calls it', () => {
  for (const storage of [{}, { [KEY]: 'declined' }]) {
    const f = makeWindow({ storage });
    assert.equal(ca.loadGa(f.win), false);
    assert.equal(f.gaScripts().length, 0);
    assert.equal(f.win.dataLayer, undefined);
  }
});

test('Accept loads gtag.js from the standard URL and sends one page_view', () => {
  const f = makeWindow({ href: 'https://nobleworld.biz/nebulab.html?utm_source=news&send_id=42#x' });
  ca.boot(f.win);
  f.button('Accept').click();
  assert.equal(f.store.get(KEY), 'accepted');
  assert.equal(f.banner(), null, 'banner gone');
  const scripts = f.gaScripts();
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, GA_URL);
  assert.equal(pageViews(f.win).length, 1);
  assert.equal(pageViews(f.win)[0][2].page_location, 'https://nobleworld.biz/nebulab.html?utm_source=news');
});

test('Consent Mode v2 declares the three ad types denied, before config and page_view', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  const c = calls(f.win);
  const def = c.findIndex((x) => x[0] === 'consent' && x[1] === 'default');
  assert.ok(def >= 0, 'consent default sent');
  assert.deepEqual(c[def][2], {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted',
  });
  const cfg = c.findIndex((x) => x[0] === 'config');
  assert.ok(def < cfg, 'consent default comes before config');
  assert.equal(c[cfg][2].send_page_view, false);
});

test('a stored Accept loads GA4 on the next page without asking again', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  assert.equal(f.banner(), null);
  assert.equal(f.gaScripts().length, 1);
  assert.equal(pageViews(f.win).length, 1);
});

test('a stored Decline loads nothing, shows no banner and sets the opt-out flag', () => {
  const f = makeWindow({ storage: { [KEY]: 'declined' } });
  ca.boot(f.win);
  assert.equal(f.banner(), null);
  assert.equal(f.gaScripts().length, 0);
  assert.equal(f.win.dataLayer, undefined);
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], true);
});

test('Decline in the banner loads nothing and expires leftover _ga cookies', () => {
  const f = makeWindow({ cookies: { _ga: 'GA1.1.1', '_ga_GNGRWDJCJ3': 'GS1', other: 'keep' } });
  ca.boot(f.win);
  f.button('Decline').click();
  assert.equal(f.store.get(KEY), 'declined');
  assert.equal(f.gaScripts().length, 0);
  assert.equal(f.win.dataLayer, undefined);
  assert.equal(f.cookies.has('_ga'), false);
  assert.equal(f.cookies.has('_ga_GNGRWDJCJ3'), false);
  assert.equal(f.cookies.get('other'), 'keep', 'other cookies untouched');
  assert.ok(f.cookieWrites.some((w) => w.startsWith('_ga=;') && w.includes('domain=.nobleworld.biz')), 'expired at the parent domain too');
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], true);
});

test('storage that cannot be read counts as no consent', () => {
  const f = makeWindow({ storageBroken: true });
  ca.boot(f.win);
  assert.equal(f.gaScripts().length, 0);
  assert.equal(f.win.dataLayer, undefined);
});

test('with storage blocked, Accept still closes the banner and loads GA4 for this page', () => {
  const f = makeWindow({ storageBroken: true });
  ca.boot(f.win);
  f.button('Accept').click();
  assert.equal(f.banner(), null, 'banner stays closed');
  assert.equal(f.gaScripts().length, 1);
});

test('with storage blocked, Decline closes the banner and loads nothing', () => {
  const f = makeWindow({ storageBroken: true });
  ca.boot(f.win);
  f.button('Decline').click();
  assert.equal(f.banner(), null);
  assert.equal(f.gaScripts().length, 0);
});

test('the banner is the first thing in the page, for keyboard and screen reader users', () => {
  const f = makeWindow();
  ca.boot(f.win);
  assert.equal(f.doc.body.firstChild, f.banner());
});

test('an unknown stored value is not consent and asks again', () => {
  const f = makeWindow({ storage: { [KEY]: 'yes' } });
  ca.boot(f.win);
  assert.equal(f.gaScripts().length, 0);
  assert.ok(f.banner());
});

test('a redirect page loads no GA4 and shows no banner, even after Accept', () => {
  const f = makeWindow({ redirect: true, storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  assert.equal(f.gaScripts().length, 0);
  assert.equal(f.win.dataLayer, undefined);
  assert.equal(f.banner(), null);
});

test('GA4 loads once however often the choice is re-applied', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  ca.apply(f.win);
  f.fireWindow('storage', { key: KEY });
  assert.equal(f.gaScripts().length, 1);
  assert.equal(pageViews(f.win).length, 1);
});

// ── The address GA4 is given ──

test('pageAddress keeps origin, path and only the five utm parameters, in order', () => {
  assert.equal(
    ca.pageAddress('https://nobleworld.biz/a/b.html?utm_content=c&email=x%40y.com&utm_source=s&send_id=9&utm_medium=m&utm_campaign=k&utm_term=t&token=z#frag'),
    'https://nobleworld.biz/a/b.html?utm_source=s&utm_medium=m&utm_campaign=k&utm_term=t&utm_content=c',
  );
});

test('pageAddress drops the fragment and every non-utm parameter', () => {
  assert.equal(ca.pageAddress('https://nobleworld.biz/index.html?q=1#issues'), 'https://nobleworld.biz/index.html');
});

test('pageAddress drops a utm value holding @ or longer than 100 characters', () => {
  const long = 'a'.repeat(101);
  const ok = 'b'.repeat(100);
  assert.equal(
    ca.pageAddress(`https://nobleworld.biz/?utm_source=me%40mail.com&utm_medium=${long}&utm_campaign=${ok}`),
    `https://nobleworld.biz/?utm_campaign=${ok}`,
  );
});

test('pageAddress on an unparseable address keeps only the part before ? or #', () => {
  assert.equal(ca.pageAddress('not a url?token=1'), 'not a url');
  assert.equal(ca.pageAddress('/rel#x'), '/rel');
  assert.equal(ca.pageAddress(''), '');
});

test('page_location and page_referrer are stripped in set, config and page_view', () => {
  const f = makeWindow({
    href: 'https://nobleworld.biz/index.html?utm_medium=email&id=7#issues',
    referrer: 'https://nobleworld.biz/whoweare.html?email=a%40b.com&utm_source=x#top',
    storage: { [KEY]: 'accepted' },
  });
  ca.boot(f.win);
  const want = {
    page_location: 'https://nobleworld.biz/index.html?utm_medium=email',
    page_referrer: 'https://nobleworld.biz/whoweare.html?utm_source=x',
  };
  const c = calls(f.win);
  const set = c.find((x) => x[0] === 'set');
  const cfg = c.find((x) => x[0] === 'config');
  assert.deepEqual(set[1], want);
  assert.equal(cfg[2].page_location, want.page_location);
  assert.equal(cfg[2].page_referrer, want.page_referrer);
  assert.deepEqual(pageViews(f.win)[0][2], want);
});

// ── Withdrawal ──

test('Cookie settings after Accept: cookies expire, opt-out flag set, consent denied, page reloads once', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' }, cookies: { _ga: 'GA1.1.1' } });
  ca.boot(f.win);
  f.settingsLink().click();
  assert.equal(f.store.has(KEY), false, 'choice forgotten, so the banner asks after the reload');
  assert.equal(f.cookies.has('_ga'), false);
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], true);
  const upd = calls(f.win).filter((x) => x[0] === 'consent' && x[1] === 'update');
  assert.deepEqual(upd[upd.length - 1][2], { analytics_storage: 'denied' });
  assert.equal(f.reloads, 1);
  f.settingsLink().click();
  assert.equal(f.reloads, 1, 'reloads once');
});

test('Cookie settings before GA4 loaded: no reload, the banner returns', () => {
  const f = makeWindow({ storage: { [KEY]: 'declined' } });
  ca.boot(f.win);
  assert.equal(f.banner(), null);
  f.settingsLink().click();
  assert.equal(f.reloads, 0);
  assert.ok(f.banner(), 'banner shown again');
  assert.equal(f.gaScripts().length, 0);
});

test('a withdrawal in another tab reloads a hidden page only when it is shown', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' }, hidden: true, cookies: { _ga: 'GA1.1.1' } });
  ca.boot(f.win);
  f.store.delete(KEY);
  f.fireWindow('storage', { key: KEY });
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], true, 'off at once');
  assert.equal(f.cookies.has('_ga'), false);
  assert.equal(f.reloads, 0, 'not while hidden');
  f.show();
  assert.equal(f.reloads, 1);
});

test('accepting again in another tab before the reload switches GA4 back on, without a reload', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' }, hidden: true });
  ca.boot(f.win);
  f.store.set(KEY, 'declined');
  f.fireWindow('storage', { key: KEY });
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], true);
  f.store.set(KEY, 'accepted');
  f.fireWindow('storage', { key: KEY });
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], false);
  f.show();
  assert.equal(f.reloads, 0);
  assert.equal(pageViews(f.win).length, 1, 'no second page_view');
});

test('Accept in another tab loads GA4 here and removes the banner', () => {
  const f = makeWindow();
  ca.boot(f.win);
  assert.ok(f.banner());
  f.store.set(KEY, 'accepted');
  f.fireWindow('storage', { key: KEY });
  assert.equal(f.banner(), null);
  assert.equal(f.gaScripts().length, 1);
});

test('a page restored from the back/forward cache re-reads the choice', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  f.store.set(KEY, 'declined');
  f.fireWindow('pageshow', { persisted: true });
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], true);
  assert.equal(f.reloads, 1);
});

// ── The copy ──

test('the banner copy has no em dash, en dash or semicolon', () => {
  assert.doesNotMatch(ca.BANNER_TEXT, /[–—;]/);
  const f = makeWindow();
  ca.boot(f.win);
  assert.equal(f.banner().getAttribute('role'), 'region');
  assert.equal(f.banner().getAttribute('aria-label'), 'Cookie consent');
});

test('storage cleared in another tab (key null) withdraws here too', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  f.store.clear();
  f.fireWindow('storage', { key: null });
  assert.equal(f.win['ga-disable-G-GNGRWDJCJ3'], true);
  assert.equal(f.reloads, 1);
});

test('a storage event for another key changes nothing', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  f.store.set(KEY, 'declined');
  f.fireWindow('storage', { key: 'something-else' });
  assert.notEqual(f.win['ga-disable-G-GNGRWDJCJ3'], true);
  assert.equal(f.reloads, 0);
});

test('closing the banner from inside it moves focus to Cookie settings', () => {
  const f = makeWindow();
  ca.boot(f.win);
  const decline = f.button('Decline');
  decline.focus();
  decline.click();
  assert.equal(f.doc.activeElement, f.settingsLink());
});

test('Cookie settings on a page that reloads does not flash the banner first', () => {
  const f = makeWindow({ storage: { [KEY]: 'accepted' } });
  ca.boot(f.win);
  f.settingsLink().click();
  assert.equal(f.reloads, 1);
  assert.equal(f.banner(), null);
});

test('the page padding is put back when the banner goes', () => {
  const f = makeWindow();
  f.doc.body.style.paddingBottom = '7px';
  ca.boot(f.win);
  f.banner().offsetHeight = 100;
  f.fireWindow('resize', {});
  assert.equal(f.doc.body.style.paddingBottom, '132px');
  f.button('Decline').click();
  assert.equal(f.doc.body.style.paddingBottom, '7px');
});
