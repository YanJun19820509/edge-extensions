/**
 * 私有文件夹的加密存储层。
 * 一个密码对应一个账号：密码经 PBKDF2 派生 AES-256-GCM 密钥，链接数组整体加密后写入 chrome.storage.local。
 * 卸载扩展时 chrome.storage.local 会被清空，私有数据随之消失。
 */

const Vault = (() => {
  const ACCOUNTS_KEY = 'vault.accounts';
  const DATA_PREFIX = 'vault.data.';
  const ITERATIONS = 210000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function toBase64(bytes) {
    const array = new Uint8Array(bytes);
    let binary = '';
    for (let i = 0; i < array.length; i += 1) binary += String.fromCharCode(array[i]);
    return btoa(binary);
  }

  function fromBase64(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function deriveKey(password, salt, iterations) {
    const base = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }

  async function encrypt(key, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = encoder.encode(JSON.stringify(data));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
    return { iv: toBase64(iv), data: toBase64(cipher) };
  }

  async function decrypt(key, payload) {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(payload.iv) },
      key,
      fromBase64(payload.data),
    );
    return JSON.parse(decoder.decode(plain));
  }

  async function getAccounts() {
    const stored = await chrome.storage.local.get(ACCOUNTS_KEY);
    return Array.isArray(stored[ACCOUNTS_KEY]) ? stored[ACCOUNTS_KEY] : [];
  }

  async function saveAccounts(accounts) {
    await chrome.storage.local.set({ [ACCOUNTS_KEY]: accounts });
  }

  async function getPayload(accountId) {
    const key = DATA_PREFIX + accountId;
    const stored = await chrome.storage.local.get(key);
    return stored[key] || null;
  }

  async function savePayload(accountId, payload) {
    await chrome.storage.local.set({ [DATA_PREFIX + accountId]: payload });
  }

  // 用密码尝试解开某个账号：AES-GCM 认证失败即视作密码不匹配
  async function tryOpen(account, password) {
    const payload = await getPayload(account.id);
    if (!payload) return null;
    const key = await deriveKey(password, fromBase64(account.salt), account.iterations || ITERATIONS);
    try {
      const links = await decrypt(key, payload);
      return { key, links: Array.isArray(links) ? links : [] };
    } catch {
      return null;
    }
  }

  async function open(password) {
    const accounts = await getAccounts();
    for (const account of accounts) {
      const result = await tryOpen(account, password);
      if (result) return { account, key: result.key, links: result.links };
    }
    return null;
  }

  async function create(name, password) {
    const accounts = await getAccounts();
    for (const account of accounts) {
      if (await tryOpen(account, password)) {
        throw new Error('该密码已被其他账号使用，请换一个');
      }
    }

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(password, salt, ITERATIONS);
    const account = {
      id: crypto.randomUUID(),
      name: String(name || '').trim() || `账号 ${accounts.length + 1}`,
      salt: toBase64(salt),
      iterations: ITERATIONS,
      createdAt: Date.now(),
    };

    // 先落一条空数据，后续解锁即可通过解密成功与否校验密码
    await savePayload(account.id, await encrypt(key, []));
    await saveAccounts([...accounts, account]);
    return { account, key, links: [] };
  }

  async function save(account, key, links) {
    await savePayload(account.id, await encrypt(key, links));
  }

  return { getAccounts, open, create, save };
})();
