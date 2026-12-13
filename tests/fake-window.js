// A small fake browser window for tests/consent-analytics.test.js: enough
// DOM, storage, cookies and events to drive js/consent-analytics.js in plain
// Node without a DOM library.
'use strict';

class FakeElement {
  constructor(doc, tagName) {
    this.ownerDocument = doc;
    this.tagName = String(tagName).toUpperCase();
    this.attributes = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.textContent = '';
    this.className = '';
    this.style = {};
    this.offsetHeight = 0;
    const self = this;
    this.classList = {
      add(c) { const s = new Set(self.className.split(' ').filter(Boolean)); s.add(c); self.className = [...s].join(' '); },
      remove(c) { self.className = self.className.split(' ').filter((x) => x && x !== c).join(' '); },
      contains(c) { return self.className.split(' ').includes(c); },
    };
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  get src() { return this.attributes.src || ''; }
  set src(v) { this.attributes.src = String(v); }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
  get firstChild() { return this.children[0] || null; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; } }
  contains(el) { if (el === this) return true; return this.children.some((c) => c.contains(el)); }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); }
  click() {
    for (const fn of this.listeners.click || []) fn({ target: this });
    // Bubble to the document, as the delegated Cookie settings listener expects.
    this.ownerDocument._dispatch('click', { target: this, preventDefault() {} });
  }
  focus() { this.ownerDocument.activeElement = this; }
  closest(sel) {
    let el = this;
    while (el && el !== this.ownerDocument) {
      if (el.matches && el.matches(sel)) return el;
      el = el.parentNode;
    }
    return null;
  }
  matches(sel) {
    if (sel === '[data-cookie-settings]') return 'data-cookie-settings' in this.attributes;
    if (sel === 'button') return this.tagName === 'BUTTON';
    return false;
  }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
  querySelector(sel) { return this.all().slice(1).find((e) => e.matches(sel)) || null; }
  get textAll() { return this.textContent + this.children.map((c) => c.textAll).join(''); }
}

function makeWindow(opts = {}) {
  const href = opts.href || 'https://nobleworld.biz/index.html';
  const store = new Map(Object.entries(opts.storage || {}));
  const cookies = new Map(Object.entries(opts.cookies || {}));
  const cookieWrites = [];
  const winListeners = {};
  const docListeners = {};
  const doc = {
    readyState: 'complete',
    referrer: opts.referrer || '',
    hidden: Boolean(opts.hidden),
    get visibilityState() { return this.hidden ? 'hidden' : 'visible'; },
    activeElement: null,
    meta: Boolean(opts.redirect),
    get cookie() { return [...cookies].map(([k, v]) => `${k}=${v}`).join('; '); },
    set cookie(v) {
      cookieWrites.push(v);
      const [pair] = v.split(';');
      const name = pair.split('=')[0].trim();
      if (/expires=Thu, 01 Jan 1970/.test(v)) cookies.delete(name);
      else cookies.set(name, pair.slice(pair.indexOf('=') + 1));
    },
    createElement(t) { return new FakeElement(doc, t); },
    addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
    removeEventListener(t, fn) { docListeners[t] = (docListeners[t] || []).filter((f) => f !== fn); },
    _dispatch(t, e) { for (const fn of [...(docListeners[t] || [])]) fn(e); },
    querySelector(sel) {
      // Exact match: a selector the real page would not accept fails here too.
      if (sel === 'meta[http-equiv="refresh"]') return doc.meta ? {} : null;
      if (sel.startsWith('meta')) throw new Error(`unsupported selector ${sel}`);
      const m = /^script\[src="(.*)"\]$/.exec(sel);
      if (m) return doc.head.children.find((c) => c.tagName === 'SCRIPT' && c.src === m[1]) || null;
      return doc.body.querySelector(sel);
    },
  };
  doc.head = new FakeElement(doc, 'head');
  doc.body = new FakeElement(doc, 'body');
  if (opts.settingsLink !== false) {
    const link = doc.createElement('button');
    link.setAttribute('data-cookie-settings', '');
    link.textContent = 'Cookie settings';
    doc.body.appendChild(link);
  }
  let reloads = 0;
  const url = new URL(href);
  const win = {
    document: doc,
    location: { href, hostname: url.hostname, reload() { reloads += 1; } },
    localStorage: opts.storageBroken ? {
      getItem() { throw new Error('blocked'); },
      setItem() { throw new Error('blocked'); },
      removeItem() { throw new Error('blocked'); },
    } : {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
    },
    addEventListener(t, fn) { (winListeners[t] = winListeners[t] || []).push(fn); },
    removeEventListener(t, fn) { winListeners[t] = (winListeners[t] || []).filter((f) => f !== fn); },
  };
  return {
    win,
    doc,
    store,
    cookies,
    cookieWrites,
    get reloads() { return reloads; },
    fireWindow(t, e) { for (const fn of [...(winListeners[t] || [])]) fn(e); },
    show() { doc.hidden = false; doc._dispatch('visibilitychange', {}); },
    gaScripts() { return doc.head.children.filter((c) => c.tagName === 'SCRIPT'); },
    banner() { return doc.body.children.find((c) => c.className === 'cookie-banner') || null; },
    button(label) { const b = this.banner(); return b && b.all().find((e) => e.tagName === 'BUTTON' && e.textContent === label); },
    settingsLink() { return doc.body.querySelector('[data-cookie-settings]'); },
  };
}

module.exports = { makeWindow };
