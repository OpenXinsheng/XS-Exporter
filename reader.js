(() => {
  "use strict";

  const STORAGE_KEY = "waterFilterConfig";
  const CONFIG_EVENT = "xs-water-filter-config";
  const LOAD_EVENT = "xs-water-filter-load-request";
  const SAVE_EVENT = "xs-water-filter-save-request";
  const SAVE_RESULT_EVENT = "xs-water-filter-save-result";
  const DEFAULT_CONFIG = Object.freeze({
    schemaVersion: 1,
    exactRules: ["m", "mark", "zzxq"],
    regexRules: [],
    ignoreCase: true,
    ignorePunctuation: true,
    autoApply: false,
  });

  function normalizeConfig(value) {
    const source = value && typeof value === "object" ? value : {};
    const cleanRules = (rules, fallback, maxLength) => Array.from(new Set((Array.isArray(rules) ? rules : fallback)
      .map((rule) => String(rule || "").trim())
      .filter(Boolean)
      .slice(0, maxLength)));
    return {
      schemaVersion: 1,
      exactRules: cleanRules(source.exactRules, DEFAULT_CONFIG.exactRules, 500),
      regexRules: cleanRules(source.regexRules, [], 100),
      ignoreCase: source.ignoreCase !== false,
      ignorePunctuation: source.ignorePunctuation !== false,
      autoApply: source.autoApply === true,
    };
  }

  function isExportedPage() {
    return document.documentElement?.dataset?.xsExported === "true" ||
      Boolean(document.querySelector('meta[name="xs-exporter-version"]'));
  }

  function ensureCarrier() {
    let carrier = document.getElementById("xs-water-filter-extension-bridge");
    if (!carrier) {
      carrier = document.createElement("script");
      carrier.id = "xs-water-filter-extension-bridge";
      carrier.type = "application/json";
      carrier.dataset.source = "extension";
      (document.head || document.documentElement).appendChild(carrier);
    }
    return carrier;
  }

  function publish(config, eventName = CONFIG_EVENT, result = "ok") {
    const carrier = ensureCarrier();
    carrier.textContent = JSON.stringify(normalizeConfig(config));
    carrier.dataset.result = result;
    document.dispatchEvent(new CustomEvent(eventName));
  }

  function loadConfig() {
    chrome.storage.local.get({ [STORAGE_KEY]: null }, (items) => {
      if (chrome.runtime.lastError) return publish(DEFAULT_CONFIG, CONFIG_EVENT, "error");
      const existed = Boolean(items?.[STORAGE_KEY]);
      const config = normalizeConfig(items?.[STORAGE_KEY] || DEFAULT_CONFIG);
      if (!existed) chrome.storage.local.set({ [STORAGE_KEY]: config }, () => void chrome.runtime.lastError);
      publish(config);
    });
  }

  function start() {
    if (!isExportedPage()) return;
    document.addEventListener(LOAD_EVENT, loadConfig);
    document.addEventListener(SAVE_EVENT, () => {
      const carrier = ensureCarrier();
      let requested = null;
      try { requested = JSON.parse(carrier.textContent || "null"); } catch (_) {}
      const config = normalizeConfig(requested);
      chrome.storage.local.set({ [STORAGE_KEY]: config }, () => {
        if (chrome.runtime.lastError) publish(config, SAVE_RESULT_EVENT, "error");
        else publish(config, SAVE_RESULT_EVENT, "ok");
      });
    });
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && changes[STORAGE_KEY]?.newValue) publish(changes[STORAGE_KEY].newValue);
    });
    loadConfig();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
