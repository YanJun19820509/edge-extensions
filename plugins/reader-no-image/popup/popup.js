/**
 * 无图阅读模式 —— 弹出面板
 */
(function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    fontSize: 18,
    theme: 'light',
    width: 'normal',
    targetLang: 'zh',
    transTextColor: '#1b1b1f',
    transBgColor: '#fff3c0',
  };
  const FONT_MIN = 14;
  const FONT_MAX = 30;

  const els = {
    status: document.getElementById('status'),
    toggle: document.getElementById('toggle'),
    hint: document.getElementById('hint'),
    settings: document.getElementById('settings'),
    fontValue: document.getElementById('font-value'),
    fontDec: document.getElementById('font-dec'),
    fontInc: document.getElementById('font-inc'),
    themes: document.getElementById('themes'),
    widths: document.getElementById('widths'),
    targetLang: document.getElementById('target-lang'),
    transTextColor: document.getElementById('trans-text-color'),
    transBgColor: document.getElementById('trans-bg-color'),
    shortcutValue: document.getElementById('shortcut-value'),
    shortcutSettings: document.getElementById('shortcut-settings'),
  };

  let tab = null;
  let active = false;
  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let supported = false;
  let shortcutLabel = '';
  let isOptionsPage = false;

  function isSupported(url) {
    return /^(https?|file):/i.test(url || '');
  }

  function setHint(text) {
    els.hint.textContent = text;
  }

  function render() {
    els.fontValue.textContent = String(settings.fontSize);
    els.fontDec.disabled = settings.fontSize <= FONT_MIN;
    els.fontInc.disabled = settings.fontSize >= FONT_MAX;

    els.themes.querySelectorAll('[data-theme]').forEach((btn) => {
      btn.classList.toggle('is-on', btn.dataset.theme === settings.theme);
    });
    els.widths.querySelectorAll('[data-width]').forEach((btn) => {
      btn.classList.toggle('is-on', btn.dataset.width === settings.width);
    });

    els.targetLang.value = settings.targetLang;
    els.transTextColor.value = settings.transTextColor;
    els.transBgColor.value = settings.transBgColor;

    // 作为「选项」页打开时只展示设置，不显示切换按钮
    if (isOptionsPage) {
      els.status.textContent = '阅读设置';
      els.toggle.classList.add('is-hidden');
      els.settings.classList.remove('is-hidden');
      if (shortcutLabel) setHint('左键点击图标直接切换 · 快捷键：' + shortcutLabel);
      else setHint('左键点击图标直接切换 · 快捷键未分配，可点“设置”');
      return;
    }

    els.status.textContent = !supported ? '当前页面不支持阅读模式' : active ? '已开启 · 当前页面为无图阅读视图' : '未开启';
    els.toggle.classList.remove('is-hidden');
    els.toggle.textContent = active ? '退出无图阅读模式' : '进入无图阅读模式';
    els.toggle.classList.toggle('is-active', active);
    els.toggle.disabled = !supported;
    els.settings.classList.toggle('is-hidden', !supported);

    if (!supported) setHint('浏览器内部页面、扩展商店等页面无法使用');
    else if (!shortcutLabel) setHint('快捷键未分配，请点“设置”重新绑定');
    else setHint('快捷键：' + shortcutLabel);
  }

  async function loadSettings() {
    try {
      const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      settings = Object.assign({}, DEFAULT_SETTINGS, stored);
    } catch (err) {
      /* 使用默认值 */
    }
  }

  async function saveSettings() {
    try {
      await chrome.storage.sync.set({
        fontSize: settings.fontSize,
        theme: settings.theme,
        width: settings.width,
        targetLang: settings.targetLang,
        transTextColor: settings.transTextColor,
        transBgColor: settings.transBgColor,
      });
    } catch (err) {
      /* 忽略 */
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
    els.shortcutValue.textContent = shortcutLabel || '未分配';
  }

  async function pushSettings() {
    if (!active || !tab || tab.id == null) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'ifr:settings', settings });
    } catch (err) {
      /* 内容脚本可能已失效 */
    }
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
    if (isOptionsPage || !supported || !tab || tab.id == null) return;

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
        setHint('无法在此页面启用阅读模式');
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

  els.fontDec.addEventListener('click', () => {
    settings.fontSize = Math.max(FONT_MIN, settings.fontSize - 2);
    render();
    saveSettings();
    pushSettings();
  });

  els.fontInc.addEventListener('click', () => {
    settings.fontSize = Math.min(FONT_MAX, settings.fontSize + 2);
    render();
    saveSettings();
    pushSettings();
  });

  els.themes.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-theme]');
    if (!btn) return;
    settings.theme = btn.dataset.theme;
    render();
    saveSettings();
    pushSettings();
  });

  els.widths.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-width]');
    if (!btn) return;
    settings.width = btn.dataset.width;
    render();
    saveSettings();
    pushSettings();
  });

  els.targetLang.addEventListener('change', () => {
    settings.targetLang = els.targetLang.value;
    saveSettings();
    pushSettings();
  });

  els.transTextColor.addEventListener('change', () => {
    settings.transTextColor = els.transTextColor.value;
    saveSettings();
    pushSettings();
  });

  els.transBgColor.addEventListener('change', () => {
    settings.transBgColor = els.transBgColor.value;
    saveSettings();
    pushSettings();
  });

  els.shortcutSettings.addEventListener('click', async () => {
    const url = 'edge://extensions/shortcuts';
    try {
      await navigator.clipboard.writeText(url);
      setHint('已复制地址，粘贴到地址栏打开设置');
    } catch (err) {
      setHint('请在地址栏打开 ' + url);
    }
  });

  function detectOptionsPage() {
    return new Promise((resolve) => {
      try {
        chrome.tabs.getCurrent((current) => resolve(!!current));
      } catch (err) {
        resolve(false);
      }
    });
  }

  Promise.all([
    loadSettings(),
    loadShortcut(),
    detectOptionsPage().then((value) => {
      isOptionsPage = value;
    }),
  ]).then(() => {
    if (isOptionsPage) render();
    else queryStatus();
  });
})();
