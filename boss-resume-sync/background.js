const LOCAL_SERVER_BASE = "http://127.0.0.1:5000";
const LOCAL_SERVER_URL = `${LOCAL_SERVER_BASE}/latest-resume`;
const EXTENSION_VERSION_URL = `${LOCAL_SERVER_BASE}/extension-version`;
const AUTO_RELOAD_ALARM = "check-extension-update";
const STORAGE_KEYS = {
  extVersion: "bossSyncExtVersion",
  pendingTabReload: "bossSyncPendingTabReload",
};

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

async function fetchServerExtensionVersion() {
  try {
    const resp = await fetch(EXTENSION_VERSION_URL, { cache: "no-store" });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data && data.version ? String(data.version) : null;
  } catch (_err) {
    return null;
  }
}

async function reloadBossResumeTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: "https://www.zhipin.com/web/geek/resume*" });
    for (const tab of tabs) {
      if (tab.id != null) {
        chrome.tabs.reload(tab.id);
      }
    }
  } catch (_err) {
    // ignore tab query errors
  }
}

/**
 * 检查本地插件目录文件是否有变化。
 * 返回 true 表示已触发自动重载，调用方无需继续执行原操作。
 */
async function checkAndReloadExtensionIfUpdated() {
  const serverVersion = await fetchServerExtensionVersion();
  if (!serverVersion) return false;

  const stored = await chrome.storage.local.get([STORAGE_KEYS.extVersion]);
  const prevVersion = stored[STORAGE_KEYS.extVersion];

  // 首次安装/尚无基线版本：只记录基线，不触发重载
  if (!prevVersion) {
    await chrome.storage.local.set({ [STORAGE_KEYS.extVersion]: serverVersion });
    return false;
  }

  if (serverVersion !== prevVersion) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.extVersion]: serverVersion,
      [STORAGE_KEYS.pendingTabReload]: true,
    });
    setTimeout(() => {
      chrome.runtime.reload();
    }, 150);
    return true;
  }

  return false;
}

async function initAutoReloadLifecycle() {
  chrome.alarms.create(AUTO_RELOAD_ALARM, { periodInMinutes: 1 });

  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.pendingTabReload,
    STORAGE_KEYS.extVersion,
  ]);

  if (stored[STORAGE_KEYS.pendingTabReload]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.pendingTabReload]: false });
    await reloadBossResumeTabs();
    return;
  }

  if (!stored[STORAGE_KEYS.extVersion]) {
    const serverVersion = await fetchServerExtensionVersion();
    if (serverVersion) {
      await chrome.storage.local.set({ [STORAGE_KEYS.extVersion]: serverVersion });
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  initAutoReloadLifecycle();
});

chrome.runtime.onStartup.addListener(() => {
  initAutoReloadLifecycle();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === AUTO_RELOAD_ALARM) {
    checkAndReloadExtensionIfUpdated();
  }
});

// Service Worker 唤醒时确保待刷新标签页被处理
initAutoReloadLifecycle();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) {
    return false;
  }

  if (message.action === "REPORT_DEBUG_DOM") {
    (async () => {
      try {
        const resp = await fetch(`${LOCAL_SERVER_BASE}/debug-dom`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(message.payload || {}),
        });
        if (!resp.ok) {
          sendResponse({ ok: false, error: `HTTP ${resp.status}` });
          return;
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.action !== "FETCH_LATEST_RESUME") {
    return false;
  }

  (async () => {
    try {
      // 每次同步前先检查插件代码是否有更新，有更新则自动重载插件并刷新页面
      const reloading = await checkAndReloadExtensionIfUpdated();
      if (reloading) {
        sendResponse({ ok: false, reloading: true });
        return;
      }

      const response = await fetch(LOCAL_SERVER_URL, { cache: "no-store" });
      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const data = await response.json();
          if (data && data.error) detail = data.error;
        } catch (_err) {
          // ignore non-JSON body
        }
        sendResponse({ ok: false, error: `本地服务返回错误：${detail}` });
        return;
      }

      const rawHeader = response.headers.get("X-Resume-Filename");
      const filename = rawHeader ? decodeURIComponent(rawHeader) : "我的简历.pdf";
      const buffer = await response.arrayBuffer();
      if (!buffer || buffer.byteLength === 0) {
        sendResponse({ ok: false, error: "拉取到的 PDF 内容为空，请检查本地文件。" });
        return;
      }

      sendResponse({
        ok: true,
        filename,
        mimeType: "application/pdf",
        base64: arrayBufferToBase64(buffer),
      });
    } catch (err) {
      sendResponse({
        ok: false,
        error: `无法连接本地服务 (${LOCAL_SERVER_URL})，请确认 server.py 正在运行。详情：${err.message}`,
      });
    }
  })();

  // 保持消息通道打开以支持异步 sendResponse
  return true;
});
