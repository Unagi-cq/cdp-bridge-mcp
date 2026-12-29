// A grant lasts at most one browser session. Never infer one from the active tab.
let grant = null;
const sharingReady = chrome.storage.session.get('grant').then(stored => {
  if (['single', 'all'].includes(stored.grant?.mode)) grant = stored.grant;
  if (!grant) bridgeStatus = 'paused';
});

async function readPage(tabId) {
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'ISOLATED',
      func: () => ({ url: location.href, title: document.title })
    });
    if (frame?.documentId && isScriptable(frame.result?.url)) {
      return { id: tabId, documentId: frame.documentId, ...frame.result };
    }
  } catch (_) {} // Inaccessible, discarded, navigating or closed.
  return null;
}

function samePage(page, selected) {
  return page && selected && page.id === selected.id && page.documentId === selected.documentId &&
    page.url === selected.url;
}

function disconnect() {
  connectionVersion++;
  connecting = false;
  const old = ws;
  ws = null;
  old?.close();
}

async function setGrant(next) {
  disconnect();
  grant = next;
  bridgeStatus = next ? 'connecting' : 'paused';
  await Promise.all([
    chrome.storage.session.set({ grant: next }),
    configureFullAccess(next?.mode === 'all'),
    chrome.storage.local.set({ badgeRefresh: crypto.randomUUID() })
  ]);
  if (next && grant === next) await connectWS();
}

async function verifyPage(selected) {
  const page = await readPage(selected.id);
  if (grant !== selected) return null;
  if (!samePage(page, selected)) {
    await setGrant(null);
    return null;
  }
  return { id: page.id, url: page.url, title: page.title };
}

async function chooseSharing(msg) {
  if (msg.mode === 'stop') await setGrant(null);
  else if (msg.mode === 'all') await setGrant({ mode: 'all' });
  else if (msg.mode === 'single') {
    const version = connectionVersion;
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const page = tab && await readPage(tab.id);
    if (version !== connectionVersion || !samePage(page, msg.page)) {
      return { ok: false, error: '页面已变化或不可访问，请重新打开弹窗。' };
    }
    await setGrant({ mode: 'single', ...page });
  } else return { ok: false };
  return { ok: true };
}

// Only the websocket can request these operations. Never forward arbitrary JS,
// debugger commands, batches or content-script messages into this path.
async function handleSingleRequest(socket, data, code, selected) {
  if (!await verifyPage(selected) || socket !== ws) return;
  let response = { type: 'error', id: data.id, error: 'Operation denied in single-page mode' };
  if (data.tabId === selected.id && (code?.tabId === undefined || code.tabId === selected.id)
      && code?.cmd === 'semantic' && ['observe', 'act'].includes(code.method)) {
    const res = await handleSemantic({ ...code, tabId: selected.id }, {}, selected);
    if (res.ok) response = { type: 'result', id: data.id, result: res.data };
    else response.error = 'Shared page operation failed';
  }
  if (socket === ws && await verifyPage(selected) && socket === ws && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(response));
  }
}

async function revokeTab(id) {
  await sharingReady;
  if (grant?.mode === 'single' && grant.id === id) await setGrant(null);
}
chrome.tabs.onReplaced.addListener((added, removed) => revokeTab(removed));
