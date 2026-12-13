/* Cookie consent and Google Analytics 4 for nobleworld.biz.
 *
 * Adapted from Foragentis-web (lib/consent.mjs, lib/ga4-loader.mjs,
 * lib/redact-page-location.mjs, PR #555) for a static site: no framework, no
 * build step, no client-side navigation and no forms.
 *
 * The rules (operator, 2026-12-13):
 * - Before the visitor accepts, nothing is sent: no gtag.js request, no
 *   dataLayer, no page_view.
 * - After Accept, GA4 loads in the same page and sends one page_view.
 *   Consent Mode v2 declares the three ad types denied.
 * - GA4 is given page_location and page_referrer as origin and path, plus
 *   only the five utm_* parameters. A utm value holding '@' or longer than
 *   100 characters is dropped. No other parameter and no fragment is sent.
 * - Decline, or a withdrawal through "Cookie settings", expires the _ga
 *   cookies and sets GA4's own opt-out flag (window['ga-disable-<id>']). A
 *   page that had already loaded GA4 reloads once, so the next page starts
 *   without it.
 *
 * The choice is stored in localStorage under CONSENT_KEY. A change in another
 * tab arrives as a `storage` event, and a page restored from the back/forward
 * cache re-reads it on `pageshow`.
 *
 * The same file runs in the browser (it boots itself) and in Node, where the
 * tests require it and drive it with a fake window (tests/consent-analytics.test.js).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else if (root && root.document) {
    root.NebulaConsent = api;
    api.boot(root);
  }
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var GA_ID = 'G-GNGRWDJCJ3';
  var CONSENT_KEY = 'nebula-cookie-consent';
  var ACCEPTED = 'accepted';
  var DECLINED = 'declined';
  var KEPT_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  var UTM_MAX = 100;
  // Per-window state, kept on the window so a second copy of this script on
  // one page shares it rather than loading GA4 twice.
  var STATE = '__nebulaConsent';

  function gaSrc(id) {
    return 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
  }

  function state(win) {
    if (!win[STATE]) win[STATE] = { loaded: false, reloading: false, waiting: false, banner: null, booted: false, memory: null };
    return win[STATE];
  }

  // ── The stored choice ──

  // Where storage is blocked, the choice made on this page is remembered for
  // this page only (state.memory), so Accept or Decline still closes the
  // banner instead of bringing it straight back.
  function readChoice(win) {
    try {
      return win.localStorage.getItem(CONSENT_KEY);
    } catch (e) {
      return state(win).memory;
    }
  }

  // True only for an explicit Accept. Storage that cannot be read is no consent.
  function consentGiven(win) {
    return readChoice(win) === ACCEPTED;
  }

  // True when no choice is stored, so the banner should ask.
  function choicePending(win) {
    var v = readChoice(win);
    return v !== ACCEPTED && v !== DECLINED;
  }

  function writeChoice(win, value) {
    state(win).memory = value;
    try {
      if (value === null) win.localStorage.removeItem(CONSENT_KEY);
      else win.localStorage.setItem(CONSENT_KEY, value);
    } catch (e) { /* storage blocked: the choice lasts for this page only */ }
  }

  // ── The address GA4 is given ──

  // Origin and path, plus the five utm_* parameters when present, in a fixed
  // order. A utm value holding '@' or longer than UTM_MAX is dropped. No other
  // parameter and no fragment. An address that does not parse gives the part
  // before any '?' or '#'.
  function pageAddress(href) {
    var raw = String(href || '');
    if (!raw) return '';
    var url;
    try {
      url = new URL(raw);
    } catch (e) {
      return raw.split(/[?#]/)[0];
    }
    var kept = [];
    for (var i = 0; i < KEPT_PARAMS.length; i++) {
      var n = KEPT_PARAMS[i];
      var v = url.searchParams.get(n);
      if (v !== null && v.indexOf('@') === -1 && v.length <= UTM_MAX) {
        kept.push(encodeURIComponent(n) + '=' + encodeURIComponent(v));
      }
    }
    return url.origin + url.pathname + (kept.length ? '?' + kept.join('&') : '');
  }

  // ── GA4 ──

  // Expires GA4's own first-party cookies (_ga and _ga_<id>) at the page's
  // host and at each parent domain they may have been written to, so a later
  // Accept starts a new client id.
  function expireGaCookies(win) {
    var doc = win.document;
    var raw = '';
    try { raw = String(doc.cookie || ''); } catch (e) { return; }
    var names = raw.split(';').map(function (c) { return c.split('=')[0].trim(); })
      .filter(function (n) { return n === '_ga' || n.indexOf('_ga_') === 0; });
    var host = '';
    try { host = String(win.location.hostname || ''); } catch (e) { host = ''; }
    var parts = host.split('.');
    var domains = [''];
    for (var i = 0; i < parts.length - 1; i++) domains.push('; domain=.' + parts.slice(i).join('.'));
    names.forEach(function (n) {
      domains.forEach(function (d) {
        try { doc.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + d; } catch (e) { /* blocked */ }
      });
    });
  }

  // A page whose only job is to send the visitor elsewhere (a meta refresh)
  // loads no GA4 and shows no banner: the page it sends to does both, and a
  // page_view here would count one visit twice.
  function isRedirectPage(doc) {
    try {
      // No case-insensitive selector flag: older browsers throw on it.
      // Every redirect page here writes the attribute in lower case.
      return Boolean(doc.querySelector('meta[http-equiv="refresh"]'));
    } catch (e) {
      return false;
    }
  }

  function gaPresent(win) {
    try {
      return Boolean(win.document.querySelector('script[src="' + gaSrc(GA_ID) + '"]'));
    } catch (e) {
      return false;
    }
  }

  // Loads GA4 once, and only with consent given. Returns whether it loaded.
  function loadGa(win) {
    var st = state(win);
    var doc = win.document;
    if (!consentGiven(win) || isRedirectPage(doc)) return false;
    if (st.loaded || gaPresent(win)) {
      // Accepted again (in another tab) while this page waited, hidden, to
      // reload after a withdrawal: GA4 is still here, switched off, so it is
      // switched back on. No second page_view: this page was counted once.
      if (win['ga-disable-' + GA_ID] === true && typeof win.gtag === 'function') {
        win['ga-disable-' + GA_ID] = false;
        win.gtag('consent', 'update', { analytics_storage: 'granted' });
      }
      return false;
    }
    st.loaded = true;
    win['ga-disable-' + GA_ID] = false;
    win.dataLayer = win.dataLayer || [];
    if (typeof win.gtag !== 'function') {
      // Must forward `arguments` itself: gtag.js reads the Arguments object.
      win.gtag = function gtag() { win.dataLayer.push(arguments); };
    }
    var page_location = pageAddress(win.location.href);
    var page_referrer = pageAddress(doc.referrer);
    win.gtag('consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'granted'
    });
    win.gtag('js', new Date());
    // `set` and the config both carry the address, because GA4's own events
    // (enhanced measurement) take the configured value rather than the live
    // address. page_view is sent once, as an event, with send_page_view off.
    win.gtag('set', { page_location: page_location, page_referrer: page_referrer });
    win.gtag('config', GA_ID, { send_page_view: false, page_location: page_location, page_referrer: page_referrer });
    win.gtag('event', 'page_view', { page_location: page_location, page_referrer: page_referrer });
    var s = doc.createElement('script');
    s.async = true;
    s.src = gaSrc(GA_ID);
    doc.head.appendChild(s);
    return true;
  }

  // Turns GA4 off in this page: the cookies go, the opt-out flag is set so it
  // sends nothing at all, and consent is updated to denied. A page that had
  // loaded GA4 reloads once (when the visitor can see it), because a loaded
  // script cannot be unloaded.
  function disableGa(win) {
    var st = state(win);
    expireGaCookies(win);
    win['ga-disable-' + GA_ID] = true;
    if (!st.loaded && !gaPresent(win)) return;
    if (typeof win.gtag === 'function') win.gtag('consent', 'update', { analytics_storage: 'denied' });
    reloadWhenVisible(win);
  }

  function isHidden(doc) {
    try { return Boolean(doc.hidden) || doc.visibilityState === 'hidden'; } catch (e) { return false; }
  }

  function reloadWhenVisible(win) {
    var st = state(win);
    if (st.reloading || st.waiting) return;
    var doc = win.document;
    var go = function () {
      if (st.reloading || consentGiven(win)) return;
      st.reloading = true;
      win.location.reload();
    };
    if (!isHidden(doc)) { go(); return; }
    st.waiting = true;
    var onVisible = function () {
      if (isHidden(doc)) return;
      doc.removeEventListener('visibilitychange', onVisible);
      st.waiting = false;
      go();
    };
    doc.addEventListener('visibilitychange', onVisible);
  }

  // ── The banner ──

  var BANNER_TEXT = 'This site uses cookies for Google Analytics, which counts visits. ' +
    'Analytics stays off unless you accept. You can change your choice at any time with Cookie settings at the foot of the page.';

  function showBanner(win) {
    var st = state(win);
    var doc = win.document;
    if (st.banner || !doc.body || isRedirectPage(doc)) return;
    // role="region", not "dialog": the banner never takes or traps focus, and
    // the page behind it stays usable.
    var banner = doc.createElement('div');
    banner.className = 'cookie-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Cookie consent');
    var text = doc.createElement('p');
    text.className = 'cookie-banner-text';
    text.textContent = BANNER_TEXT;
    var actions = doc.createElement('div');
    actions.className = 'cookie-banner-actions';
    var decline = doc.createElement('button');
    decline.type = 'button';
    decline.className = 'cookie-btn cookie-btn-decline';
    decline.textContent = 'Decline';
    decline.addEventListener('click', function () { decide(win, DECLINED); });
    var accept = doc.createElement('button');
    accept.type = 'button';
    accept.className = 'cookie-btn cookie-btn-accept';
    accept.textContent = 'Accept';
    accept.addEventListener('click', function () { decide(win, ACCEPTED); });
    actions.appendChild(decline);
    actions.appendChild(accept);
    banner.appendChild(text);
    banner.appendChild(actions);
    // First in the page, so keyboard and screen reader users meet it before
    // the content rather than after the footer.
    doc.body.insertBefore(banner, doc.body.firstChild);
    st.banner = banner;
    // Room at the foot of the page, so the banner never covers its last lines
    // (the footer and its Cookie settings control included). Measured again
    // when the window changes size or the web fonts arrive, and the page's
    // own padding is put back when the banner goes.
    try { st.padding = doc.body.style.paddingBottom || ''; } catch (e) { st.padding = ''; }
    st.pad = function () {
      try {
        var h = st.banner && st.banner.offsetHeight;
        if (h) doc.body.style.paddingBottom = (h + 32) + 'px';
      } catch (e) { /* no layout */ }
    };
    st.pad();
    try { win.addEventListener('resize', st.pad); } catch (e) { /* no events */ }
    try { if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(st.pad); } catch (e) { /* no font API */ }
  }

  function hideBanner(win) {
    var st = state(win);
    if (!st.banner) return;
    var hadFocus = false;
    try { hadFocus = st.banner.contains(win.document.activeElement); } catch (e) { hadFocus = false; }
    st.banner.remove();
    st.banner = null;
    try { win.removeEventListener('resize', st.pad); } catch (e) { /* no events */ }
    try { win.document.body.style.paddingBottom = st.padding || ''; } catch (e) { /* no body */ }
    // Focus would otherwise fall to the top of the page.
    if (hadFocus) focusSettings(win);
  }

  function focusSettings(win) {
    try {
      var el = win.document.querySelector('[data-cookie-settings]');
      if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
    } catch (e) { /* nothing to focus */ }
  }

  // ── Choices ──

  function decide(win, value) {
    writeChoice(win, value);
    hideBanner(win);
    apply(win);
  }

  // "Cookie settings": forgets the choice so the banner asks again, and turns
  // GA4 off until the visitor accepts again.
  function openSettings(win) {
    writeChoice(win, null);
    var st = state(win);
    var reloads = st.loaded || gaPresent(win);
    disableGa(win);
    // A page that reloads shows the banner after the reload.
    if (!reloads) showBanner(win);
    if (st.banner) {
      try { st.banner.querySelector('button').focus(); } catch (e) { /* no focus */ }
    }
  }

  // Brings the page in line with the stored choice.
  function apply(win) {
    if (consentGiven(win)) {
      hideBanner(win);
      loadGa(win);
      return;
    }
    disableGa(win);
    if (choicePending(win)) showBanner(win);
    else hideBanner(win);
  }

  function boot(win) {
    var st = state(win);
    if (st.booted) return;
    st.booted = true;
    var doc = win.document;
    var start = function () {
      // One listener for every Cookie settings control on the page.
      doc.addEventListener('click', function (e) {
        var t = e && e.target;
        var el = t && typeof t.closest === 'function' ? t.closest('[data-cookie-settings]') : null;
        if (!el) return;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        openSettings(win);
      });
      win.addEventListener('storage', function (e) {
        if (!e || e.key === null || e.key === CONSENT_KEY) apply(win);
      });
      win.addEventListener('pageshow', function (e) {
        if (e && e.persisted) apply(win);
      });
      if (consentGiven(win)) loadGa(win);
      else apply(win);
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
    else start();
  }

  return {
    GA_ID: GA_ID,
    CONSENT_KEY: CONSENT_KEY,
    KEPT_PARAMS: KEPT_PARAMS,
    UTM_MAX: UTM_MAX,
    gaSrc: gaSrc,
    pageAddress: pageAddress,
    consentGiven: consentGiven,
    choicePending: choicePending,
    expireGaCookies: expireGaCookies,
    isRedirectPage: isRedirectPage,
    loadGa: loadGa,
    disableGa: disableGa,
    decide: decide,
    openSettings: openSettings,
    apply: apply,
    boot: boot,
    BANNER_TEXT: BANNER_TEXT
  };
});
