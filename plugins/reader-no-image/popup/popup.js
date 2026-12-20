/**
 * 无图阅读模式 —— 弹出面板
 * 阅读设置已移到阅读视图顶部工具栏，这里只负责进入 / 退出与状态提示。
 */
(function () {
  'use strict';

  /** 读取扩展界面文案，语言跟随浏览器界面语言；缺失时回退为 key */
  function t(key, substitutions) {
    try {
      if (chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
        const message = chrome.i18n.getMessage(key, substitutions);
        if (message) return message;
      }
    } catch (err) {
      /* 扩展上下文失效时忽略 */
    }
    return key;
  }

  function applyI18n() {
    try {
      const lang = chrome.i18n && chrome.i18n.getUILanguage ? chrome.i18n.getUILanguage() : '';
      if (lang) document.documentElement.lang = lang;
    } catch (err) {
      /* 忽略 */
    }
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
  }

  applyI18n();

  const DEFAULT_SETTINGS = {
    fontSize: 18,
    theme: 'light',
    width: 'normal',
    targetLang: 'zh',
    transTextColor: '#1b1b1f',
    transBgColor: '#fff3c0',
  };

  const els = {
    status: document.getElementById('status'),
    toggle: document.getElementById('toggle'),
    hint: document.getElementById('hint'),
    shortcutValue: document.getElementById('shortcut-value'),
    shortcutSettings: document.getElementById('shortcut-settings'),
  };

  let tab = null;
  let active = false;
  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let supported = false;
  let shortcutLabel = '';

  function isSupported(url) {
    return /^(https?|file):/i.test(url || '');
  }

  function setHint(text) {
    els.hint.textContent = text;
  }

  function render() {
    els.status.textContent = !supported
      ? t('popupStatusUnsupported')
      : active
        ? t('popupStatusOn')
        : t('popupStatusOff');
    els.toggle.textContent = active ? t('popupExit') : t('popupEnter');
    els.toggle.classList.toggle('is-active', active);
    els.toggle.disabled = !supported;

    if (!supported) setHint(t('popupHintUnsupported'));
    else if (!shortcutLabel) setHint(t('popupHintNoShortcut'));
    else setHint(t('popupHintShortcut', [shortcutLabel]));
  }

  async function loadSettings() {
    try {
      const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      settings = Object.assign({}, DEFAULT_SETTINGS, stored);
    } catch (err) {
      /* 使用默认值 */
    }
  }

  async function loadShortcut() {
    try {
      const commands = await chrome.commands.getAll();
      const command = commands.find((item) => item.name === 'toggle-reader');
      shortcutLabel = command && command.shortcut ? command.shortcut.replace(/\+/g, ' + ') : '';
    } catch (err) {
      shortcutLabel = '';
    }
    els.shortcutValue.textContent = shortcutLabel || t('popupShortcutUnassigned');
  }

  async function queryStatus() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs && tabs[0];
    supported = !!tab && isSupported(tab.url);

    active = false;
    if (supported && tab.id != null) {
      try {
        const res = await chrome.tabs.sendMessage(tab.id, { type: 'ifr:status' });
        active = !!(res && res.active);
      } catch (err) {
        active = false;
      }
    }
    render();
  }

  async function toggleReader() {
    if (!supported || !tab || tab.id == null) return;

    els.toggle.disabled = true;
    let result;

    try {
      result = await chrome.tabs.sendMessage(tab.id, { type: 'ifr:toggle', settings });
    } catch (err) {
      // 内容脚本尚未注入（如扩展刚安装、页面未刷新）时手动注入一次
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/reader.js'] });
        await new Promise((resolve) => setTimeout(resolve, 120));
        result = await chrome.tabs.sendMessage(tab.id, { type: 'ifr:toggle', settings });
      } catch (injectErr) {
        setHint(t('popupEnableFailed'));
        els.toggle.disabled = false;
        return;
      }
    }

    active = !!(result && result.active);
    els.toggle.disabled = false;
    render();

    if (active) {
      setTimeout(() => window.close(), 90);
    }
  }

  els.toggle.addEventListener('click', toggleReader);

  els.shortcutSettings.addEventListener('click', async () => {
    const url = 'edge://extensions/shortcuts';
    try {
      await navigator.clipboard.writeText(url);
      setHint(t('popupCopied'));
    } catch (err) {
      setHint(t('popupOpenUrl', [url]));
    }
  });

  Promise.all([loadSettings(), loadShortcut()]).then(queryStatus);
})();
