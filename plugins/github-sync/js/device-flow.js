// GitHub 设备授权：申请设备码 + 轮询换取 token
// 轮询使用链式 setTimeout，收到 slow_down 时下一轮真正延后，而不是按固定间隔硬轮询
(function () {
  'use strict';

  const DEVICE_CODE_URL = 'https://github.com/login/device/code';
  const TOKEN_URL = 'https://github.com/login/oauth/access_token';
  const SCOPE = 'repo';
  const MIN_INTERVAL_SEC = 5;
  const SLOW_DOWN_STEP_SEC = 5;

  const ERROR_HINTS = {
    expired_token: '设备码已过期，请重新发起设备授权。',
    access_denied: '你在 GitHub 上拒绝了授权，请重新发起并点击 Authorize。',
    device_flow_disabled: '这个 OAuth App 未启用 Device Flow，请在 OAuth App 设置中开启后重试。',
    incorrect_client_credentials: 'Client ID 无效，请检查高级设置中的 Client ID（内置 ID 失效时需换成自己注册的 OAuth App）。',
    network: '网络请求失败，请检查网络或稍后重试。',
  };

  function hintFor(code) {
    return ERROR_HINTS[code] || '授权失败：' + (code || 'unknown');
  }

  async function readJson(res) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (e) {
      return { raw: text };
    }
  }

  async function postForm(url, params) {
    return fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(params).toString(),
    });
  }

  /** 申请设备码；失败时抛出带 code 的 Error，code 用于区分失败原因 */
  async function requestDeviceCode(clientId) {
    let res;
    try {
      res = await postForm(DEVICE_CODE_URL, { client_id: clientId, scope: SCOPE });
    } catch (e) {
      throw makeError('network', e.message);
    }

    const data = await readJson(res);
    if (!res.ok || data.error) {
      throw makeError(data.error || 'unknown', data.error_description || 'HTTP ' + res.status);
    }
    return data;
  }

  function makeError(code, detail) {
    const err = new Error(hintFor(code) + (detail ? '（' + detail + '）' : ''));
    err.code = code;
    return err;
  }

  /**
   * 轮询换取 token。
   * 返回 { stop }，调用 stop 可中止后续轮询。
   */
  function pollForToken(options) {
    const {
      clientId,
      deviceCode,
      interval,
      expiresIn,
      onPending,
      onSlowDown,
      onToken,
      onError,
    } = options;

    let step = Math.max(Number(interval) || MIN_INTERVAL_SEC, MIN_INTERVAL_SEC);
    const deadline = Date.now() + (Number(expiresIn) || 900) * 1000;
    let timer = null;
    let stopped = false;

    function stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }

    function schedule() {
      if (stopped) return;
      timer = setTimeout(tick, step * 1000);
    }

    async function tick() {
      if (Date.now() > deadline) {
        stop();
        onError(makeError('expired_token'));
        return;
      }

      let res;
      let data;
      try {
        res = await postForm(TOKEN_URL, {
          client_id: clientId,
          device_code: deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        });
        data = await readJson(res);
      } catch (e) {
        stop();
        onError(makeError('network', e.message));
        return;
      }

      if (data.access_token) {
        stop();
        onToken(data);
        return;
      }

      if (data.error === 'authorization_pending') {
        onPending(step);
        schedule();
        return;
      }

      // 服务端要求降速：把间隔加上去再调度，下一轮实际延后
      if (data.error === 'slow_down') {
        step += SLOW_DOWN_STEP_SEC;
        onSlowDown(step);
        schedule();
        return;
      }

      stop();
      onError(makeError(data.error || 'unknown', data.error_description || 'HTTP ' + res.status));
    }

    schedule();
    return { stop };
  }

  window.GitHubDeviceFlow = { requestDeviceCode, pollForToken };
})();
