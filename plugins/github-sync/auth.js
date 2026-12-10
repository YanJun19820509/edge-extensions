// 授权页：设备授权、token 持久化、当前账号与 token 状态
(function () {
  'use strict';

  const API = 'https://api.github.com';
  const STORAGE_KEYS = ['clientId', 'token'];
  // 内置 OAuth App 的 Client ID（公开值，不是密钥）；高级设置里可覆盖
  const DEFAULT_CLIENT_ID = 'Ov23lie18E979TX70gwg';

  const el = {
    clientId: document.getElementById('clientId'),
    advancedSettings: document.getElementById('advancedSettings'),
    btnAuthorize: document.getElementById('btnAuthorize'),
    btnClear: document.getElementById('btnClear'),
    deviceSection: document.getElementById('deviceSection'),
    userCode: document.getElementById('userCode'),
    verificationLink: document.getElementById('verificationLink'),
    deviceHint: document.getElementById('deviceHint'),
    account: document.getElementById('account'),
    tokenState: document.getElementById('tokenState'),
    linkState: document.getElementById('linkState'),
    status: document.getElementById('status'),
    log: document.getElementById('log'),
  };

  const LINK_STATE_TEXT = {
    connecting: '连接中',
    connected: '已连接',
    pair_rejected: '配对被拒绝',
    offline: '未连接（重试中）',
  };

  let token = '';
  let poller = null;

  function log(msg) {
    const time = new Date().toLocaleTimeString();
    el.log.textContent += '[' + time + '] ' + msg + '\n';
    el.log.scrollTop = el.log.scrollHeight;
  }

  function setStatus(text) {
    el.status.textContent = text;
  }

  // 只暴露尾 4 位，页面与日志中不出现完整 token
  function maskedToken(value) {
    return value ? '尾号 ' + value.slice(-4) : '';
  }

  function showDeviceCode(device) {
    el.userCode.textContent = device.user_code;
    const entry = device.verification_uri_complete || device.verification_uri;
    el.verificationLink.href = entry;
    const minutes = Math.max(1, Math.round((Number(device.expires_in) || 900) / 60));
    el.deviceHint.textContent = '设备码约 ' + minutes + ' 分钟内有效。';
    el.deviceSection.hidden = false;
  }

  function hideDeviceCode() {
    el.deviceSection.hidden = true;
    el.userCode.textContent = '-';
    el.verificationLink.href = '#';
    el.deviceHint.textContent = '';
  }

  function renderLoggedOut() {
    el.account.textContent = '未登录';
    el.tokenState.textContent = '未保存';
  }

  function renderTokenSaved(stateText) {
    el.tokenState.textContent = stateText;
  }

  async function refreshAccount() {
    if (!token) return;
    const current = token;
    try {
      const res = await fetch(API + '/user', {
        headers: {
          Authorization: 'Bearer ' + current,
          Accept: 'application/vnd.github+json',
        },
      });
      let data = {};
      try {
        data = await res.json();
      } catch (e) {
        data = {};
      }

      // 等待响应期间 token 可能已被清除或替换，此时不再回写页面
      if (token !== current) return;

      if (res.ok && data.login) {
        el.account.textContent = '@' + data.login;
        renderTokenSaved('有效（' + maskedToken(token) + '）');
        return;
      }
      if (res.status === 401) {
        el.account.textContent = '未登录';
        renderTokenSaved('已失效（' + maskedToken(token) + '）');
        setStatus('token 已失效，请重新发起设备授权。');
        return;
      }
      setStatus('账号信息获取失败（HTTP ' + res.status + '），稍后可重试。');
    } catch (e) {
      if (token !== current) return;
      setStatus('账号信息获取失败：' + e.message);
    }
  }

  function stopPoller() {
    if (poller) {
      poller.stop();
      poller = null;
    }
  }

  function setBusy(busy) {
    el.btnAuthorize.disabled = busy;
    el.btnAuthorize.textContent = busy ? '授权进行中…' : '开始设备授权';
  }

  function failAuth(code, message) {
    log('授权失败 [' + code + '] ' + message);
    setStatus(message);
    hideDeviceCode();
    setBusy(false);
  }

  async function startAuthorization() {
    const clientId = el.clientId.value.trim() || DEFAULT_CLIENT_ID;

    // 只持久化自定义 Client ID；用内置值时清掉旧覆盖，避免内置 ID 更新后仍走旧值
    if (clientId === DEFAULT_CLIENT_ID) {
      await chrome.storage.local.remove('clientId');
    } else {
      await chrome.storage.local.set({ clientId });
    }
    stopPoller();
    setBusy(true);
    setStatus('正在申请设备码…');
    log('使用' + (clientId === DEFAULT_CLIENT_ID ? '内置' : '自定义') + ' Client ID 发起设备授权');

    let device;
    try {
      device = await window.GitHubDeviceFlow.requestDeviceCode(clientId);
    } catch (err) {
      failAuth(err.code || 'unknown', err.message);
      return;
    }

    showDeviceCode(device);
    setStatus('请打开授权页面，输入设备码并确认授权。');
    log('设备码已生成，等待确认（设备码在页面可见，不写入日志）');

    poller = window.GitHubDeviceFlow.pollForToken({
      clientId: clientId,
      deviceCode: device.device_code,
      interval: device.interval,
      expiresIn: device.expires_in,
      onPending: function (intervalSec) {
        setStatus('等待你在 GitHub 上确认授权（每 ' + intervalSec + ' 秒检查一次）。');
      },
      onSlowDown: function (intervalSec) {
        log('收到 slow_down，下一轮轮询间隔调整为 ' + intervalSec + ' 秒');
        setStatus('服务端要求降速，下一次检查延后到 ' + intervalSec + ' 秒后。');
      },
      onToken: async function (data) {
        poller = null;
        token = data.access_token;
        await chrome.storage.local.set({ token: token });
        hideDeviceCode();
        setBusy(false);
        renderTokenSaved('已保存（' + maskedToken(token) + '），正在确认账号…');
        setStatus('授权成功，token 已保存。');
        log('授权成功，token 已保存（' + maskedToken(token) + '）');
        await refreshAccount();
      },
      onError: function (err) {
        poller = null;
        failAuth(err.code || 'unknown', err.message);
      },
    });
  }

  async function clearToken() {
    stopPoller();
    token = '';
    await chrome.storage.local.remove('token');
    renderLoggedOut();
    hideDeviceCode();
    setBusy(false);
    setStatus('已清除 token，当前为未登录状态。');
    log('已清除本机保存的 token');
  }

  function renderLinkStatus(status) {
    if (!status) {
      el.linkState.textContent = '未连接';
      return;
    }
    const base = LINK_STATE_TEXT[status.state] || status.state;
    el.linkState.textContent = status.detail ? base + '：' + status.detail : base;
  }

  async function initLink() {
    const stored = await chrome.storage.local.get('linkStatus');
    // 打开页面时唤醒 service worker 重连，避免 worker 休眠后连接长期缺席
    chrome.runtime.sendMessage({ type: 'link:reconnect' });
    renderLinkStatus(stored.linkStatus);
  }

  async function init() {
    const stored = await chrome.storage.local.get(STORAGE_KEYS);
    // 只有存在自定义 Client ID 时才展开高级设置，默认走内置 ID
    if (stored.clientId && stored.clientId !== DEFAULT_CLIENT_ID) {
      el.clientId.value = stored.clientId;
      el.advancedSettings.open = true;
    }

    if (!stored.token) {
      renderLoggedOut();
      setStatus('未登录，点击「开始设备授权」即可登录。');
      return;
    }

    token = stored.token;
    renderTokenSaved('已保存（' + maskedToken(token) + '），正在确认账号…');
    setStatus('已加载本机保存的 token。');
    await refreshAccount();
  }

  el.btnAuthorize.addEventListener('click', startAuthorization);
  el.btnClear.addEventListener('click', clearToken);
  window.addEventListener('pagehide', stopPoller);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.linkStatus) {
      renderLinkStatus(changes.linkStatus.newValue);
    }
  });

  initLink();
  init();
})();
