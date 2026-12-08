(() => {
  const BAR_ID = "boss-sync-floating-bar";
  const DRAWER_ID = "boss-sync-drawer";
  const TOAST_ID = "boss-sync-toast";
  const DB_NAME = "boss_resume_sync_standalone_db";
  const STORE_NAME = "resumes";
  const ACTIVE_KEY = "boss_resume_sync_active_id";

  const SELECTORS = {
    attachmentItems: "ul.annex-list > li, .resume-attachment ul li",
    itemOperateBtn: "a.annex-item-operate, .annex-item-operate",
    directDeleteBtn: ".icon-delete, [class*='delete'], [title*='删除'], [aria-label*='删除']",
    confirmBtns: ".dialog-footer button, .boss-popup__wrapper button, .dialog-wrap button, [class*='dialog'] button, button",
    resumeFileInput: '.upload-resume-dialog input[type="file"][accept*="pdf"], input[type="file"][ka="user-resume-upload-file"][accept*="pdf"]',
    previewDialog: ".upload-preview-dialog",
    openResumeUploadIcon: ".resume-attachment .operate-item-resume, .sider-resume .operate-item-resume",
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isResumePage() {
    return location.pathname.startsWith("/web/geek/resume");
  }

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  async function waitFor(predicate, timeoutMs = 4000, intervalMs = 150) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const result = predicate();
      if (result) return result;
      await sleep(intervalMs);
    }
    return null;
  }

  // ==================== IndexedDB：本地文件句柄持久化 ====================
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB 打开失败"));
    });
  }

  async function getAllBoundResumes() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const list = (req.result || []).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function saveBoundResume(entry) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deleteBoundResume(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function getActiveResumeId() {
    return localStorage.getItem(ACTIVE_KEY) || "";
  }

  function setActiveResumeId(id) {
    if (id) {
      localStorage.setItem(ACTIVE_KEY, id);
    } else {
      localStorage.removeItem(ACTIVE_KEY);
    }
  }

  async function getActiveResumeEntry() {
    const list = await getAllBoundResumes();
    if (list.length === 0) return null;
    const activeId = getActiveResumeId();
    const matched = list.find((item) => item.id === activeId);
    if (matched) return matched;
    setActiveResumeId(list[0].id);
    return list[0];
  }

  async function bindLocalResumeFile() {
    if (typeof window.showOpenFilePicker !== "function") {
      throw new Error("当前浏览器不支持 File System Access API，请使用新版 Chrome 或 Edge。");
    }

    const [handle] = await window.showOpenFilePicker({
      multiple: false,
      types: [
        {
          description: "简历文件 (PDF / Word)",
          accept: {
            "application/pdf": [".pdf"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
            "application/msword": [".doc"],
          },
        },
      ],
    });

    if (!handle) return null;

    const list = await getAllBoundResumes();
    let existingId = null;
    for (const item of list) {
      try {
        if (item.handle && (await item.handle.isSameEntry(handle))) {
          existingId = item.id;
          break;
        }
      } catch (_err) {
        // ignore handle comparison error
      }
    }

    const id = existingId || `resume_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const entry = {
      id,
      name: handle.name,
      handle,
      addedAt: Date.now(),
    };
    await saveBoundResume(entry);
    setActiveResumeId(id);
    await refreshFloatingUi();
    return entry;
  }

  async function readLatestFileFromEntry(entry) {
    if (!entry || !entry.handle) {
      throw new Error("尚未绑定本地简历文件，请先点击「管理简历」绑定。");
    }
    const handle = entry.handle;
    let perm = await handle.queryPermission({ mode: "read" });
    if (perm !== "granted") {
      perm = await handle.requestPermission({ mode: "read" });
    }
    if (perm !== "granted") {
      throw new Error("未授予读取本地文件的权限，请在浏览器提示中点击「允许」。");
    }
    return handle.getFile();
  }

  // ==================== Toast & 悬浮控制条 UI ====================
  function showToast(message, type = "info") {
    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement("div");
      toast.id = TOAST_ID;
      Object.assign(toast.style, {
        position: "fixed",
        bottom: "102px",
        right: "36px",
        zIndex: "100001",
        maxWidth: "350px",
        padding: "10px 14px",
        borderRadius: "8px",
        color: "#fff",
        fontSize: "13px",
        lineHeight: "1.45",
        boxShadow: "0 6px 18px rgba(0,0,0,0.2)",
        transition: "opacity 0.2s ease",
        wordBreak: "break-word",
      });
      document.body.appendChild(toast);
    }

    const bgMap = {
      info: "#2f3542",
      success: "#00a896",
      error: "#e74c3c",
    };
    toast.style.backgroundColor = bgMap[type] || bgMap.info;
    toast.style.opacity = "1";
    toast.textContent = message;

    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => {
      toast.style.opacity = "0";
    }, 4000);
  }

  function closeDrawer() {
    const drawer = document.getElementById(DRAWER_ID);
    if (drawer) drawer.remove();
  }

  async function openDrawer() {
    let drawer = document.getElementById(DRAWER_ID);
    if (!drawer) {
      drawer = document.createElement("div");
      drawer.id = DRAWER_ID;
      Object.assign(drawer.style, {
        position: "fixed",
        bottom: "96px",
        right: "36px",
        width: "320px",
        zIndex: "100000",
        backgroundColor: "#fff",
        border: "1px solid #e5e7eb",
        borderRadius: "10px",
        boxShadow: "0 10px 28px rgba(0,0,0,0.16)",
        padding: "12px",
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
        color: "#1f2937",
      });
      document.body.appendChild(drawer);
    }
    await renderDrawerContent(drawer);
  }

  async function renderDrawerContent(drawer) {
    const list = await getAllBoundResumes();
    const active = await getActiveResumeEntry();
    const activeId = active ? active.id : "";

    drawer.innerHTML = "";

    const header = document.createElement("div");
    Object.assign(header.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: "8px",
    });

    const title = document.createElement("span");
    title.textContent = "已绑定的本地简历";
    Object.assign(title.style, { fontWeight: "600", fontSize: "13px" });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    Object.assign(closeBtn.style, {
      border: "none",
      background: "transparent",
      fontSize: "18px",
      lineHeight: "1",
      cursor: "pointer",
      color: "#6b7280",
      padding: "0 4px",
    });
    closeBtn.onclick = closeDrawer;

    header.append(title, closeBtn);
    drawer.appendChild(header);

    const listBox = document.createElement("div");
    Object.assign(listBox.style, {
      display: "flex",
      flexDirection: "column",
      gap: "6px",
      maxHeight: "180px",
      overflowY: "auto",
      marginBottom: "10px",
    });

    if (list.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = "还没有绑定本地简历，点击下方按钮选择一个 .pdf 或 .docx 文件。";
      Object.assign(empty.style, {
        fontSize: "12px",
        color: "#6b7280",
        padding: "8px",
        backgroundColor: "#f8fafc",
        borderRadius: "6px",
      });
      listBox.appendChild(empty);
    } else {
      for (const item of list) {
        const row = document.createElement("div");
        const isActive = item.id === activeId;
        Object.assign(row.style, {
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "6px",
          padding: "7px 9px",
          borderRadius: "6px",
          border: isActive ? "1px solid #00bebd" : "1px solid #e5e7eb",
          backgroundColor: isActive ? "#ecfeff" : "#f9fafb",
          cursor: "pointer",
        });

        const nameSpan = document.createElement("span");
        nameSpan.textContent = (isActive ? "✓ " : "") + item.name;
        nameSpan.title = item.name;
        Object.assign(nameSpan.style, {
          fontSize: "12px",
          fontWeight: isActive ? "600" : "400",
          color: isActive ? "#0f766e" : "#374151",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: "1",
        });

        row.onclick = async () => {
          setActiveResumeId(item.id);
          await refreshFloatingUi();
          await renderDrawerContent(drawer);
          showToast(`已切换当前简历：${item.name}`, "info");
        };

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.textContent = "移除";
        Object.assign(delBtn.style, {
          border: "none",
          background: "transparent",
          color: "#ef4444",
          fontSize: "11px",
          cursor: "pointer",
          padding: "2px 4px",
        });
        delBtn.onclick = async (e) => {
          e.stopPropagation();
          await deleteBoundResume(item.id);
          if (getActiveResumeId() === item.id) {
            setActiveResumeId("");
          }
          await refreshFloatingUi();
          await renderDrawerContent(drawer);
        };

        row.append(nameSpan, delBtn);
        listBox.appendChild(row);
      }
    }

    drawer.appendChild(listBox);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.textContent = "+ 绑定本地简历 (.pdf / .docx)";
    Object.assign(addBtn.style, {
      width: "100%",
      padding: "8px 12px",
      backgroundColor: "#00bebd",
      color: "#fff",
      border: "none",
      borderRadius: "6px",
      fontSize: "12.5px",
      fontWeight: "600",
      cursor: "pointer",
    });
    addBtn.onclick = async () => {
      try {
        const entry = await bindLocalResumeFile();
        if (entry) {
          await renderDrawerContent(drawer);
          showToast(`已绑定：${entry.name}，点「同步最新简历」即可上传`, "success");
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
        showToast(`绑定失败：${err.message}`, "error");
      }
    };

    const tip = document.createElement("div");
    tip.textContent = "提示：绑定一次后，本地修改保存该文件，直接点「同步最新简历」即可自动替换。";
    Object.assign(tip.style, {
      marginTop: "8px",
      fontSize: "11px",
      color: "#6b7280",
      lineHeight: "1.4",
    });

    drawer.append(addBtn, tip);
  }

  async function refreshFloatingUi() {
    const syncBtn = document.getElementById("boss-sync-run-btn");
    const manageBtn = document.getElementById("boss-sync-manage-btn");
    if (!syncBtn || !manageBtn) return;

    const active = await getActiveResumeEntry();
    if (active) {
      syncBtn.title = `当前已绑定：${active.name}`;
      manageBtn.textContent = "切换简历";
      manageBtn.title = `当前：${active.name}`;
    } else {
      syncBtn.title = "点击先绑定一份本地 PDF/DOCX 简历";
      manageBtn.textContent = "绑定简历";
      manageBtn.title = "选择本地 .pdf 或 .docx 简历";
    }
  }

  function ensureFloatingBar() {
    const existing = document.getElementById(BAR_ID);
    if (!isResumePage()) {
      if (existing) existing.remove();
      closeDrawer();
      return;
    }
    if (existing || !document.body) return;

    const bar = document.createElement("div");
    bar.id = BAR_ID;
    Object.assign(bar.style, {
      position: "fixed",
      bottom: "36px",
      right: "36px",
      zIndex: "99999",
      display: "flex",
      alignItems: "center",
      gap: "8px",
    });

    const manageBtn = document.createElement("button");
    manageBtn.id = "boss-sync-manage-btn";
    manageBtn.type = "button";
    manageBtn.textContent = "绑定简历";
    Object.assign(manageBtn.style, {
      padding: "11px 14px",
      backgroundColor: "#334155",
      color: "#fff",
      border: "none",
      borderRadius: "8px",
      fontSize: "13px",
      fontWeight: "600",
      cursor: "pointer",
      boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
    });
    manageBtn.addEventListener("click", () => {
      if (document.getElementById(DRAWER_ID)) {
        closeDrawer();
      } else {
        openDrawer();
      }
    });

    const syncBtn = document.createElement("button");
    syncBtn.id = "boss-sync-run-btn";
    syncBtn.type = "button";
    syncBtn.textContent = "同步最新简历";
    Object.assign(syncBtn.style, {
      padding: "11px 18px",
      backgroundColor: "#00bebd",
      color: "#fff",
      border: "none",
      borderRadius: "8px",
      fontSize: "14px",
      fontWeight: "bold",
      cursor: "pointer",
      boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
    });
    syncBtn.addEventListener("click", runSyncFlow);

    bar.append(manageBtn, syncBtn);
    document.body.appendChild(bar);
    refreshFloatingUi();
  }

  // ==================== Boss 直聘删旧 & 上传逻辑 ====================
  function getAttachmentItemTitle(li) {
    const linkWithTitle = li.querySelector("a[title]");
    if (linkWithTitle && linkWithTitle.getAttribute("title")) {
      return linkWithTitle.getAttribute("title").trim();
    }
    return (li.innerText || "").trim();
  }

  function findMatchingAttachmentItem(targetFilename) {
    const items = Array.from(document.querySelectorAll(SELECTORS.attachmentItems));
    const exactMatch = items.find((li) => getAttachmentItemTitle(li) === targetFilename);
    if (exactMatch) return exactMatch;

    const includesMatch = items.find((li) => {
      const title = getAttachmentItemTitle(li);
      return title.includes(targetFilename) || (li.innerText || "").includes(targetFilename);
    });
    if (includesMatch) return includesMatch;

    const stem = targetFilename.replace(/\.(pdf|docx?)$/i, "");
    if (stem && stem !== targetFilename) {
      return (
        items.find((li) => {
          const title = getAttachmentItemTitle(li);
          return title === stem || title.includes(stem);
        }) || null
      );
    }
    return null;
  }

  function findVisibleButtonByText(root, texts) {
    const candidates = Array.from((root || document).querySelectorAll("button, a, li, span, div"));
    return (
      candidates.find((el) => {
        if (el.closest(`#${BAR_ID}, #${DRAWER_ID}`) || !isVisible(el)) return false;
        if (el.children.length > 2) return false;
        const text = (el.innerText || "").trim();
        return texts.includes(text);
      }) || null
    );
  }

  function findConfirmButton() {
    const buttons = Array.from(document.querySelectorAll(SELECTORS.confirmBtns));
    return (
      buttons.find((b) => {
        if (!isVisible(b) || b.disabled) return false;
        const text = (b.innerText || "").trim();
        return text === "确定" || text === "确认" || text === "删除";
      }) || null
    );
  }

  async function deleteSameNameResume(targetFilename) {
    const targetItem = findMatchingAttachmentItem(targetFilename);
    if (!targetItem) {
      return false;
    }

    let deleteTrigger = targetItem.querySelector(SELECTORS.directDeleteBtn);
    if (!deleteTrigger) {
      const operateBtn = targetItem.querySelector(SELECTORS.itemOperateBtn);
      if (operateBtn) {
        operateBtn.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
        operateBtn.click();
        deleteTrigger = await waitFor(
          () => findVisibleButtonByText(document, ["删除"]),
          2500,
          120
        );
      }
    }

    if (!deleteTrigger) {
      throw new Error("找到了同名简历，但未定位到删除按钮。");
    }

    deleteTrigger.click();

    const confirmBtn = await waitFor(findConfirmButton, 3000, 120);
    if (confirmBtn) {
      confirmBtn.click();
    }

    const removed = await waitFor(() => !findMatchingAttachmentItem(targetFilename), 5000, 150);
    if (!removed) {
      await sleep(800);
    }
    return true;
  }

  function findResumeFileInput() {
    const direct = document.querySelector(SELECTORS.resumeFileInput);
    if (direct) return direct;

    const allInputs = Array.from(document.querySelectorAll('input[type="file"]'));
    return (
      allInputs.find((input) => {
        const accept = (input.getAttribute("accept") || "").toLowerCase();
        return accept.includes("pdf") || accept.includes("doc");
      }) || null
    );
  }

  function findPreviewConfirmButton(dialog) {
    if (!dialog) return null;
    const acceptTexts = [
      "确定添加",
      "确认添加",
      "确认上传",
      "确定上传",
      "确认保存",
      "完成上传",
      "确定使用",
      "确认使用",
      "确认",
      "确定",
      "保存",
      "完成",
    ];
    const candidates = Array.from(dialog.querySelectorAll("button, a, .btn, span, div"));
    const matched = candidates.filter((el) => {
      if (el.disabled || el.classList.contains("disabled")) return false;
      const text = (el.textContent || "").trim();
      return acceptTexts.includes(text);
    });
    if (matched.length === 0) return null;
    matched.sort((a, b) => a.children.length - b.children.length);
    return matched[0];
  }

  async function uploadResumeFile(file, btn) {
    let fileInput = findResumeFileInput();

    if (!fileInput) {
      const openIcon = document.querySelector(SELECTORS.openResumeUploadIcon);
      if (openIcon) {
        openIcon.click();
        fileInput = await waitFor(findResumeFileInput, 3000, 150);
      }
    }

    if (!fileInput) {
      throw new Error("未找到附件简历上传控件，请确认当前在 Boss 直聘简历页。");
    }

    fileInput.value = "";
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;

    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    if (btn) btn.textContent = "等待上传完成...";
    const confirmBtn = await waitFor(() => {
      const currentDialog = document.querySelector(SELECTORS.previewDialog);
      if (!currentDialog) return null;
      const text = currentDialog.textContent || "";
      if (text.includes("正在上传中")) return null;
      return findPreviewConfirmButton(currentDialog);
    }, 20000, 250);

    if (confirmBtn) {
      confirmBtn.click();
    }

    const appeared = await waitFor(() => findMatchingAttachmentItem(file.name), 8000, 250);
    return Boolean(appeared);
  }

  async function runSyncFlow() {
    const btn = document.getElementById("boss-sync-run-btn");
    if (!btn || btn.disabled) return;

    btn.disabled = true;
    try {
      let entry = await getActiveResumeEntry();
      if (!entry) {
        btn.textContent = "请选择简历...";
        entry = await bindLocalResumeFile();
        if (!entry) {
          btn.textContent = "同步最新简历";
          return;
        }
      }

      btn.textContent = "读取本地文件...";
      const file = await readLatestFileFromEntry(entry);

      btn.textContent = "检查同名简历...";
      const deleted = await deleteSameNameResume(file.name);

      btn.textContent = "正在上传...";
      const appeared = await uploadResumeFile(file, btn);

      btn.textContent = appeared ? "同步成功" : "已触发上传";
      showToast(
        appeared
          ? `${deleted ? "已替换旧简历并上传成功" : "上传成功"}：${file.name}`
          : `已触发上传，请在右侧附件管理确认：${file.name}`,
        "success"
      );
    } catch (err) {
      if (err && err.name === "AbortError") {
        btn.textContent = "同步最新简历";
        return;
      }
      console.error("[Boss简历同步] 同步失败:", err);
      btn.textContent = "同步失败";
      showToast(`同步失败：${err.message}`, "error");
    } finally {
      setTimeout(() => {
        if (document.getElementById("boss-sync-run-btn")) {
          btn.disabled = false;
          btn.textContent = "同步最新简历";
        }
      }, 2000);
    }
  }

  // ==================== 与 Popup 工具栏弹窗通信 ====================
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.action) return false;

    (async () => {
      try {
        if (message.action === "GET_STATE") {
          const list = await getAllBoundResumes();
          const active = await getActiveResumeEntry();
          sendResponse({
            ok: true,
            activeId: active ? active.id : "",
            resumes: list.map((item) => ({ id: item.id, name: item.name })),
          });
          return;
        }

        if (message.action === "SET_ACTIVE") {
          setActiveResumeId(message.id || "");
          await refreshFloatingUi();
          const drawer = document.getElementById(DRAWER_ID);
          if (drawer) await renderDrawerContent(drawer);
          sendResponse({ ok: true });
          return;
        }

        if (message.action === "REMOVE_RESUME") {
          await deleteBoundResume(message.id);
          if (getActiveResumeId() === message.id) setActiveResumeId("");
          await refreshFloatingUi();
          const drawer = document.getElementById(DRAWER_ID);
          if (drawer) await renderDrawerContent(drawer);
          sendResponse({ ok: true });
          return;
        }

        if (message.action === "OPEN_MANAGER") {
          await openDrawer();
          sendResponse({ ok: true });
          return;
        }

        if (message.action === "TRIGGER_SYNC") {
          runSyncFlow();
          sendResponse({ ok: true });
          return;
        }

        sendResponse({ ok: false, error: "未知指令" });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();

    return true;
  });

  function init() {
    ensureFloatingBar();
    window.addEventListener("popstate", ensureFloatingBar);
    setInterval(ensureFloatingBar, 1000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
