const LOCAL_SERVER_BASE = "http://127.0.0.1:5000";
const LOCAL_SERVER_URL = `${LOCAL_SERVER_BASE}/latest-resume`;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(""));
}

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
