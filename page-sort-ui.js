(() => {
  "use strict";

  // 设置页开关 pageCommentEnhance 的页面侧实现（ISOLATED world）：
  // 评论区增加“正序”，把原生“默认”标为“倒序”，记录选中模式，并按接口数据补全楼层号。
  const ENABLED_ATTRIBUTE = "data-xs-page-comment-sort";
  const MODE_ATTRIBUTE = "data-xs-page-comment-mode";
  const FLOOR_EVENT = "xs-exporter-page-floors";
  const FLOOR_CLASS = "xinsheng-comment-floor";
  const BUTTON_ATTRIBUTE = "data-xs-page-sort-ascending";
  const STORAGE_KEY_PREFIX = "xs-exporter-page-comment-sort:";
  const ASCENDING = 0;
  const DEFAULT = 1;
  const HOT = 3;
  const VALID_MODES = new Set([ASCENDING, DEFAULT, HOT]);
  const DEFAULT_ALIASES = new Set(["默认", "倒序", "default", "descending"]);
  const HOT_ALIASES = new Set(["最热", "hot", "trending"]);

  let enabled = false;
  let selectedMode = ASCENDING;
  let nativeMode = DEFAULT;
  let rendering = false;
  let syntheticClick = false;
  const floors = new Map();

  function postId() {
    const match = location.hash.match(/(?:^|[?&])uuid=([^&]+)/);
    return match ? decodeURIComponent(match[1]) : "unknown";
  }

  function storageKey() {
    return `${STORAGE_KEY_PREFIX}${postId()}`;
  }

  function readStoredMode() {
    try {
      const stored = sessionStorage.getItem(storageKey());
      if (stored == null) return null;
      const value = Number(stored);
      return VALID_MODES.has(value) ? value : null;
    } catch (_) {
      return null;
    }
  }

  function saveMode(mode) {
    selectedMode = mode;
    try { sessionStorage.setItem(storageKey(), String(mode)); } catch (_) {}
  }

  function syncDocumentState() {
    document.documentElement?.setAttribute(ENABLED_ATTRIBUTE, enabled ? "1" : "0");
    document.documentElement?.setAttribute(MODE_ATTRIBUTE, String(selectedMode));
  }

  function nativeValue(element) {
    const text = String(element?.textContent || "").trim().toLowerCase();
    if (DEFAULT_ALIASES.has(text)) return DEFAULT;
    if (HOT_ALIASES.has(text)) return HOT;
    return null;
  }

  function getNativeButtons(container) {
    return Array.from(container.querySelectorAll(".sort-class")).filter((element) => !element.hasAttribute(BUTTON_ATTRIBUTE));
  }

  function commentIdOf(card) {
    for (const className of card.classList) {
      const match = className.match(/^commment_card_(.+)$/);
      if (match) return match[1];
    }
    return null;
  }

  function renderFloors() {
    if (!enabled) {
      document.querySelectorAll(`.${FLOOR_CLASS}`).forEach((element) => element.remove());
      return;
    }
    for (const card of document.querySelectorAll(".comment-card[class*='commment_card_']")) {
      const commentId = commentIdOf(card);
      const floor = commentId ? floors.get(commentId) : null;
      const container = card.querySelector(".comment-header-title.comment-header > .floor-right .nc-floor");
      if (!container) continue;
      let floorElement = container.querySelector(`.${FLOOR_CLASS}`);
      if (floor == null) { floorElement?.remove(); continue; }
      if (!floorElement) {
        floorElement = document.createElement("span");
        floorElement.className = FLOOR_CLASS;
        container.prepend(floorElement);
      }
      const text = /楼$/.test(String(floor)) ? String(floor) : `${floor}楼`;
      if (floorElement.textContent !== text) floorElement.textContent = text;
    }
  }

  function rememberNativeLabel(button) {
    if (!button.dataset.xsOriginalLabel) button.dataset.xsOriginalLabel = String(button.textContent || "");
  }

  function restoreNativeLabel(button) {
    if (button.dataset.xsOriginalLabel) {
      button.textContent = button.dataset.xsOriginalLabel;
      delete button.dataset.xsOriginalLabel;
    }
  }

  function syncActive(container, ascendingButton) {
    const nativeButtons = getNativeButtons(container);
    if (nativeMode === null) {
      const activeNative = nativeButtons.find((button) => button.classList.contains("active"));
      const value = activeNative ? nativeValue(activeNative) : null;
      nativeMode = value === null ? DEFAULT : value;
    }
    const all = enabled ? [ascendingButton, ...nativeButtons] : nativeButtons;
    for (const button of all) {
      const value = button === ascendingButton ? ASCENDING : (nativeValue(button) ?? (button === nativeButtons[0] ? DEFAULT : null));
      if (value === null) continue;
      const shouldBeActive = enabled ? value === selectedMode : value === nativeMode;
      if (button.classList.contains("active") !== shouldBeActive) button.classList.toggle("active", shouldBeActive);
    }
  }

  function triggerNativeRefresh(container) {
    const nativeButtons = getNativeButtons(container);
    let target = nativeButtons.find((button) => {
      const value = nativeValue(button);
      return value !== null && value !== nativeMode;
    });
    if (!target) target = nativeButtons.find((button) => valueOrNull(button) !== null);
    if (!target) return;
    const targetValue = nativeValue(target);
    syntheticClick = true;
    try { target.click(); } catch (_) {}
    syntheticClick = false;
    if (targetValue !== null) nativeMode = targetValue;
  }

  function valueOrNull(button) {
    const value = nativeValue(button);
    return value;
  }

  function render() {
    if (rendering) return;
    rendering = true;
    try {
      const container = document.querySelector(".comment-sort");
      if (!container) return;
      const nativeButtons = getNativeButtons(container);
      if (!enabled) {
        container.querySelectorAll(`[${BUTTON_ATTRIBUTE}]`).forEach((button) => button.remove());
        nativeButtons.forEach(restoreNativeLabel);
        document.querySelectorAll(`.${FLOOR_CLASS}`).forEach((element) => element.remove());
        syncActive(container, null);
        return;
      }

      let ascendingButton = container.querySelector(`[${BUTTON_ATTRIBUTE}]`);
      const defaultButton = nativeButtons.find((button) => nativeValue(button) === DEFAULT) || nativeButtons[0];
      let created = false;
      for (const button of nativeButtons) {
        if (nativeValue(button) === DEFAULT) {
          rememberNativeLabel(button);
          if (button.textContent !== "倒序") button.textContent = "倒序";
        }
      }
      if (!ascendingButton) {
        ascendingButton = document.createElement("li");
        ascendingButton.className = "sort-class xinsheng-sort-ascending xs-page-sort-button";
        ascendingButton.textContent = "正序";
        ascendingButton.setAttribute(BUTTON_ATTRIBUTE, "");
        ascendingButton.setAttribute("data-sensors-click", "");
        ascendingButton.setAttribute("data-detail-btn", "");
        for (const attribute of defaultButton?.attributes || []) {
          if (attribute.name.startsWith("data-v-")) ascendingButton.setAttribute(attribute.name, attribute.value);
        }
        container.insertBefore(ascendingButton, defaultButton || container.firstChild);
        created = true;
      }
      syncActive(container, ascendingButton);
      renderFloors();
      if (created && selectedMode === ASCENDING) {
        window.setTimeout(() => {
          if (!enabled) return;
          triggerNativeRefresh(container);
          render();
        }, 0);
      }
    } finally {
      rendering = false;
    }
  }

  document.addEventListener(FLOOR_EVENT, (event) => {
    try {
      const entries = JSON.parse(event.detail);
      floors.clear();
      for (const entry of entries || []) {
        if (entry?.commentId != null && entry?.floor != null) floors.set(String(entry.commentId), String(entry.floor));
      }
      renderFloors();
    } catch (_) {}
  });

  document.addEventListener("click", (event) => {
    const target = event.target?.closest?.(".sort-class");
    if (!target) return;
    const container = target.closest(".comment-sort");
    if (!container) return;
    if (target.hasAttribute(BUTTON_ATTRIBUTE)) {
      if (!enabled) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      saveMode(ASCENDING);
      syncDocumentState();
      render();
      triggerNativeRefresh(container);
      render();
      return;
    }
    const value = nativeValue(target);
    if (value === null || syntheticClick) return;
    nativeMode = value;
    saveMode(value);
    syncDocumentState();
    render();
  }, true);

  const observer = new MutationObserver(render);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class"],
  });

  window.addEventListener("hashchange", () => {
    if (!enabled) return;
    const stored = readStoredMode();
    selectedMode = stored === null ? ASCENDING : stored;
    syncDocumentState();
    render();
  });

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "sync" || !changes.pageCommentEnhance) return;
      enabled = changes.pageCommentEnhance.newValue === true;
      if (enabled) selectedMode = readStoredMode() ?? ASCENDING;
      syncDocumentState();
      render();
    });
  } catch (_) {}

  function start() {
    chrome.storage.sync.get({ pageCommentEnhance: false }, (items) => {
      if (chrome.runtime?.lastError) return;
      enabled = items?.pageCommentEnhance === true;
      if (enabled) selectedMode = readStoredMode() ?? ASCENDING;
      syncDocumentState();
      render();
    });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render, { once: true });
    else render();
  }

  start();
})();
