/**
 * 无图阅读模式 —— 弹出面板
 * 阅读设置已移到阅读视图顶部工具栏，这里只负责进入 / 退出与状态提示。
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
    els.status.textContent = !supported ? '当前页面不支持阅读模式' : active ? '已开启 · 当前页面为无图阅读视图' : '未开启';
    els.toggle.textContent = active ? '退出无图阅读模式' : '进入无图阅读模式';
    els.toggle.classList.toggle('is-active', active);
    els.toggle.disabled = !supported;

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

  els.shortcutSettings.addEventListener('click', async () => {
    const url = 'edge://extensions/shortcuts';
    try {
      await navigator.clipboard.writeText(url);
      setHint('已复制地址，粘贴到地址栏打开设置');
    } catch (err) {
      setHint('请在地址栏打开 ' + url);
    }
  });

  Promise.all([loadSettings(), loadShortcut()]).then(queryStatus);
})();
