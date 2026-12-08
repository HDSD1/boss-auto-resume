const BOSS_RESUME_URL = "https://www.zhipin.com/web/geek/resume";

const onBossView = document.getElementById("on-boss-view");
const notBossView = document.getElementById("not-boss-view");
const resumeListEl = document.getElementById("resume-list");
const openManagerBtn = document.getElementById("open-manager-btn");
const syncNowBtn = document.getElementById("sync-now-btn");
const openBossBtn = document.getElementById("open-boss-btn");
const statusMsg = document.getElementById("status-msg");

let activeTabId = null;

function setStatus(text, isErr = false) {
  statusMsg.textContent = text;
  statusMsg.className = isErr ? "status err" : "status";
}

function sendTabMessage(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(res);
    });
  });
}

function renderList(resumes, activeId) {
  resumeListEl.innerHTML = "";
  if (!resumes || resumes.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "暂未绑定简历，请点击下方「绑定新简历」选择本地 .pdf 或 .docx 文件。";
    resumeListEl.appendChild(empty);
    return;
  }

  for (const item of resumes) {
    const row = document.createElement("div");
    row.className = "resume-item" + (item.id === activeId ? " active" : "");

    const name = document.createElement("span");
    name.className = "resume-name";
    name.textContent = (item.id === activeId ? "✓ " : "") + item.name;
    name.title = item.name;

    row.onclick = async () => {
      try {
        await sendTabMessage(activeTabId, { action: "SET_ACTIVE", id: item.id });
        setStatus(`已切换为：${item.name}`);
        await refreshState();
      } catch (err) {
        setStatus(`切换失败：${err.message}`, true);
      }
    };

    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn-del";
    del.textContent = "移除";
    del.onclick = async (e) => {
      e.stopPropagation();
      try {
        await sendTabMessage(activeTabId, { action: "REMOVE_RESUME", id: item.id });
        await refreshState();
      } catch (err) {
        setStatus(`移除失败：${err.message}`, true);
      }
    };

    row.append(name, del);
    resumeListEl.appendChild(row);
  }
}

async function refreshState() {
  try {
    const res = await sendTabMessage(activeTabId, { action: "GET_STATE" });
    if (!res || !res.ok) throw new Error((res && res.error) || "读取状态失败");
    renderList(res.resumes, res.activeId);
  } catch (_err) {
    setStatus("请先刷新当前 Boss 直聘简历页后再试。", true);
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = (tab && tab.url) || "";

  if (tab && url.startsWith(BOSS_RESUME_URL)) {
    activeTabId = tab.id;
    onBossView.style.display = "block";
    notBossView.style.display = "none";
    await refreshState();
  } else {
    onBossView.style.display = "none";
    notBossView.style.display = "block";
  }
}

openManagerBtn.addEventListener("click", async () => {
  try {
    await sendTabMessage(activeTabId, { action: "OPEN_MANAGER" });
    window.close();
  } catch (err) {
    setStatus(`打开失败，请刷新简历页后重试：${err.message}`, true);
  }
});

syncNowBtn.addEventListener("click", async () => {
  try {
    await sendTabMessage(activeTabId, { action: "TRIGGER_SYNC" });
    window.close();
  } catch (err) {
    setStatus(`触发失败，请刷新简历页后重试：${err.message}`, true);
  }
});

openBossBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: BOSS_RESUME_URL });
  window.close();
});

init();
