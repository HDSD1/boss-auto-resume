const API_BASE = "http://127.0.0.1:5000";

const serverBadge = document.getElementById("server-badge");
const quickSection = document.getElementById("quick-section");
const quickList = document.getElementById("quick-list");
const fileExistHint = document.getElementById("file-exist-hint");
const docxInput = document.getElementById("docx-path");
const pdfInput = document.getElementById("pdf-path");
const filenameInput = document.getElementById("upload-filename");
const pickBtn = document.getElementById("pick-btn");
const saveBtn = document.getElementById("save-btn");
const convertBtn = document.getElementById("convert-btn");
const statusMsg = document.getElementById("status-msg");

function setStatus(text, type = "") {
  statusMsg.textContent = text;
  statusMsg.className = `status ${type}`.trim();
}

function setControlsEnabled(enabled) {
  pickBtn.disabled = !enabled;
  saveBtn.disabled = !enabled;
  convertBtn.disabled = !enabled;
}

function renderConfig(data) {
  docxInput.value = data.docx_path || "";
  pdfInput.value = data.pdf_path || "";
  filenameInput.value = data.upload_filename || "";

  if (data.docx_exists) {
    fileExistHint.textContent = data.pdf_exists ? "docx / pdf 均已就绪" : "docx 存在（待转 pdf）";
    fileExistHint.style.color = "#059669";
  } else {
    fileExistHint.textContent = "未找到该 docx 文件";
    fileExistHint.style.color = "#dc2626";
  }

  const siblings = Array.isArray(data.sibling_docx_files) ? data.sibling_docx_files : [];
  quickList.innerHTML = "";
  if (siblings.length > 0) {
    quickSection.style.display = "block";
    const currentLower = (data.docx_path || "").toLowerCase();
    for (const item of siblings) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className =
        "quick-chip" + (item.path.toLowerCase() === currentLower ? " active" : "");
      chip.textContent = item.name.replace(/\.docx$/i, "");
      chip.title = item.path;
      chip.addEventListener("click", () => {
        saveConfig(item.path, "", "");
      });
      quickList.appendChild(chip);
    }
  } else {
    quickSection.style.display = "none";
  }
}

async function loadConfig() {
  try {
    const resp = await fetch(`${API_BASE}/config`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    serverBadge.textContent = "服务已连接";
    serverBadge.className = "badge ok";
    setControlsEnabled(true);
    renderConfig(data);
  } catch (_err) {
    serverBadge.textContent = "服务未启动";
    serverBadge.className = "badge err";
    setControlsEnabled(false);
    setStatus("无法连接 http://127.0.0.1:5000，请先运行 python server.py", "err");
  }
}

async function saveConfig(docxPath, pdfPath, uploadFilename) {
  const trimmedDocx = (docxPath || "").trim();
  if (!trimmedDocx) {
    setStatus("请先填写或选择 Word 简历路径 (.docx)", "err");
    return;
  }

  setControlsEnabled(false);
  setStatus("正在保存配置并准备 PDF...");
  try {
    const resp = await fetch(`${API_BASE}/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        docx_path: trimmedDocx,
        pdf_path: (pdfPath || "").trim(),
        upload_filename: (uploadFilename || "").trim(),
        auto_convert: true,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    renderConfig(data);
    setStatus(`已切换为：${data.upload_filename}`, "ok");
  } catch (err) {
    setStatus(`保存失败：${err.message}`, "err");
  } finally {
    setControlsEnabled(true);
  }
}

pickBtn.addEventListener("click", async () => {
  setControlsEnabled(false);
  setStatus("正在打开系统文件选择框（选中后会自动保存）...");
  try {
    const resp = await fetch(`${API_BASE}/pick-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_save: true }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    if (data.cancelled) {
      setStatus("已取消选择。");
    } else if (data.config) {
      renderConfig(data.config);
      setStatus(`已切换为：${data.config.upload_filename}`, "ok");
    }
  } catch (err) {
    setStatus(`打开文件选择框失败：${err.message}`, "err");
  } finally {
    setControlsEnabled(true);
  }
});

// 手动修改 docx 路径后，清空旧的高级推导字段，避免把旧文件名带过去
docxInput.addEventListener("input", () => {
  pdfInput.value = "";
  filenameInput.value = "";
});

saveBtn.addEventListener("click", () => {
  saveConfig(docxInput.value, pdfInput.value, filenameInput.value);
});

convertBtn.addEventListener("click", async () => {
  setControlsEnabled(false);
  setStatus("正在转换最新 PDF...");
  try {
    const resp = await fetch(`${API_BASE}/convert`, { method: "POST" });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    await loadConfig();
    setStatus("PDF 转换完成！", "ok");
  } catch (err) {
    setStatus(`转换失败：${err.message}`, "err");
  } finally {
    setControlsEnabled(true);
  }
});

loadConfig();
