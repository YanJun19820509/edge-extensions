/**
 * 无图阅读模式 —— Service Worker
 * 主要处理快捷键 Alt+R 的切换请求。
 */

async function toggleInTab(tab) {
  if (!tab || tab.id == null) return;

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'ifr:toggle' });
    return;
  } catch (err) {
    /* 内容脚本未就绪，尝试手动注入 */
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content/reader.js'],
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    await chrome.tabs.sendMessage(tab.id, { type: 'ifr:toggle' });
  } catch (err) {
    console.warn('[无图阅读模式] 当前页面无法启用：', err && err.message ? err.message : err);
  }
}

chrome.action.onClicked.addListener((tab) => {
  toggleInTab(tab);
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-reader') return;

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    await toggleInTab(tabs && tabs[0]);
  } catch (err) {
    console.warn('[无图阅读模式] 快捷键处理失败：', err);
  }
});
