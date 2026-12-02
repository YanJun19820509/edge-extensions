/**
 * 收藏夹与私有书签 - Service Worker
 * 点击工具栏图标时直接打开侧边栏。
 */

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
  // 低版本或侧边栏能力不可用时忽略，不影响面板单独打开
});
