// background.js - CDP Bridge
try { importScripts('config.js'); } catch (_) {}
importScripts('semantic.js');

const DEFAULT_BRIDGE_CONFIG = {
  bridgeHost: typeof DEFAULT_BRIDGE_HOST !== 'undefined' ? DEFAULT_BRIDGE_HOST : '127.0.0.1',
  bridgePort: typeof DEFAULT_BRIDGE_PORT !== 'undefined' ? DEFAULT_BRIDGE_PORT : 18765,
  bridgeToken: '__default__',
};
let bridgeConfig = { ...DEFAULT_BRIDGE_CONFIG };
let bridgeWsUrl = buildWsUrl(bridgeConfig);
let connecting = false;
let bridgeStatus = 'connecting';
let connectionVersion = 0;
importScripts('sharing.js');

async function loadBridgeConfig() {
  bridgeConfig = await chrome.storage.local.get(DEFAULT_BRIDGE_CONFIG);
  bridgeConfig.bridgeHost = normalizeBridgeHost(bridgeConfig.bridgeHost || DEFAULT_BRIDGE_CONFIG.bridgeHost);
  bridgeConfig.bridgePort = normalizeBridgePort(bridgeConfig.bridgeHost, bridgeConfig.bridgePort);
  if (!bridgeConfig.bridgeToken) {
    bridgeConfig.bridgeToken = DEFAULT_BRIDGE_CONFIG.bridgeToken;
    await chrome.storage.local.set({ bridgeToken: bridgeConfig.bridgeToken });
  }
  bridgeWsUrl = buildWsUrl(bridgeConfig);
  return bridgeConfig;
}

function normalizeBridgeHost(host) {
  return String(host || DEFAULT_BRIDGE_CONFIG.bridgeHost).replace(/^wss?:\/\//, '').replace(/\/+$/, '');
}

function normalizeBridgePort(host, port) {
  const parsedPort = Number(port);
  if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) return parsedPort;
  return isLocalBridge(host) ? DEFAULT_BRIDGE_CONFIG.bridgePort : '';
}

function buildWsUrl(config) {
  const host = normalizeBridgeHost(config.bridgeHost);
  const port = normalizeBridgePort(host, config.bridgePort);
  return port ? `ws://${host}:${port}` : `ws://${host}`;
}

function isLocalBridge(host) {
  return /^(127\.0\.0\.1|localhost)$/.test(host);
}

chrome.runtime.onInstalled.addListener(() => {
  // Remove the persistent rule installed by older versions.
  chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [9999] });
});

function configureFullAccess(enabled) {
  return chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [9999],
    addRules: enabled ? [{
      id: 9999, priority: 1,
      action: { type: 'modifyHeaders', responseHeaders: [
        { header: 'content-security-policy', operation: 'remove' },
        { header: 'content-security-policy-report-only', operation: 'remove' }
      ]},
      condition: { urlFilter: '*', resourceTypes: ['main_frame', 'sub_frame'] }
    }] : []
  });
}

async function handleExtMessage(msg, sender) {
  await sharingReady;
  if (msg.cmd === 'badge_status') {
    return { full: grant?.mode === 'all', visible: grant?.mode === 'all' || (grant?.mode === 'single' &&
      sender.tab?.id === grant.id && sender.documentId === grant.documentId) };
  }
  // Connection settings and credentials belong exclusively to the popup.
  if (['bridge_candidate', 'bridge_share', 'bridge_config_get', 'bridge_config_set', 'bridge_status'].includes(msg.cmd)
      && sender.url !== chrome.runtime.getURL('popup.html')) return { ok: false };
  if (msg.cmd === 'bridge_candidate') {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return { page: tab && await readPage(tab.id) };
  }
  if (msg.cmd === 'bridge_share') return chooseSharing(msg);
  if (msg.cmd === 'bridge_status') return { status: bridgeStatus, grant };
  if (msg.cmd === 'bridge_config_get') return { ok: true, data: await loadBridgeConfig() };
  if (msg.cmd === 'bridge_config_set') {
    const nextConfig = { ...(msg.config || {}) };
    if (!nextConfig.bridgeToken) nextConfig.bridgeToken = DEFAULT_BRIDGE_CONFIG.bridgeToken;
    if (grant?.mode === 'single') await setGrant(null);
    await chrome.storage.local.set(nextConfig);
    await loadBridgeConfig();
    disconnect();
    connectWS();
    return { ok: true, data: bridgeConfig };
  }

  if (grant?.mode !== 'all') return { ok: false, error: 'Full sharing required' };
  // 业务事件

  if (msg.cmd === 'semantic') return await handleSemantic(msg, sender);
  if (msg.cmd === 'cdp') return await handleCDP(msg, sender);
  if (msg.cmd === 'batch') return await handleBatch(msg, sender);
  if (msg.cmd === 'tabs') {
    try {
      if (msg.method === 'switch') {
        const tab = await chrome.tabs.update(msg.tabId, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return { ok: true };
      } else {
        const tabs = (await chrome.tabs.query({})).filter(t => isScriptable(t.url));
        const data = tabs.map(t => ({ id: t.id, url: t.url, title: t.title, active: t.active, windowId: t.windowId }));
        return { ok: true, data };
      }
    } catch (e) { return { ok: false, error: e.message }; }
  }
  if (msg.cmd === 'management') {
    try {
      if (msg.method === 'list') {
        const all = await chrome.management.getAll();
        return { ok: true, data: all.map(e => ({ id: e.id, name: e.name, enabled: e.enabled, type: e.type, version: e.version })) };
      }
      if (msg.method === 'reload') {
        chrome.alarms.create('tmwd-self-reload', { when: Date.now() + 200 });
        return { ok: true };
      }
      if (msg.method === 'disable') {
        await chrome.management.setEnabled(msg.extId, false);
        return { ok: true };
      }
      if (msg.method === 'enable') {
        await chrome.management.setEnabled(msg.extId, true);
        return { ok: true };
      }
      return { ok: false, error: 'Unknown method: ' + msg.method };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  if (msg.cmd === 'contentSettings') {
    try {
      const type = msg.type || 'automaticDownloads';
      const setting = msg.setting || 'allow';
      const pattern = msg.pattern || '<all_urls>';
      await chrome.contentSettings[type].set({
        primaryPattern: pattern,
        setting: setting
      });
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  return { ok: false, error: 'Unknown cmd: ' + msg.cmd };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleExtMessage(msg, sender).then(sendResponse, () =>
    sendResponse({ ok: false, error: '操作失败，请检查扩展权限。' }));
  return true;
});

async function handleSemantic(msg, sender, selected = null) {
  const tabId = Number(msg.tabId || sender.tab?.id);
  if (!Number.isInteger(tabId) || tabId <= 0) return { ok: false, error: 'No valid tabId provided' };
  try {
    const target = selected ? { tabId, documentIds: [selected.documentId] } : { tabId };
    const result = await chrome.scripting.executeScript({
      target,
      world: 'ISOLATED',
      func: semanticPageOperation,
      args: [{
        expectedUrl: selected?.url ?? null,
        method: msg.method,
        limit: msg.limit,
        ref: msg.ref,
        page_revision: msg.page_revision,
        action: msg.action,
        value: msg.value
      }]
    });
    const data = result[0]?.result;
    if (!data) return { ok: false, error: 'No response from page' };
    if (msg.method === 'act' && data.status === 'success' && data._before_summary) {
      const before = data._before_summary;
      await new Promise(resolve => setTimeout(resolve, 120));
      if (selected && grant !== selected) return { ok: false };
      const afterResult = await Promise.race([
        chrome.scripting.executeScript({
          target, world: 'ISOLATED', func: semanticPageOperation,
          args: [{ method: 'summary', expectedUrl: selected?.url ?? null }]
        }).catch(() => null),
        new Promise(resolve => setTimeout(() => resolve(null), 2000))
      ]);
      const after = afterResult?.[0]?.result;
      if (after?.status === 'success') {
        const beforeLines = new Set(before.lines);
        const afterLines = new Set(after.lines);
        data.diff = {
          url_changed: before.url !== after.url,
          title_changed: before.title !== after.title,
          added_text: after.lines.filter(line => !beforeLines.has(line)).slice(0, 10),
          removed_text: before.lines.filter(line => !afterLines.has(line)).slice(0, 10)
        };
        data.url_after = after.url;
      } else if (!selected) {
        try {
          const tab = await chrome.tabs.get(tabId);
          data.diff.url_changed = before.url !== tab.url;
          data.url_after = tab.url;
        } catch (_) {}
      }
      delete data._before_summary;
    }
    data.tab_id = String(tabId);
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

async function handleBatch(msg, sender) {
  const R = [];
  let attached = null;
  const resolve$N = (params) => JSON.parse(JSON.stringify(params || {}).replace(/"\$(\d+)\.([^"]+)"/g,
    (_, i, path) => { let v = R[+i]; for (const k of path.split('.')) v = v[k]; return JSON.stringify(v); }));
  try {
    for (const c of msg.commands) {
      if (c.tabId === undefined && msg.tabId !== undefined) c.tabId = msg.tabId;
      if (c.cmd === 'tabs') {
        const tabs = (await chrome.tabs.query({})).filter(t => isScriptable(t.url));
        R.push({ ok: true, data: tabs.map(t => ({ id: t.id, url: t.url, title: t.title, active: t.active, windowId: t.windowId })) });
      } else if (c.cmd === 'cdp') {
        const tabId = c.tabId || msg.tabId || sender.tab?.id;
        if (attached !== tabId) {
          if (attached) { await chrome.debugger.detach({ tabId: attached }); attached = null; }
          await chrome.debugger.attach({ tabId }, '1.3');
          attached = tabId;
        }
        R.push(await chrome.debugger.sendCommand({ tabId }, c.method, resolve$N(c.params)));
      } else {
        R.push({ ok: false, error: 'unknown cmd: ' + c.cmd });
      }
    }
    if (attached) await chrome.debugger.detach({ tabId: attached });
    return { ok: true, results: R };
  } catch (e) {
    if (attached) try { await chrome.debugger.detach({ tabId: attached }); } catch (_) {}
    return { ok: false, error: e.message, results: R };
  }
}

async function handleCDP(msg, sender) {
  const tabId = msg.tabId || sender.tab?.id;
  if (!tabId) return { ok: false, error: 'no tabId' };
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    const result = await chrome.debugger.sendCommand({ tabId }, msg.method, msg.params || {});
    await chrome.debugger.detach({ tabId });
    return { ok: true, data: result };
  } catch (e) {
    try { await chrome.debugger.detach({ tabId }); } catch (_) {}
    return { ok: false, error: e.message };
  }
}
// Filter out chrome:// and other internal tabs that can't be scripted
const isScriptable = url => url && /^https?:/.test(url);

// --- Shared page/CDP script builder core ---
function buildExecScript(code, errorHandler) {
  return `(async () => {
    function smartProcessResult(result) {
      if (result === null || result === undefined || typeof result !== 'object') return result;
      try { if (result.window === result && result.document) return '[Window: ' + (result.location?.href || 'about:blank') + ']'; } catch(_){}
      if (typeof jQuery !== 'undefined' && result instanceof jQuery) {
        const elements = []; for (let i = 0; i < result.length; i++) { if (result[i] && result[i].nodeType === 1) elements.push(result[i].outerHTML); } return elements;
      }
      if (result instanceof NodeList || result instanceof HTMLCollection) {
        const elements = []; for (let i = 0; i < result.length; i++) { if (result[i] && result[i].nodeType === 1) elements.push(result[i].outerHTML); } return elements;
      }
      if (result.nodeType === 1) return result.outerHTML;
      if (!Array.isArray(result) && typeof result === 'object' && 'length' in result && typeof result.length === 'number') {
        const firstElement = result[0];
        if (firstElement && firstElement.nodeType === 1) {
          const elements = []; const length = Math.min(result.length, 100);
          for (let i = 0; i < length; i++) { const elem = result[i]; if (elem && elem.nodeType === 1) elements.push(elem.outerHTML); } return elements;
        }
      }
      try { return JSON.parse(JSON.stringify(result, function(key, value) { if (typeof value === 'object' && value !== null) { if (value.nodeType === 1) return value.outerHTML; if (value === window || value === document) return '[Object]'; try { if (value.window === value && value.document) return '[Window]'; } catch(_){} } return value; })); } catch (e) { return '[无法序列化: ' + e.message + ']'; }
    }
    try {
      const jsCode = ${JSON.stringify(code)}.trim();
      const lines = jsCode.split(/\\r?\\n/).filter(l => l.trim());
      const lastLine = lines.length > 0 ? lines[lines.length - 1].trim() : '';
      const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
      let r;
      function _air(c) { const ls = c.split(/\\r?\\n/); let i = ls.length - 1; while (i >= 0 && !ls[i].trim()) i--; if (i < 0) return c; const t = ls[i].trim(); if (/^(return |return;|return$|let |const |var |if |if\\(|for |for\\(|while |while\\(|switch|try |throw |class |function |async |import |export |\\/\\/|})/.test(t)) return c; ls[i] = ls[i].match(/^(\\s*)/)[1] + 'return ' + t; return ls.join('\\n'); }
      if (lastLine.startsWith('return')) {
        r = await (new AsyncFunction(jsCode))();
      } else {
        try { r = eval(jsCode); if (r instanceof Promise) r = await r; } catch (e) {
          if (e instanceof SyntaxError && (/return/i.test(e.message) || /await/i.test(e.message))) { r = await (new AsyncFunction(_air(jsCode)))(); } else throw e;
        }
      }
      return { ok: true, data: smartProcessResult(r) };
    } catch (e) {
      ${errorHandler}
    }
  })()`;
}

function buildPageScript(code) {
  return buildExecScript(code, `
      const errMsg = e.message || String(e);
      return { ok: false, error: { name: e.name || 'Error', message: errMsg, stack: e.stack || '' },
        csp: errMsg.includes('Refused to evaluate') || errMsg.includes('unsafe-eval') || errMsg.includes('Content Security Policy') };
  `);
}

function buildCdpScript(code) {
  return buildExecScript(code, `
      return { ok: false, error: { name: e.name || 'Error', message: e.message || String(e), stack: e.stack || '' } };
  `);
}

// --- WebSocket Client for TMWebDriver ---
let ws = null;

function scheduleProbe() {
  // Use chrome.alarms to survive MV3 service worker suspension
  chrome.alarms.create('tmwd-ws-probe', { delayInMinutes: 0.083 }); // ~5s
}

function scheduleKeepalive() {
  // Keep SW alive while WS is connected (~25s, under 30s SW timeout)
  chrome.alarms.create('tmwd-ws-keepalive', { delayInMinutes: 0.4 }); // ~24s
}

async function isServerAlive() {
  try {
    const config = await loadBridgeConfig();
    if (!isLocalBridge(config.bridgeHost)) return true;
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 2000);
    await fetch(`http://${config.bridgeHost}:${config.bridgePort}`, { signal: ctrl.signal });
    return true; // Got HTTP response → port is listening
  } catch (e) {
    return false; // Network error (connection refused) or timeout → server not alive
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'tmwd-self-reload') {
    chrome.runtime.reload();
    return;
  }
  await sharingReady;
  if (!grant) return;
  if (alarm.name === 'tmwd-ws-keepalive') {
    // Keepalive: ping to keep SW alive + detect dead connections
    if (!connecting && ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: 'ping' })); } catch (_) {}
      scheduleKeepalive();
    } else if (!connecting) {
      // Connection lost, switch to probe mode
      ws = null;
      scheduleProbe();
    }
  }
  if (alarm.name === 'tmwd-ws-probe') {
    if (ws && ws.readyState <= 1) return; // Already connected/connecting
    if (await isServerAlive()) {
      console.log('[TMWD-WS] Server detected, connecting...');
      connectWS();
    } else {
      scheduleProbe(); // Server not up, keep probing
    }
  }
});

async function handleWsExec(data, socket) {
  const tabId = data.tabId;
  console.log('[TMWD-WS] Exec request', data.id, 'on tab', tabId);
  socket.send(JSON.stringify({ type: 'ack', id: data.id }));
  if (!tabId) {
    socket.send(JSON.stringify({ type: 'error', id: data.id, error: 'No tabId provided' }));
    return;
  }
  // Use onCreated listener to reliably capture new tabs (avoids race condition with query-diff)
  const newTabIds = new Set();
  const onCreated = (tab) => { newTabIds.add(tab.id); };
  chrome.tabs.onCreated.addListener(onCreated);
  try {
    let res;
    try {
      const result = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (s) => await eval(s),
        args: [buildPageScript(data.code)]
      });
      res = result[0]?.result;
      if (res === null || res === undefined) {
        console.log('[TMWD-WS] executeScript returned null/undefined, treating as CSP issue');
        res = { ok: false, error: { name: 'Error', message: 'executeScript returned null (possible CSP or context issue)', stack: '' }, csp: true };
      }
    } catch (e) {
      console.log('[TMWD-WS] scripting.executeScript failed:', e.message);
      res = { ok: false, error: { name: e.name || 'Error', message: e.message || String(e), stack: e.stack || '' }, csp: true };
    }
    // CDP fallback for CSP-restricted pages
    if (res && !res.ok && res.csp) {
      console.log('[TMWD-WS] CDP fallback for tab', tabId);
      const wrappedCode = buildCdpScript(data.code);
      try {
        await chrome.debugger.attach({ tabId }, '1.3');
        const cdpRes = await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
          expression: wrappedCode, awaitPromise: true, returnByValue: true
        });
        await chrome.debugger.detach({ tabId });
        if (cdpRes.exceptionDetails) {
          const desc = cdpRes.exceptionDetails.exception?.description || 'CDP Error';
          res = { ok: false, error: { name: 'Error', message: desc, stack: desc } };
        } else {
          res = cdpRes.result.value;
        }
      } catch (cdpErr) {
        try { await chrome.debugger.detach({ tabId }); } catch (_) {}
        res = { ok: false, error: { name: 'Error', message: 'CDP fallback failed: ' + cdpErr.message, stack: '' } };
      }
    }
    // Grace period for async tab creation (e.g. link click with target=_blank)
    if (newTabIds.size === 0) await new Promise(r => setTimeout(r, 200));
    chrome.tabs.onCreated.removeListener(onCreated);
    // Get full info for captured new tabs
    const newTabs = [];
    for (const id of newTabIds) {
      try { const t = await chrome.tabs.get(id); newTabs.push({id: t.id, url: t.url, title: t.title}); } catch (_) {}
    }
    if (res?.ok) {
      socket.send(JSON.stringify({ type: 'result', id: data.id, result: res.data, newTabs }));
    } else {
      console.log(res);
      socket.send(JSON.stringify({ type: 'error', id: data.id, error: res?.error || 'Unknown error', newTabs }));
    }
  } catch (e) {
    socket.send(JSON.stringify({ type: 'error', id: data.id, error: { name: e.name || 'Error', message: e.message || String(e), stack: e.stack || '' } }));
  } finally {
    chrome.tabs.onCreated.removeListener(onCreated);
  }
}

async function connectWS() {
  await sharingReady;
  const selected = grant;
  if (!selected) return;
  if (connecting || (ws && ws.readyState <= 1)) return; // CONNECTING or OPEN
  connecting = true;
  bridgeStatus = 'connecting';
  const version = connectionVersion;
  ws = null;
  await loadBridgeConfig();
  const single = selected.mode === 'single';
  if (single && !await verifyPage(selected)) return;
  if (version !== connectionVersion) return;
  console.log('[TMWD-WS] Connecting to', bridgeWsUrl);
  try {
    ws = new WebSocket(bridgeWsUrl);
  } catch (e) {
    bridgeStatus = 'failed';
    console.error('[TMWD-WS] Constructor error:', e);
    ws = null;
    connecting = false;
    scheduleProbe();
    return;
  }
  const socket = ws;
  const token = bridgeConfig.bridgeToken;
  socket.onopen = async () => {
    if (socket !== ws) return;
    console.log('[TMWD-WS] Connected!');
    scheduleKeepalive(); // Keep SW alive while connected
    const tabs = single ? [await verifyPage(selected)] :
      (await chrome.tabs.query({})).filter(t => isScriptable(t.url));
    if (socket !== ws || socket.readyState !== WebSocket.OPEN) return;
    const msg = {
      type: 'ext_ready',
      tabs: tabs.map(t => ({ id: t.id, url: t.url, title: t.title }))
    };
    if (token) msg.token = token;
    socket.send(JSON.stringify(msg));
    connecting = false;
    bridgeStatus = 'connected';
    console.log('[TMWD-WS] Sent ext_ready with', tabs.length, 'tabs');
  };
  socket.onmessage = async (event) => {
    if (socket !== ws || connecting) return;
    try {
      const data = JSON.parse(event.data);
      if (data.id && data.code) {
        let code = data.code;
        // If code is a JSON string representing an object, parse it
        if (typeof code === 'string') {
          try { const p = JSON.parse(code); if (p && typeof p === 'object') code = p; } catch (_) {}
        }
        if (single) {
          await handleSingleRequest(socket, data, code, selected);
          return;
        }
        if (typeof code === 'object' && code !== null && code.cmd) {
          // Custom protocol message → route to handleExtMessage
          if (code.tabId === undefined && data.tabId !== undefined) code.tabId = data.tabId;
          const res = await handleExtMessage(code, {});
          socket.send(JSON.stringify({ type: res.ok ? 'result' : 'error', id: data.id, result: res.data ?? res.results ?? res, error: res.error }));
        } else if (typeof code === 'string') {
          // Plain JS code
          await handleWsExec(data, socket);
        } else if (typeof code === 'object' && code !== null) {
          // Object without cmd → legacy extension message
          const msg = code.tabId === undefined && data.tabId !== undefined ? { ...code, tabId: data.tabId } : code;
          const res = await handleExtMessage(msg, {});
          socket.send(JSON.stringify({ type: res.ok ? 'result' : 'error', id: data.id, result: res.data ?? res.results ?? res, error: res.error }));
        }
      }
    } catch (e) {
      console.error('[TMWD-WS] message parse error', e);
    }
  };
  socket.onclose = (event) => {
    if (socket !== ws) return;
    bridgeStatus = event.code === 1008 ? 'rejected' : 'failed';
    console.log('[TMWD-WS] Disconnected');
    connecting = false;
    ws = null;
    scheduleProbe();
  };
  socket.onerror = (e) => {
    if (socket !== ws) return;
    console.error('[TMWD-WS] Error:', e);
    // onclose will fire after this, which triggers reconnect
  };
}

// Initial connect + wake-up hooks
connectWS();
chrome.runtime.onStartup.addListener(() => connectWS());
chrome.runtime.onInstalled.addListener(() => connectWS());

// Sync tab list on changes
async function sendTabsUpdate() {
  const socket = ws;
  if (grant?.mode !== 'all' || connecting || !socket || socket.readyState !== WebSocket.OPEN) return;
  const tabs = (await chrome.tabs.query({})).filter(t => isScriptable(t.url) && !/streamlit/i.test(t.title));
  if (socket !== ws || socket.readyState !== WebSocket.OPEN) return;
  const msg = {
    type: 'tabs_update',
    tabs: tabs.map(t => ({ id: t.id, url: t.url, title: t.title }))
  };
  if (bridgeConfig.bridgeToken) msg.token = bridgeConfig.bridgeToken;
  ws.send(JSON.stringify(msg));
}
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === 'loading' || change.url || change.discarded) revokeTab(id);
  if (change.status === 'complete') sendTabsUpdate();
});
chrome.tabs.onRemoved.addListener(id => {
  revokeTab(id);
  sendTabsUpdate();
});
chrome.tabs.onCreated.addListener(() => sendTabsUpdate());
