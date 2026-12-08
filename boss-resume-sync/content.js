(() => {
  const BTN_ID = "auto-sync-resume-btn";
  const TOAST_ID = "auto-sync-resume-toast";

  // 基于 Boss 直聘当前页面 DOM 结构的精准选择器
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

  function base64ToUint8Array(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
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

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function showToast(message, type = "info") {
    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = document.createElement("div");
      toast.id = TOAST_ID;
      Object.assign(toast.style, {
        position: "fixed",
        bottom: "92px",
        right: "40px",
        zIndex: "99999",
        maxWidth: "340px",
        padding: "10px 14px",
        borderRadius: "8px",
        color: "#fff",
        fontSize: "13px",
        lineHeight: "1.45",
        boxShadow: "0 4px 14px rgba(0,0,0,0.18)",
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

  function ensureButtonVisibility() {
    const existing = document.getElementById(BTN_ID);
    if (!isResumePage()) {
      if (existing) existing.remove();
      return;
    }
    if (existing || !document.body) return;

    const btn = document.createElement("button");
    btn.id = BTN_ID;
    btn.type = "button";
    btn.textContent = "同步最新简历";
    Object.assign(btn.style, {
      position: "fixed",
      bottom: "40px",
      right: "40px",
      zIndex: "99999",
      padding: "12px 20px",
      backgroundColor: "#00bebd",
      color: "#fff",
      border: "none",
      borderRadius: "8px",
      fontSize: "14px",
      fontWeight: "bold",
      cursor: "pointer",
      boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
    });

    btn.addEventListener("click", runSyncFlow);
    document.body.appendChild(btn);
  }

  // 1. 通过 MV3 Background Service Worker 拉取本地最新 PDF
  function fetchLatestResumeFromBackground() {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ action: "FETCH_LATEST_RESUME" }, (res) => {
          if (chrome.runtime.lastError) {
            const msg = chrome.runtime.lastError.message || "";
            if (msg.includes("Extension context invalidated")) {
              resolve({ reloading: true });
              setTimeout(() => location.reload(), 400);
              return;
            }
            reject(new Error(`插件后台通信失败：${msg}`));
            return;
          }
          if (res && res.reloading) {
            resolve({ reloading: true });
            return;
          }
          if (!res || !res.ok) {
            reject(new Error((res && res.error) || "拉取本地简历失败"));
            return;
          }
          resolve(res);
        });
      } catch (err) {
        if ((err.message || "").includes("Extension context invalidated")) {
          resolve({ reloading: true });
          setTimeout(() => location.reload(), 400);
          return;
        }
        reject(err);
      }
    });
  }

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

    const stem = targetFilename.replace(/\.pdf$/i, "");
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
        if (el.id === BTN_ID || !isVisible(el)) return false;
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

  // 2. 删除同名旧简历（兼容直接删除图标 & 点击 ... 展开菜单再点删除）
  async function deleteSameNameResume(targetFilename) {
    const targetItem = findMatchingAttachmentItem(targetFilename);
    if (!targetItem) {
      console.log(`[Boss简历同步] 未找到同名简历 (${targetFilename})，直接执行上传。`);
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

    // 兜底：找任何 accept 包含 pdf 的 file input（绝不碰头像上传框和视频上传框）
    const allInputs = Array.from(document.querySelectorAll('input[type="file"]'));
    return (
      allInputs.find((input) => {
        const accept = (input.getAttribute("accept") || "").toLowerCase();
        return accept.includes("pdf");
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
    // 优先选最内层（没有子元素或子元素最少）且文案精确匹配的节点
    const matched = candidates.filter((el) => {
      if (el.disabled || el.classList.contains("disabled")) return false;
      const text = (el.textContent || "").trim();
      return acceptTexts.includes(text);
    });
    if (matched.length === 0) return null;
    matched.sort((a, b) => a.children.length - b.children.length);
    return matched[0];
  }

  function reportSyncFailureTrace(trace) {
    try {
      chrome.runtime.sendMessage({ action: "REPORT_DEBUG_DOM", payload: trace }, () => { });
    } catch (_err) {
      // ignore
    }
  }

  // 3. 将 PDF 注入 Boss 直聘附件上传控件，并自动处理预览确认弹窗
  async function uploadPdfFile(file, btn) {
    const trace = {
      step: "uploadPdfFile",
      filename: file.name,
      fileSize: file.size,
      foundInputInitially: false,
      clickedOpenIcon: false,
      inputFound: false,
      previewDialogDetected: false,
      confirmBtnText: null,
      previewDialogButtons: [],
      previewDialogText: "",
      allFileInputsCount: document.querySelectorAll('input[type="file"]').length,
    };

    let fileInput = findResumeFileInput();
    trace.foundInputInitially = Boolean(fileInput);

    if (!fileInput) {
      const openIcon = document.querySelector(SELECTORS.openResumeUploadIcon);
      if (openIcon) {
        trace.clickedOpenIcon = true;
        openIcon.click();
        fileInput = await waitFor(findResumeFileInput, 3000, 150);
      }
    }

    trace.inputFound = Boolean(fileInput);
    if (!fileInput) {
      reportSyncFailureTrace(trace);
      throw new Error("未找到附件简历上传控件，请确认当前在 Boss 直聘简历页。");
    }

    // 清空原值，保证连续同步同名文件时依然触发 change 事件
    fileInput.value = "";

    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;

    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    // 等待预览弹窗进入「附件确认」状态并出现「确定添加」按钮（不依赖 isVisible，兼容隐藏弹窗）
    if (btn) btn.textContent = "等待上传完成...";
    const confirmBtn = await waitFor(() => {
      const currentDialog = document.querySelector(SELECTORS.previewDialog);
      if (!currentDialog) return null;
      trace.previewDialogDetected = true;

      const text = currentDialog.textContent || "";
      if (text.includes("正在上传中")) return null;

        return findPreviewConfirmButton(currentDialog);
      }, 20000, 250);

    if (confirmBtn) {
      trace.confirmBtnText = (confirmBtn.textContent || "").trim();
      confirmBtn.click();
    } else {
      trace.confirmBtnText = "NOT_FOUND";
    }

    // 确认新简历出现在右侧附件列表
    const appeared = await waitFor(() => findMatchingAttachmentItem(file.name), 8000, 250);

    if (!appeared) {
      const currentDialog = document.querySelector(SELECTORS.previewDialog);
      if (currentDialog) {
        trace.previewDialogText = (currentDialog.innerText || "").trim().slice(0, 400);
        trace.previewDialogButtons = Array.from(
          currentDialog.querySelectorAll("button, a, .btn, span")
        )
          .filter((el) => isVisible(el) && el.children.length <= 1 && (el.innerText || "").trim())
          .slice(0, 20)
          .map((el) => ({
            tag: el.tagName,
            cls: typeof el.className === "string" ? el.className : "",
            text: (el.innerText || "").trim(),
          }));
      }
      reportSyncFailureTrace(trace);
    }

    return Boolean(appeared);
  }

  // 主流程：先拉取本地 PDF -> 再删旧 -> 再上传并确认
  async function runSyncFlow() {
    const btn = document.getElementById(BTN_ID);
    if (!btn || btn.disabled) return;

    btn.disabled = true;
    btn.textContent = "拉取本地简历...";

    try {
      const payload = await fetchLatestResumeFromBackground();
      if (payload.reloading) {
        btn.textContent = "正在更新插件...";
        showToast("检测到插件有更新，正在自动重载并刷新页面...", "info");
        return;
      }

      const bytes = base64ToUint8Array(payload.base64);
      const file = new File([bytes], payload.filename, { type: payload.mimeType });

      btn.textContent = "检查同名简历...";
      const deleted = await deleteSameNameResume(payload.filename);

      btn.textContent = "正在上传...";
      const appeared = await uploadPdfFile(file, btn);

      btn.textContent = appeared ? "同步成功" : "已触发上传";
      showToast(
        appeared
          ? `${deleted ? "已替换旧简历并上传成功" : "上传成功"}：${payload.filename}`
          : `已触发上传，请在页面确认上传结果：${payload.filename}`,
        "success"
      );
    } catch (err) {
      console.error("[Boss简历同步] 同步失败:", err);
      btn.textContent = "同步失败";
      showToast(`同步失败：${err.message}`, "error");
    } finally {
      setTimeout(() => {
        if (document.getElementById(BTN_ID)) {
          btn.disabled = false;
          btn.textContent = "同步最新简历";
        }
      }, 2000);
    }
  }

  function init() {
    ensureButtonVisibility();
    window.addEventListener("popstate", ensureButtonVisibility);
    setInterval(ensureButtonVisibility, 1000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
