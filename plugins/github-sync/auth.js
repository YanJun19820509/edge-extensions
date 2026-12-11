// 授权页：设备授权、token 持久化、当前账号与 token 状态
(function () {
  'use strict';

  const API = 'https://api.github.com';
  const STORAGE_KEYS = ['clientId', 'token'];
  // 状态检查间隔：每 5 秒判断一次 token 有效性与本地 MCP 连接状态
  const HEALTH_INTERVAL_MS = 5000;
  // 连接快照超过该时长未刷新，判定 worker 心跳已停（保活间隔 20 秒，容忍两次丢失）
  const STALE_MS = 45000;
  // 日志区最多保留的行数，避免心跳日志无限堆积
  const MAX_LOG_LINES = 200;
  // 内置 OAuth App 的 Client ID（公开值，不是密钥）；高级设置里可覆盖
  const DEFAULT_CLIENT_ID = 'Ov23lie18E979TX70gwg';

  const el = {
    clientId: document.getElementById('clientId'),
    advancedSettings: document.getElementById('advancedSettings'),
    btnAuthorize: document.getElementById('btnAuthorize'),
    btnClear: document.getElementById('btnClear'),
    deviceSection: document.getElementById('deviceSection'),
    userCode: document.getElementById('userCode'),
    btnCopyCode: document.getElementById('btnCopyCode'),
    verificationLink: document.getElementById('verificationLink'),
    deviceHint: document.getElementById('deviceHint'),
    account: document.getElementById('account'),
    tokenState: document.getElementById('tokenState'),
    linkState: document.getElementById('linkState'),
    btnReconnect: document.getElementById('btnReconnect'),
    status: document.getElementById('status'),
    log: document.getElementById('log'),
    btnClearLog: document.getElementById('btnClearLog'),
  };

  const LINK_STATE_TEXT = {
    connecting: '连接中',
    connected: '已连接',
    pair_rejected: '配对被拒绝',
    offline: '未连接（重试中）',
  };

  let token = '';
  let poller = null;
  let healthTimer = null;
  let healthBusy = false;
  // 连接阶段：null = 本次打开页面后尚未连上，connected = 已连接，disconnected = 从已连接掉线
  let linkPhase = null;
  let lastTokenText = null;
  let staleWarned = false;

  function log(msg) {
    const time = new Date().toLocaleTimeString();
    el.log.textContent += '[' + time + '] ' + msg + '\n';
    const lines = el.log.textContent.split('\n');
    if (lines.length > MAX_LOG_LINES) {
      el.log.textContent = lines.slice(-MAX_LOG_LINES).join('\n');
    }
    el.log.scrollTop = el.log.scrollHeight;
  }

  // 只清空已经显示的内容，不影响之后追加的日志
  function clearLog() {
    el.log.textContent = '';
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

  async function copyDeviceCode() {
    const code = el.userCode.textContent.trim();
    if (!code || code === '-') return;
    try {
      await navigator.clipboard.writeText(code);
      el.btnCopyCode.textContent = '已复制';
      log('设备码已复制到剪贴板');
      setTimeout(() => {
        el.btnCopyCode.textContent = '复制';
      }, 1500);
    } catch (err) {
      log('复制设备码失败：' + err.message);
      setStatus('复制失败，请手动选择设备码复制。');
    }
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
    if (!status || !status.state) {
      el.linkState.textContent = '未连接';
      noteLinkState('unknown', '');
      return;
    }
    const base = LINK_STATE_TEXT[status.state] || status.state;
    el.linkState.textContent = status.detail ? base + '：' + status.detail : base;
    noteLinkState(status.state, status.detail || '');
  }

  // 连接日志只记录三种跃迁：首次连接成功、连接断开、重新连接成功。
  // 心跳刷新与 5 秒巡检会反复推送同一个状态，状态没有改变时一律不重复输出。
  function noteLinkState(state, detail) {
    // connecting 是瞬时状态，不写日志，也不影响已记录的连接阶段
    if (state === 'connecting') return;

    if (state === 'connected') {
      if (linkPhase === 'connected') return;
      const firstTime = linkPhase === null;
      linkPhase = 'connected';
      log(firstTime ? '本地 MCP 连接成功' : '本地 MCP 重新连接成功');
      return;
    }

    // offline / pair_rejected / unknown：只有从已连接掉线时才记录，避免启动阶段反复重试刷屏
    if (linkPhase !== 'connected') return;
    linkPhase = 'disconnected';
    log('本地 MCP 连接断开' + (detail ? '：' + detail : ''));
  }

  async function reconnectLink() {
    el.btnReconnect.disabled = true;
    el.btnReconnect.textContent = '连接中…';
    log('手动触发本地 MCP 重连');
    try {
      await chrome.runtime.sendMessage({ type: 'link:reconnect' });
    } catch (err) {
      log('重连请求失败：' + err.message);
    } finally {
      el.btnReconnect.disabled = false;
      el.btnReconnect.textContent = '重新连接';
    }
  }

  async function initLink() {
    const stored = await chrome.storage.local.get('linkStatus');
    // 打开页面时唤醒 service worker 重连，避免 worker 休眠后连接长期缺席
    chrome.runtime.sendMessage({ type: 'link:reconnect' });
    renderLinkStatus(stored.linkStatus);
  }

  // 只判断 token 是否还有效：/rate_limit 不计入速率配额，且 token 失效时 GitHub 返回 401
  async function probeToken() {
    if (!token) return '未授权（本机无 token）';
    const current = token;
    try {
      const res = await fetch(API + '/rate_limit', {
        headers: {
          Authorization: 'Bearer ' + current,
          Accept: 'application/vnd.github+json',
        },
      });
      if (token !== current) return '已变更，跳过本次结果';
      if (res.ok) return '有效（' + maskedToken(current) + '）';
      if (res.status === 401) return '已失效（' + maskedToken(current) + '）';
      return '检查失败（HTTP ' + res.status + '）';
    } catch (err) {
      if (token !== current) return '已变更，跳过本次结果';
      return '不可达（' + err.message + '）';
    }
  }

  // 向 service worker 主动探活：消息会唤醒休眠的 worker，唤醒后其顶层代码会自动重连
  async function probeLink() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'link:status' });
      if (!response || response.ok !== true) return { ok: false, error: '返回格式异常' };
      let status;
      if (response.connected) {
        status = { state: 'connected', detail: '已与本地 MCP 进程配对' };
      } else if (response.readyState === 0 || response.readyState === 1) {
        status = { state: 'connecting', detail: 'socket readyState ' + response.readyState };
      } else {
        status = { state: 'offline', detail: 'socket readyState ' + response.readyState };
      }
      return { ok: true, status: status };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  // 快照长期不刷新说明 worker 的心跳已停，多半被浏览器休眠
  async function warnIfStatusStale() {
    const stored = await chrome.storage.local.get('linkStatus');
    const status = stored.linkStatus;
    const stale = status && status.state === 'connected' && status.at && Date.now() - status.at > STALE_MS;
    if (!stale) {
      staleWarned = false;
      return;
    }
    if (staleWarned) return;
    staleWarned = true;
    log('警告：连接状态快照已 ' + Math.round((Date.now() - status.at) / 1000) + ' 秒未刷新，service worker 可能已休眠');
  }

  async function reportHealth() {
    if (healthBusy) return;
    healthBusy = true;
    try {
      const live = await probeLink();
      if (live.ok) {
        // 连接状态由 renderLinkStatus 去重后写日志
        renderLinkStatus(live.status);
      } else {
        noteLinkState('offline', '本地 MCP 无响应（' + live.error + '）');
      }
      // token 状态同样只在变化时输出，避免每 5 秒重复一行
      const tokenText = await probeToken();
      if (tokenText !== lastTokenText) {
        lastTokenText = tokenText;
        log('GitHub token 状态：' + tokenText);
      }
      await warnIfStatusStale();
    } finally {
      healthBusy = false;
    }
  }

  function startHealthCheck() {
    if (healthTimer) return;
    reportHealth();
    healthTimer = setInterval(reportHealth, HEALTH_INTERVAL_MS);
  }

  function stopHealthCheck() {
    if (!healthTimer) return;
    clearInterval(healthTimer);
    healthTimer = null;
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
  el.btnCopyCode.addEventListener('click', copyDeviceCode);
  el.btnReconnect.addEventListener('click', reconnectLink);
  el.btnClearLog.addEventListener('click', clearLog);
  window.addEventListener('pagehide', stopPoller);
  window.addEventListener('pagehide', stopHealthCheck);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.linkStatus) {
      renderLinkStatus(changes.linkStatus.newValue);
    }
  });

  // 同步由 service worker 执行，成功产生远端提交后通知页面追加一条日志
  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== 'sync:success') return;
    const count = typeof message.fileCount === 'number' ? '，' + message.fileCount + ' 个文件' : '';
    log(
      '同步成功：' +
        message.owner +
        '/' +
        message.repo +
        '@' +
        message.branch +
        '，提交 ' +
        message.commitSha +
        count
    );
  });

  initLink();
  // 等 init 读完本机 token 再开始检查，避免首帧误报"未授权"
  init().finally(startHealthCheck);
})();
