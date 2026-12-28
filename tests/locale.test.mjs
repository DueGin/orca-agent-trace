// The view must follow Orca's language, which arrives with `hello` after the frame is ready.
// Until then window.orca.locale returns navigator.language; Orca emits `theme` right after
// setting it. These tests run the real view/app.js against a stand-in for that frame.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildFleetSnapshot } from '../src/core/snapshot.mjs';

const NOW = Date.UTC(2026, 10, 13, 12, 0, 0);
const GLOBALS = ['window', 'document', 'navigator', 'setInterval'];
let run = 0;

class El {
  constructor(text = '') {
    Object.assign(this, { innerHTML: '', title: '', value: '', hidden: false, checked: false, dataset: {}, attrs: {}, listeners: {}, style: { setProperty() {} }, classList: { toggle() {} } });
    Object.assign(this, { scrollLeft: 0, scrollTop: 0, scrollHeight: 0, clientHeight: 0 });
    this.childNodes = [{ nodeType: 3, textContent: text }];
  }

  get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
  set textContent(text) { this.childNodes = [{ nodeType: 3, textContent: text }]; }
  setAttribute(name, value) { this.attrs[name] = value; }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  click() { this.listeners.click({ target: this }); }
  matches() { return false; }
}

// Opens view/<file> on a computer set to `system`. Nothing has arrived from Orca yet: call
// hello(locale) for that, and answer() for the worker's reply to the pending requests.
async function open(t, file, system) {
  const html = await readFile(new URL(`../view/${file}`, import.meta.url), 'utf8');
  const els = Object.fromEntries([...html.matchAll(/id="([^"]+)"[^>]*>([^<]*)/g)].map(([, id, text]) => [id, new El(text)]));
  els['seq-tools-wrap'].childNodes = [new El(), { nodeType: 3, textContent: ' Tool calls' }];
  els['tab-events'].childNodes = [{ nodeType: 3, textContent: 'Events' }, els.attn];
  const seg = new El();
  let locale = null;
  let deliverDocument;
  const themeListeners = [];
  const requests = [];
  const orca = {
    get locale() { return locale || system; },
    on(event, handler) {
      if (event === 'theme') themeListeners.push(handler);
      return { dispose() {} };
    },
    plugin: {
      on: () => ({ dispose() {} }),
      request: (name) => (name === 'trace.stats'
        ? Promise.reject(Object.assign(new Error('no answer'), { code: 'timeout' }))
        : new Promise((resolve) => requests.push(resolve))),
    },
  };
  if (file === 'editor.html') {
    const doc = new Promise((resolve) => { deliverDocument = () => resolve({ content: { kind: 'text', text: '{}' } }); });
    orca.document = { get: () => doc };
  }
  const saved = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const stubs = {
    window: { orca, addEventListener() {} },
    navigator: { language: system },
    setInterval: () => 0,
    document: {
      documentElement: { clientWidth: 1000, lang: 'en' }, body: new El(), hidden: false,
      getElementById: (id) => els[id] ?? null, querySelector: () => seg, querySelectorAll: () => [], addEventListener() {},
    },
  };
  for (const [name, value] of Object.entries(stubs)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  await import(`../view/app.js?run=${++run}`); // a fresh copy of the module for each frame
  await settle();
  return {
    els, seg, requests,
    lang: () => stubs.document.documentElement.lang,
    // What Orca's frame does: set the locale, emit `theme`, and only then the editor's document.
    async hello(next) {
      locale = next;
      for (const handler of themeListeners) handler({ colorScheme: 'dark' });
      deliverDocument?.();
      await settle();
    },
    theme() { for (const handler of themeListeners) handler({ colorScheme: 'light' }); },
    async answer() {
      const snapshot = buildFleetSnapshot({ groups: [], now: NOW, since: NOW - 3_600_000 });
      for (const resolve of requests.splice(0)) resolve({ snapshot, workspaces: [], projects: [], project: '', rangeHours: 1, ranges: [1, 6, 24, 168] });
      await settle();
    },
  };
}

const EXPECT = {
  zh: { lang: 'zh-CN', tree: '树形', treeTitle: '以树形显示 Agent', trace: '轨迹', events: '事件', tools: ' 工具调用', view: '视图', range: '时间范围', zoom: '放大', all: '所有活动工作区', empty: '没有活动工作区' },
  en: { lang: 'en', tree: 'Tree', treeTitle: 'Agents as a tree', trace: 'Trace', events: 'Events', tools: ' Tool calls', view: 'View', range: 'Time range', zoom: 'Zoom in', all: 'All active workspaces', empty: 'No active workspaces' },
};

function assertChrome(view, language) {
  const want = EXPECT[language];
  const { els } = view;
  assert.deepEqual({
    lang: view.lang(), tree: els['view-tree'].textContent, treeTitle: els['view-tree'].title, trace: els['tab-trace'].textContent,
    events: els['tab-events'].childNodes[0].textContent, tools: els['seq-tools-wrap'].childNodes[1].textContent,
    view: view.seg.attrs['aria-label'], range: els.range.attrs['aria-label'], zoom: els['zoom-in'].attrs['aria-label'],
  }, { lang: want.lang, tree: want.tree, treeTitle: want.treeTitle, trace: want.trace, events: want.events, tools: want.tools, view: want.view, range: want.range, zoom: want.zoom });
  assert.equal(els['tab-events'].childNodes[1], els.attn, 'the attention count stays inside its tab');
}

function assertContent(view, language) {
  assert.ok(view.els.ws.innerHTML.includes(EXPECT[language].all));
  assert.ok(view.els.graph.innerHTML.includes(EXPECT[language].empty));
}

for (const file of ['index.html', 'editor.html']) {
  for (const [orca, system, language] of [['zh-CN', 'en-US', 'zh'], ['en-US', 'zh-CN', 'en']]) {
    test(`locale: ${file} follows Orca in ${orca} on a ${system} system`, async (t) => {
      const view = await open(t, file, system);
      await view.hello(orca);
      assertChrome(view, language);
      await view.answer();
      assertChrome(view, language);
      assertContent(view, language);
    });
  }
}

test('locale: a language that changes after the first draw redraws the content, a plain theme change does not', async (t) => {
  const view = await open(t, 'index.html', 'en-US');
  await view.answer();
  assertContent(view, 'en');
  await view.hello('zh-CN');
  assertChrome(view, 'zh');
  assertContent(view, 'zh');
  assert.equal(view.requests.length, 0, 'the worker sends no localized text, so nothing is fetched again');
  view.els['tab-trace'].textContent = 'untouched';
  view.theme();
  assert.equal(view.els['tab-trace'].textContent, 'untouched');
});

test('locale: a delivery error shown before the language arrives is translated too', async (t) => {
  const view = await open(t, 'index.html', 'en-US');
  await view.answer();
  view.els['tab-delivery'].click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(view.els['panel-delivery'].innerHTML.includes('Could not load delivery statistics (timeout: no answer).'));
  await view.hello('zh-CN');
  assert.ok(view.els['panel-delivery'].innerHTML.includes('无法加载交付统计（timeout: no answer）。'));
});
