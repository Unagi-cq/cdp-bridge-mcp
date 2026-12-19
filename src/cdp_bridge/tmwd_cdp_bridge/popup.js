const DEFAULT_CONFIG = {
  bridgeHost: '127.0.0.1',
  bridgePort: 18765,
  bridgeToken: '__default__',
};

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('saveBridge').addEventListener('click', saveBridgeConfig);
  document.getElementById('genToken').addEventListener('click', generateToken);
  document.getElementById('toggleBadge').addEventListener('click', toggleBadge);
  for (const id of ['bridgeHost', 'bridgePort']) {
    document.getElementById(id).addEventListener('input', updatePreview);
  }
  loadBridgeConfig();
  loadBadgeState();
  refreshStatus();
  setInterval(refreshStatus, 1000);
});

async function loadBridgeConfig() {
  const resp = await chrome.runtime.sendMessage({ cmd: 'bridge_config_get' });
  const config = resp?.data || DEFAULT_CONFIG;
  document.getElementById('bridgeHost').value = config.bridgeHost || DEFAULT_CONFIG.bridgeHost;
  document.getElementById('bridgePort').value = config.bridgePort ?? DEFAULT_CONFIG.bridgePort;
  document.getElementById('bridgeToken').value = config.bridgeToken || '';
  updatePreview();
}

function readBridgeConfig() {
  const bridgeHost = normalizeBridgeHost(document.getElementById('bridgeHost').value.trim() || DEFAULT_CONFIG.bridgeHost);
  const rawPort = document.getElementById('bridgePort').value.trim();
  const bridgeToken = document.getElementById('bridgeToken').value.trim();
  return {
    bridgeHost,
    bridgePort: normalizeBridgePort(bridgeHost, rawPort),
    bridgeToken,
  };
}

function normalizeBridgeHost(host) {
  return host.replace(/^wss?:\/\//, '').replace(/\/+$/, '');
}

function normalizeBridgePort(host, port) {
  const parsedPort = Number(port);
  if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) return parsedPort;
  return isLocalBridge(host) ? DEFAULT_CONFIG.bridgePort : '';
}

function isLocalBridge(host) {
  return /^(127\.0\.0\.1|localhost)$/.test(host);
}

function buildWsUrl(config) {
  return config.bridgePort ? `ws://${config.bridgeHost}:${config.bridgePort}` : `ws://${config.bridgeHost}`;
}

function updatePreview() {
  document.getElementById('wsPreview').textContent = buildWsUrl(readBridgeConfig());
}

async function saveBridgeConfig() {
  document.getElementById('state').textContent = '正在保存…';
  const config = readBridgeConfig();
  document.getElementById('bridgeToken').type = 'password';
  const resp = await chrome.runtime.sendMessage({ cmd: 'bridge_config_set', config });
  if (resp?.data?.bridgeToken) {
    document.getElementById('bridgeToken').value = resp.data.bridgeToken;
  }
  await refreshStatus();
}

async function refreshStatus() {
  const { status } = await chrome.runtime.sendMessage({ cmd: 'bridge_status' });
  const messages = {
    connecting: '正在连接 WebSocket…',
    connected: 'WebSocket 已连接',
    rejected: '连接被拒绝，请检查扩展 Token 是否在服务端白名单内。',
    failed: '连接失败，正在重试。请检查主机和防火墙，端口应填写 --ws-port（默认 18765），不要填 MCP 的 --port（默认 8000）。',
  };
  const state = document.getElementById('state');
  state.textContent = messages[status] || '等待连接';
  state.parentElement.dataset.status = status;
}

function updateBadgeButton(visible) {
  const btn = document.getElementById('toggleBadge');
  btn.textContent = visible ? '隐藏浮标' : '显示浮标';
}

async function loadBadgeState() {
  const stored = await chrome.storage.local.get(['badgeHidden']);
  updateBadgeButton(!stored.badgeHidden);
}

async function toggleBadge() {
  const stored = await chrome.storage.local.get(['badgeHidden']);
  const newHidden = !stored.badgeHidden;
  await chrome.storage.local.set({ badgeHidden: newHidden });
  updateBadgeButton(!newHidden);
}

function generateToken() {
  const arr = new Uint8Array(12);
  crypto.getRandomValues(arr);
  const token = Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  const field = document.getElementById('bridgeToken');
  field.type = 'text';
  field.value = token;
  field.select();
}
