// node --test test/sharing.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');

function event() {
  const handlers = [];
  return {
    addListener: f => handlers.push(f),
    fire: (...args) => Promise.all(handlers.map(f => f(...args)))
  };
}

async function setup(session = {}) {
  const sockets = [], targets = [];
  const a = { id: 7, documentId: 'original', url: 'https://example.test/', title: 'A' };
  const b = { id: 8, documentId: 'private', url: 'https://other.test/', title: 'B' };
  const state = { active: a, a, b, sockets, session, targets, enumerations: 0 };
  class Socket {
    static OPEN = 1;
    readyState = 0;
    frames = [];
    constructor() { sockets.push(this); }
    send(frame) { this.frames.push(JSON.parse(frame)); }
    close() { this.readyState = 3; this.onclose({ code: 1000 }); }
    open() { this.readyState = 1; return this.onopen(); }
    request(code, tabId = 7) {
      return this.onmessage({ data: JSON.stringify({ id: 'job', code, tabId }) });
    }
  }
  const chrome = {
    storage: {
      local: { get: async defaults => ({ ...defaults }), set: async () => {} },
      session: { get: async () => structuredClone(session),
        set: async values => Object.assign(session, structuredClone(values)) }
    },
    runtime: { onStartup: event(), onInstalled: event(), onMessage: event(), getURL: name => 'ext://' + name },
    alarms: { onAlarm: event(), create() {} },
    declarativeNetRequest: { updateSessionRules() {}, updateDynamicRules() {} },
    tabs: {
      onUpdated: event(), onCreated: event(), onRemoved: event(), onReplaced: event(),
      query: async opts => {
        if (opts.active) return [state.active];
        state.enumerations++;
        return [a, b];
      }
    },
    scripting: { executeScript: async ({ target, args }) => {
      const page = target.tabId === a.id ? a : b;
      if (!args) return [{ documentId: page.documentId, result: { title: page.title, url: page.url } }];
      targets.push(structuredClone(target));
      if (state.wait) await state.wait;
      return [{ result: { status: 'success', title: page.title } }];
    } }
  };
  const context = vm.createContext({ chrome, WebSocket: Socket, crypto, setTimeout,
    console: { log() {}, error: console.error }, importScripts(name) {
      const path = resolve(__dirname, '../src/cdp_bridge/tmwd_cdp_bridge', name);
      vm.runInContext(readFileSync(path, 'utf8'), context, { filename: name });
    } });
  context.importScripts('background.js');
  await tick();
  state.tabs = chrome.tabs;
  state.message = (msg, sender = { url: 'ext://popup.html' }) =>
    new Promise(done => chrome.runtime.onMessage.fire(msg, sender, done));
  state.share = (mode = 'single') => state.message({ cmd: 'bridge_share', mode, page: { ...a } });
  state.reconnect = () => chrome.runtime.onStartup.fire();
  return state;
}

test('no socket before consent, no enumeration, no notifications about unrelated tabs', async () => {
  const s = await setup();
  await s.reconnect();
  assert.equal(s.sockets.length, 0);
  assert.equal((await s.message({ cmd: 'bridge_share', mode: 'all' }, { tab: s.b })).ok, false);
  await s.share();
  const [ws] = s.sockets;
  await ws.open();
  assert.deepEqual(ws.frames, [{ type: 'ext_ready', token: '__default__',
    tabs: [{ id: 7, title: 'A', url: s.a.url }] }]);
  s.active = s.b;
  await s.tabs.onCreated.fire(s.b);
  await s.tabs.onUpdated.fire(8, { status: 'complete' });
  await s.tabs.onRemoved.fire(9);
  await tick();
  assert.equal(ws.frames.length, 1);
  ws.close();
  await s.reconnect();
  await s.sockets[1].open();
  assert.deepEqual(s.sockets[1].frames, ws.frames);
  assert.equal(s.enumerations, 0);
  const resumed = await setup(s.session);
  await resumed.sockets[0].open();
  assert.deepEqual(resumed.sockets[0].frames, ws.frames);
});

test('only document-bound semantic commands, including JSON-string transport', async () => {
  const s = await setup();
  await s.share();
  const [ws] = s.sockets;
  await ws.open();
  const observe = { cmd: 'semantic', method: 'observe', tabId: 7 };
  await ws.request(observe, 8);
  for (const code of [{ ...observe, tabId: 8 }, { cmd: 'tabs' }, { cmd: 'batch' },
    { cmd: 'cdp', method: 'Network.getAllCookies' }, 'document.cookie',
    { cmd: 'bridge_share', mode: 'all' }]) await ws.request(code);
  assert.equal(ws.frames.length, 8);
  assert.ok(ws.frames.slice(1).every(f => f.type === 'error'));
  assert.equal((await s.message({ cmd: 'tabs' }, { tab: s.a })).ok, false);
  await ws.request(JSON.stringify(observe));
  assert.equal(ws.frames.at(-1).type, 'result');
  assert.deepEqual(s.targets, [{ tabId: 7, documentIds: ['original'] }]);
  let release;
  s.wait = new Promise(done => { release = done; });
  const pending = ws.request(observe);
  await tick();
  await s.share('stop');
  release();
  await pending;
  await ws.request(observe);
  assert.equal(ws.frames.length, 9);
  assert.equal(s.targets.length, 2);
  assert.equal(ws.readyState, 3);
});

test('same URL replacement during handshake or offline never inherits consent', async () => {
  for (const offline of [false, true]) {
    const s = await setup();
    await s.share();
    const [ws] = s.sockets;
    if (offline) ws.close();
    s.a.documentId = 'replacement';
    if (offline) await s.reconnect();
    else await ws.open();
    assert.equal(s.session.grant, null);
    assert.equal(ws.frames.length, 0);
    assert.equal(s.sockets.length, 1);
  }
});

test('close, replace, reload, URL change and stop revoke before reconnect', async () => {
  for (const revoke of [s => s.tabs.onRemoved.fire(7), s => s.tabs.onReplaced.fire(10, 7),
    s => s.tabs.onUpdated.fire(7, { status: 'loading' }),
    s => s.tabs.onUpdated.fire(7, { url: 'https://example.test/next' }), s => s.share('stop')]) {
    const s = await setup();
    await s.share();
    await s.sockets[0].open();
    await revoke(s);
    await tick();
    await s.reconnect();
    assert.equal(s.sockets[0].readyState, 3);
    assert.equal(s.sockets.length, 1);
    assert.equal(s.session.grant, null);
  }
});

test('explicit full sharing retains tab updates and switching scope closes the old socket', async () => {
  const s = await setup();
  await s.share('all');
  const [ws] = s.sockets;
  await ws.open();
  assert.equal(ws.frames[0].tabs.length, 2);
  await s.tabs.onCreated.fire(s.b);
  assert.equal(ws.frames[1].type, 'tabs_update');
  await s.share();
  assert.equal(ws.readyState, 3);
  await s.sockets[1].open();
  assert.equal(s.sockets[1].frames[0].tabs.length, 1);
});
