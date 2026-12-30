// Run with node --test test/sharing.browser.cjs (playwright + Chromium and ws).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');
const { WebSocketServer } = require('ws');

async function waitFor(check) {
  for (let n = 0; n < 100; n++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + check);
}

test('share exactly one document from the first frame', async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  await once(server, 'listening');
  const connections = [];
  server.on('connection', socket => {
    const frames = [];
    connections.push({ socket, frames });
    socket.on('message', bytes => frames.push(JSON.parse(bytes)));
  });
  const dir = resolve(__dirname, '../src/cdp_bridge/tmwd_cdp_bridge');
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir]
  });
  t.after(() => ctx.close());
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  await worker.evaluate(port => chrome.storage.local.set({ bridgePort: port }), server.address().port);
  await ctx.route('https://example.test/**', route => route.fulfill({
    contentType: 'text/html', body: '<title>' + route.request().url().split('/').pop() +
      '</title><button onclick="this.textContent=123">Play</button>'
  }));
  async function open(name) {
    const page = await ctx.newPage();
    await page.goto('https://example.test/' + name);
    return page;
  }
  const b = await open('privateB'), c = await open('privateC'), a = await open('A');
  const popup = await ctx.newPage();
  popup.setDefaultTimeout(5000);
  await popup.goto(new URL('popup.html', worker.url()).href);
  async function chooseA() {
    await a.bringToFront();
    await popup.reload();
    await popup.waitForFunction(() => !document.querySelector('#sharePage').disabled);
    await popup.evaluate(() => document.querySelector('#sharePage').click());
  }
  await popup.locator('#state').getByText('已暂停连接').waitFor();
  assert.equal(connections.length, 0);
  await chooseA();
  await waitFor(() => connections[0]?.frames.length);
  const { socket, frames } = connections[0];
  const hello = frames[0];
  assert.equal(hello.type, 'ext_ready');
  const tabId = hello.tabs[0].id;
  assert.deepEqual(hello.tabs, [{ id: tabId, url: a.url(), title: 'A' }]);
  await b.bringToFront();
  await open('privateD');
  await c.close();
  await b.bringToFront();
  await delay(250);
  assert.equal(frames.length, 1);
  async function request(code, target = tabId) {
    const id = String(frames.length);
    socket.send(JSON.stringify({ id, tabId: target, code }));
    await waitFor(() => frames.some(f => f.id === id));
    return frames.find(f => f.id === id);
  }
  const observe = { cmd: 'semantic', method: 'observe', tabId };
  const other = await worker.evaluate(async () => (await chrome.tabs.query({ active: true }))[0].id);
  assert.notEqual(other, tabId);
  assert.equal((await request(observe, other)).type, 'error');
  for (const code of [{ ...observe, tabId: other }, { cmd: 'cdp', method: 'Network.getAllCookies' },
    { cmd: 'cdp', method: 'Page.captureScreenshot' }, { cmd: 'batch' }, { cmd: 'tabs' }, { cmd: 'bridge_share', mode: 'all' }, 'document.cookie']) {
    assert.equal((await request(code)).type, 'error');
  }
  const { result } = await request(JSON.stringify(observe));
  assert.equal(result.controls[0].name, 'Play');
  const action = await request({ ...observe, method: 'act', action: 'click',
    page_revision: result.page_revision, ref: result.controls[0].ref });
  assert.equal(action.result.status, 'success');
  assert.equal(await a.locator('button').innerText(), '123');
  assert.doesNotMatch(JSON.stringify(frames), /private[B-D]/);
  socket.close();
  await once(socket, 'close');
  const reconnect = () => worker.evaluate(() => connectWS());
  await reconnect();
  await waitFor(() => connections[1]?.frames.length);
  assert.deepEqual(connections[1].frames[0], hello);
  await a.reload();
  await waitFor(() => connections[1].socket.readyState === 3);
  await reconnect();
  await delay(150);
  assert.equal(connections.length, 2);
  await chooseA();
  await waitFor(() => connections[2]?.frames.length);
  await popup.locator('#stopShare').click();
  await waitFor(() => connections[2].socket.readyState === 3);
  await reconnect();
  await delay(150);
  assert.equal(connections.length, 3);
  await chooseA();
  await waitFor(() => connections[3]?.frames.length);
  await a.close();
  await open('A');
  await reconnect();
  await waitFor(() => connections[3].socket.readyState === 3);
  assert.equal(connections.length, 4);
  popup.once('dialog', d => d.accept());
  await popup.locator('#shareAll').click();
  await waitFor(() => connections[4]?.frames.length);
  assert.equal(connections[4].frames[0].tabs.length, 3);
  const full = connections[4];
  const capture = { cmd: 'cdp', method: 'Page.captureScreenshot', params: { format: 'png' } };
  full.socket.send(JSON.stringify({ id: 'shot', tabId: full.frames[0].tabs[0].id, code: JSON.stringify(capture) }));
  await waitFor(() => full.frames.some(f => f.id === 'shot'));
  const shot = full.frames.find(f => f.id === 'shot');
  assert.equal(shot.type, 'result', shot.error);
  assert.match(shot.result.data, /^iVBORw0KGgo/);
});
