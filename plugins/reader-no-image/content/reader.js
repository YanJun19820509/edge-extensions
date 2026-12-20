/**
 * 无图阅读模式 —— 内容脚本
 *
 * 负责：
 * 1. 从当前页面中提取正文（类 Readability 的轻量评分算法）
 * 2. 移除图片、视频、SVG、iframe、Canvas 及背景图等媒体元素
 * 3. 在 Shadow DOM 中渲染沉浸式阅读视图，隔离页面自身样式
 */
(function () {
  'use strict';

  const runtimeId = (chrome.runtime && chrome.runtime.id) || '';
  if (window.__IFR_LOADED__ && window.__IFR_RUNTIME_ID__ === runtimeId) return;
  window.__IFR_LOADED__ = true;
  window.__IFR_RUNTIME_ID__ = runtimeId;

  // 清理扩展重载后残留的旧阅读视图
  document.querySelectorAll('#ifr-reader-host').forEach((el) => el.remove());

  const HOST_ID = 'ifr-reader-host';
  const PROGRESS_HOST_ID = 'ifr-progress-host';
  /** 处理中界面至少显示 1 秒，避免正文提取很快时遮罩一闪而过 */
  const MIN_PROGRESS_MS = 1000;
  const DEFAULT_SETTINGS = {
    fontSize: 18,
    theme: 'light',
    width: 'normal',
    targetLang: 'zh',
    transTextColor: '#1b1b1f',
    transBgColor: '#fff3c0',
    speechVoice: '',
    showBlockPlay: true,
  };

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

  const THEMES = ['light', 'sepia', 'dark'];
  const THEME_LABELS = { light: t('themeLight'), sepia: t('themeSepia'), dark: t('themeDark') };
  const FONT_MIN = 14;
  const FONT_MAX = 30;
  const WIDTH_MAP = { normal: '720px', wide: '960px' };
  const SPEECH_LANG_MAP = {
    zh: 'zh-CN',
    en: 'en-US',
    ja: 'ja-JP',
    ko: 'ko-KR',
    fr: 'fr-FR',
    de: 'de-DE',
    es: 'es-ES',
    ru: 'ru-RU',
    pt: 'pt-PT',
    it: 'it-IT',
    ar: 'ar-SA',
    hi: 'hi-IN',
    th: 'th-TH',
    vi: 'vi-VN',
    id: 'id-ID',
    tr: 'tr-TR',
    nl: 'nl-NL',
    pl: 'pl-PL',
    uk: 'uk-UA',
  };
  // 朗读图标：扬声器 + 声波
  const SPEAK_ICON =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11 5 6 9H2v6h4l5 4V5z"/>' +
    '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>' +
    '<path d="M18.36 5.64a9 9 0 0 1 0 12.73"/>' +
    '</svg>';
  // 段落朗读按钮图标：喇叭 + 声波
  const PLAY_ICON =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11 5 6 9H2v6h4l5 4V5z"/>' +
    '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>' +
    '</svg>';

  // 阅读视图按钮图标（统一 16px 线性图标，文本信息放在 title / aria-label 中）
  const ICON_CLOSE =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 6l12 12M18 6l-12 12"/>' +
    '</svg>';
  const ICON_MORE =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 9l6 6 6-6"/>' +
    '</svg>';
  const ICON_FONT_DEC =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 19 8 5l5 14"/><path d="M5 14h6"/><path d="M15 9h6"/>' +
    '</svg>';
  const ICON_FONT_INC =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 19 8 5l5 14"/><path d="M5 14h6"/><path d="M15 9h6"/><path d="M18 6v6"/>' +
    '</svg>';
  const ICON_FONT_RESET =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 19 8 5l5 14"/><path d="M5 14h6"/><path d="M20 12a4 4 0 1 0-1.17 2.83"/><path d="M20 8v4h-4"/>' +
    '</svg>';
  const ICON_THEME_LIGHT =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>' +
    '</svg>';
  const ICON_THEME_SEPIA =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>' +
    '</svg>';
  const ICON_THEME_DARK =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>' +
    '</svg>';
  const THEME_ICONS = { light: ICON_THEME_LIGHT, sepia: ICON_THEME_SEPIA, dark: ICON_THEME_DARK };
  const ICON_WIDTH =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 12h18M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>' +
    '</svg>';
  const ICON_TRANSLATE =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>' +
    '</svg>';
  const ICON_SHOW_ORIGINAL =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>' +
    '</svg>';
  const ICON_SPINNER =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3a9 9 0 1 0 9 9"/>' +
    '</svg>';
  const ICON_DOWNLOAD =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 4v10M8 10l4 4 4-4M5 20h14"/>' +
    '</svg>';
  const ICON_WARNING =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 4 2.5 20h19z"/><path d="M12 10v4M12 17h.01"/>' +
    '</svg>';
  const ICON_BLOCK_PLAY =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9"/>' +
    '<path d="M10.5 8.5 7.5 11H5.5v2h2l3 2.5z" fill="currentColor" stroke="none"/>' +
    '<path d="M13.5 10a3 3 0 0 1 0 4"/>' +
    '</svg>';

  // 顶部「▾」展开区可选的目标语言：[语言代码, 文案 key]
  const TARGET_LANGS = [
    ['zh', 'langZh'],
    ['en', 'langEn'],
    ['ja', 'langJa'],
    ['ko', 'langKo'],
    ['fr', 'langFr'],
    ['de', 'langDe'],
    ['es', 'langEs'],
    ['ru', 'langRu'],
    ['pt', 'langPt'],
    ['it', 'langIt'],
    ['ar', 'langAr'],
    ['hi', 'langHi'],
    ['th', 'langTh'],
    ['vi', 'langVi'],
    ['id', 'langId'],
    ['tr', 'langTr'],
    ['nl', 'langNl'],
    ['pl', 'langPl'],
    ['uk', 'langUk'],
  ];

  // 手机版 Edge 没有 Esc 键，退出相关文案不再提示 Esc
  const IS_TOUCH_ONLY = (() => {
    try {
      return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    } catch (err) {
      return false;
    }
  })();

  // 翻译以「块级元素」为单位收集文本，避免嵌套块重复翻译
  const TRANS_BLOCK_SELECTOR =
    'p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dd, dt, figcaption';
  const TRANS_SKIP_TAGS = new Set(['PRE', 'CODE', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA']);
  const TRANS_CONCURRENCY = 3;
  const COLOR_RE = /^#[0-9a-f]{6}$/i;
  // 中文站点常用康熙部首等符号做装饰/图标，翻译模型会把它原样带进译文
  const CJK_DECORATION_RE = /[\u2e80-\u2eff\u2f00-\u2fdf\ufe30-\ufe4f\ufffd]/g;
  const CONTROL_CHAR_RE =
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
  const LATIN_TARGET_LANGS = new Set([
    'en',
    'fr',
    'de',
    'es',
    'pt',
    'it',
    'nl',
    'pl',
    'tr',
    'id',
    'vi',
  ]);

  const NOISE_RE =
    /(^|[\s_-])(nav|navbar|menu|sidebar|side|footer|header|comment|comments|share|social|related|recommend|ads?|adv|advert|banner|promo|cookie|popup|modal|subscribe|newsletter|breadcrumb|pagination|pager|toolbar|topbar|masthead|logo|search|login|signin|signup|download|qrcode)([\s_-]|$)/i;

  const DROP_SELECTOR = [
    'script',
    'style',
    'noscript',
    'template',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'video',
    'audio',
    'canvas',
    'svg',
    'img',
    'picture',
    'source',
    'track',
    'map',
    'area',
    'form',
    'button',
    'input',
    'select',
    'textarea',
    'option',
    'nav',
    'aside',
    'footer',
    'dialog',
    'link',
    'meta',
    'base',
    '[role="navigation"]',
    '[role="banner"]',
    '[role="complementary"]',
    '[role="search"]',
    '[aria-hidden="true"]',
  ].join(',');

  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let active = false;
  let opening = false;
  let lastToggleAt = 0;
  let hostEl = null;
  let shadowRoot = null;
  let progressEl = null;
  let keyHandler = null;
  let savedBodyOverflow = '';
  let savedHtmlOverflow = '';

  let currentArticleHtml = '';
  let currentArticleTitle = '';
  let translationActive = false;
  let translationBusy = false;
  let translationJob = 0;
  let translator = null;
  let translatedTargetLang = '';
  const translationCache = new Map();

  let speechActive = false;
  let speechSession = 0;
  let speechBlockIndex = -1;
  let cachedSelectionText = '';
  let keepSelectionCacheUntil = 0;

  try {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
      if (stored) settings = Object.assign({}, DEFAULT_SETTINGS, stored);
    });

    // 其他标签页或工具栏修改设置后同步到已打开的阅读视图
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      let changed = false;
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (changes[key] && changes[key].newValue !== undefined) {
          settings[key] = changes[key].newValue;
          changed = true;
        }
      }
      if (!changed) return;
      applyVisualSettings();
      if (translationActive && normalizeLang(settings.targetLang) !== translatedTargetLang) {
        restoreOriginalContent();
        startTranslation();
      }
    });
  } catch (err) {
    /* 扩展上下文失效时忽略 */
  }

  /* ------------------------------------------------------------------ */
  /* 正文提取                                                            */
  /* ------------------------------------------------------------------ */

  // 深层克隆时直接丢弃的标签（含图片、视频、播放器等媒体与交互控件）
  const DROP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'IFRAME',
    'FRAME',
    'FRAMESET',
    'OBJECT',
    'EMBED',
    'VIDEO',
    'AUDIO',
    'CANVAS',
    'SVG',
    'IMG',
    'PICTURE',
    'SOURCE',
    'TRACK',
    'MAP',
    'AREA',
    'FORM',
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
    'OPTION',
    'NAV',
    'ASIDE',
    'FOOTER',
    'DIALOG',
    'LINK',
    'META',
    'BASE',
  ]);
  // 各站点自定义组件中的媒体/按钮，如 msn 的 cp-article-image、fluent-button
  const DROP_TAG_PATTERN = /-IMAGE$|-VIDEO$|-PLAYER$|-BUTTON$/;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function textOf(el) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function punctuationCount(text) {
    const matched = text.match(/[，。；：！？、,;.!?]/g);
    return matched ? matched.length : 0;
  }

  /** 统计节点（含 Shadow DOM）内的文本量 */
  function measureText(node) {
    let total = 0;
    const walk = (n) => {
      if (!n) return;
      if (n.nodeType === 3) {
        total += (n.nodeValue || '').trim().length;
        return;
      }
      if (n.nodeType === 11) {
        for (const child of n.childNodes) walk(child);
        return;
      }
      if (n.nodeType !== 1) return;
      if (n.shadowRoot) walk(n.shadowRoot);
      for (const child of n.childNodes) walk(child);
    };
    walk(node);
    return total;
  }

  /** 统计页面（含 Shadow DOM）中已渲染的文本量，用于等待异步渲染完成 */
  function deepTextLength() {
    return Math.min(measureText(document.body), 4000);
  }

  /**
   * 优先在实时 DOM 中挑选「当前正在阅读」的 article。
   * 很多站点（如 MSN）会在正文下方预加载下一篇长文，纯文本量评分会误选，
   * 这里用「距离视口最近 + 文本量」来定位当前文章。
   */
  function pickLiveArticle() {
    const groups = [
      ['article', '[itemprop="articleBody"]'],
      ['main', '[role="main"]'],
    ];
    const viewport = window.innerHeight || 800;

    for (const group of groups) {
      let best = null;
      let bestRank = Infinity;

      for (const selector of group) {
        for (const el of document.querySelectorAll(selector)) {
          const length = measureText(el);
          if (length < 200) continue;

          const rect = el.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;

          let distance = 0;
          if (rect.top > viewport) distance = rect.top - viewport;
          else if (rect.bottom < 0) distance = -rect.bottom;

          // 距离越近越优先，文本量作为轻微加权
          const rank = distance - Math.min(length, 4000) / 200;
          if (rank < bestRank) {
            bestRank = rank;
            best = el;
          }
        }
      }

      if (best) return best;
    }
    return null;
  }

  /** 等待页面正文渲染稳定（应对 MSN 这类纯前端渲染站点） */
  async function waitForStableContent(timeout = 2000) {
    if (document.readyState !== 'complete') {
      await Promise.race([
        new Promise((resolve) => window.addEventListener('load', resolve, { once: true })),
        sleep(Math.min(timeout, 1000)),
      ]);
    }

    const start = Date.now();
    let last = -1;
    let stableTicks = 0;
    while (Date.now() - start < timeout) {
      const length = deepTextLength();
      if (length > 0 && length === last) {
        stableTicks += 1;
        if (stableTicks >= 2) return;
      } else {
        stableTicks = 0;
      }
      last = length;
      await sleep(120);
    }
  }

  function shouldDropElement(el) {
    if (DROP_TAGS.has(el.tagName)) return true;
    if (DROP_TAG_PATTERN.test(el.tagName)) return true;
    if (el.hasAttribute('hidden')) return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    const style = el.getAttribute('style') || '';
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;
    return false;
  }

  /**
   * 深度克隆节点：展开 Shadow DOM、拍平自定义元素，并在此过程中丢弃图片等媒体。
   * 自定义元素会降级为 div，避免其在阅读视图内再次升级渲染出图片或广告。
   */
  function cloneDeep(node) {
    if (!node) return null;
    if (node.nodeType === 3) return document.createTextNode(node.nodeValue || '');
    if (node.nodeType !== 1) return null;
    if (shouldDropElement(node)) return null;

    const tag = node.tagName;
    const isCustom = tag.includes('-');
    const flatten = isCustom || tag === 'BODY' || tag === 'HTML';
    const clone = document.createElement(flatten ? 'div' : tag.toLowerCase());

    // 保留 class / id 供噪声过滤使用；阅读视图不受页面样式影响
    const className = node.getAttribute('class');
    if (className) clone.setAttribute('class', className);
    const id = node.getAttribute('id');
    if (id) clone.setAttribute('id', id);

    if (tag === 'A') {
      const href = node.getAttribute('href');
      if (href && !/^\s*javascript:/i.test(href)) clone.setAttribute('href', href);
    }
    if (tag === 'TD' || tag === 'TH') {
      for (const attr of ['colspan', 'rowspan']) {
        const value = node.getAttribute(attr);
        if (value) clone.setAttribute(attr, value);
      }
    }

    const appendChildren = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType === 1 && child.tagName === 'SLOT') {
          // slot 有分配内容时取 light DOM 内容，否则取默认内容
          const assigned =
            typeof child.assignedNodes === 'function' ? child.assignedNodes({ flatten: true }) : [];
          const nodes = assigned.length ? assigned : Array.from(child.childNodes);
          for (const assignedNode of nodes) {
            const cloned = cloneDeep(assignedNode);
            if (cloned) clone.appendChild(cloned);
          }
          continue;
        }
        const cloned = cloneDeep(child);
        if (cloned) clone.appendChild(cloned);
      }
    };

    // 优先展开 shadow DOM（其内部才是组件真实内容）
    appendChildren(node.shadowRoot || node);

    return clone;
  }

  function buildContentClone() {
    const container = document.createElement('div');
    if (!document.body) return container;
    for (const child of document.body.childNodes) {
      const cloned = cloneDeep(child);
      if (cloned) container.appendChild(cloned);
    }
    return container;
  }

  /** 统计页面（含 Shadow DOM）中的图片 / 视频等媒体数量 */
  function countMediaDeep() {
    let count = 0;
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 11) {
        for (const child of node.childNodes) walk(child);
        return;
      }
      if (node.nodeType !== 1) return;
      if (/^(IMG|PICTURE|VIDEO|AUDIO|CANVAS)$/.test(node.tagName)) count += 1;
      if (node.shadowRoot) walk(node.shadowRoot);
      for (const child of node.childNodes) walk(child);
    };
    if (document.body) walk(document.body);
    return count;
  }

  function scoreCandidates(root) {
    const scores = new Map();
    const longParagraphCount = new Map();
    const paragraphs = root.querySelectorAll('p, pre, blockquote, li');

    for (const p of paragraphs) {
      const text = textOf(p);
      if (text.length < 20) continue;
      const baseScore = 1 + text.length / 80 + punctuationCount(text) * 0.5;
      const isLong = text.length >= 80;

      let el = p.parentElement;
      let level = 0;
      while (el && level < 6) {
        scores.set(el, (scores.get(el) || 0) + baseScore / (level + 1));
        if (isLong) longParagraphCount.set(el, (longParagraphCount.get(el) || 0) + 1);
        el = el.parentElement;
        level += 1;
      }
    }

    let best = null;
    let bestScore = 0;

    for (const [el, rawScore] of scores) {
      // 卡片流 / 推荐列表通常由大量短句组成，用长段落数量排除
      if ((longParagraphCount.get(el) || 0) < 2) continue;

      let score = rawScore;
      const allText = textOf(el);
      if (!allText) continue;

      const paragraphCount = el.querySelectorAll('p').length || 1;
      if (allText.length / paragraphCount < 40) score *= 0.4;

      let linkLength = 0;
      for (const link of el.querySelectorAll('a')) linkLength += textOf(link).length;
      const linkDensity = allText.length ? linkLength / allText.length : 1;
      score *= Math.max(0.05, 1 - linkDensity);

      if (el.tagName === 'ARTICLE' || el.tagName === 'MAIN') score *= 1.5;

      const hint = ((el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '')).toLowerCase();
      if (/article|post|content|entry|main|story|text|正文/.test(hint)) score *= 1.2;
      if (/comment|sidebar|footer|header|nav|menu|related|recommend|share|feed|rail|card|widget|promo/.test(hint)) score *= 0.5;

      score += Math.min(paragraphCount, 30) * 0.3;

      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }

    return { node: best, score: bestScore };
  }

  function normalizeTitle(text) {
    return (text || '').replace(/\s+/g, '').toLowerCase();
  }

  function pickTitle() {
    const og = document.querySelector('meta[property="og:title"]');
    const h1 = document.querySelector('article h1, main h1, h1');
    const value = (og && og.content) || (h1 && textOf(h1)) || document.title || '';
    return value.replace(/\s+/g, ' ').trim();
  }

  function sanitizeContent(root, title) {
    root.querySelectorAll(DROP_SELECTOR).forEach((el) => el.remove());

    // 按 class / id 去掉常见的侧栏、推荐、广告区块
    root.querySelectorAll('div, section, ul, ol, header, span, table').forEach((el) => {
      const marker = ((el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '')).trim();
      if (!marker) return;
      if (NOISE_RE.test(marker) && textOf(el).length < 1200) el.remove();
    });

    // 去掉标题重复项
    const normalizedTitle = normalizeTitle(title);
    if (normalizedTitle) {
      const headings = root.querySelectorAll('h1, h2');
      for (const heading of headings) {
        if (normalizeTitle(textOf(heading)) === normalizedTitle) {
          heading.remove();
          break;
        }
      }
    }

    // 清理空块（自底向上，避免误删容器）
    const blocks = Array.from(root.querySelectorAll('p, div, section, li, ul, ol, blockquote, figure, header, footer'));
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const el = blocks[i];
      if (!el.isConnected) continue;
      if (!textOf(el) && !el.querySelector('br, hr, table')) el.remove();
    }

    root.querySelectorAll('figure').forEach((figure) => {
      if (!textOf(figure)) figure.remove();
    });

    // 链接改为新标签页打开，移除 javascript: 链接
    root.querySelectorAll('a[href]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      if (/^\s*javascript:/i.test(href)) a.removeAttribute('href');
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    });

    return root;
  }

  async function extractArticle() {
    await waitForStableContent();

    const mediaCount = countMediaDeep();
    const title = pickTitle();
    const fallback = { title, html: '', textLength: 0, mediaCount };

    if (!document.body) return fallback;

    const buildResult = (node) => {
      const cloned = cloneDeep(node);
      if (!cloned) return null;
      sanitizeContent(cloned, title);
      const textLength = textOf(cloned).length;
      if (textLength < 120) return null;
      return { title, html: cloned.innerHTML, textLength, mediaCount };
    };

    // 优先使用页面中「当前正在阅读」的 article 元素
    const liveArticle = pickLiveArticle();
    if (liveArticle) {
      const result = buildResult(liveArticle);
      if (result) return result;
    }

    const container = buildContentClone();
    const { node, score } = scoreCandidates(container);
    let target = node && score > 3 ? node : container;

    sanitizeContent(target, title);

    let html = target.innerHTML;
    if (!html || textOf(target).length < 120) {
      // 兜底：整体正文不足时，退回已清理的整页内容
      const fallbackClone = buildContentClone();
      sanitizeContent(fallbackClone, title);
      html = fallbackClone.innerHTML;
      target = fallbackClone;
    }

    return {
      title,
      html,
      textLength: textOf(target).length,
      mediaCount,
    };
  }

  /* ------------------------------------------------------------------ */
  /* 样式                                                               */
  /* ------------------------------------------------------------------ */

  const READER_CSS = `
    :host { all: initial; display: block; }
    * { box-sizing: border-box; }
    .ifr-root {
      position: fixed; inset: 0; z-index: 2147483647; overflow-y: auto; overflow-x: hidden;
      background: var(--ifr-bg); color: var(--ifr-fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      -webkit-font-smoothing: antialiased;
      -webkit-text-size-adjust: 100%; text-size-adjust: 100%;
    }
    .ifr-root[data-theme="light"] { --ifr-bg:#ffffff; --ifr-fg:#1b1b1f; --ifr-muted:#6b7280; --ifr-line:#e6e8eb; --ifr-panel:rgba(255,255,255,.93); --ifr-accent:#2563eb; }
    .ifr-root[data-theme="sepia"] { --ifr-bg:#f6f0e1; --ifr-fg:#3b3226; --ifr-muted:#8a7a63; --ifr-line:#e3d8c2; --ifr-panel:rgba(246,240,225,.94); --ifr-accent:#a16207; }
    .ifr-root[data-theme="dark"]  { --ifr-bg:#141518; --ifr-fg:#d8d9dc; --ifr-muted:#8b8f96; --ifr-line:#2b2f36; --ifr-panel:rgba(20,21,24,.94);  --ifr-accent:#60a5fa; }

    /* 工具栏与展开区一起吸顶：页面已滚动时展开也能立刻看到设置 */
    .ifr-header {
      position: sticky; top: 0; z-index: 5;
      background: var(--ifr-panel);
      backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
      border-bottom: 1px solid var(--ifr-line);
    }
    .ifr-toolbar {
      display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      padding: 10px 20px;
    }
    .ifr-more-panel {
      display: flex; flex-direction: column; gap: 8px;
      padding: 10px 20px 12px; border-top: 1px solid var(--ifr-line);
    }
    .ifr-more-panel[hidden] { display: none; }
    .ifr-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ifr-brand { font-size: 13px; color: var(--ifr-muted); letter-spacing: .06em; white-space: nowrap; }
    .ifr-spacer { flex: 1; }
    .ifr-btn {
      appearance: none; border: 1px solid var(--ifr-line); background: transparent; color: var(--ifr-fg);
      border-radius: 8px; padding: 6px 10px; font-size: 13px; line-height: 1.2; cursor: pointer;
      font-family: inherit; transition: color .15s, border-color .15s, background-color .15s;
      -webkit-tap-highlight-color: transparent;
    }
    .ifr-btn:hover { border-color: var(--ifr-accent); color: var(--ifr-accent); }
    .ifr-btn:active { filter: brightness(.93); }
    .ifr-btn.is-on { background: var(--ifr-accent); border-color: var(--ifr-accent); color: #fff; }
    .ifr-close { font-weight: 600; }
    .ifr-more { min-width: 34px; text-align: center; font-weight: 600; }
    .ifr-icon { display: inline-flex; align-items: center; justify-content: center; min-width: 34px; padding: 6px 8px; }
    .ifr-icon svg { display: block; }
    .ifr-more svg { transition: transform .15s; }
    .ifr-more.is-expanded svg { transform: rotate(180deg); }
    .ifr-spin { animation: ifr-spin 1s linear infinite; }
    @keyframes ifr-spin { to { transform: rotate(360deg); } }
    .ifr-field {
      display: inline-flex; align-items: center; gap: 6px;
      color: var(--ifr-muted); font-size: 12px;
    }
    .ifr-select {
      border: 1px solid var(--ifr-line); border-radius: 8px;
      padding: 5px 8px; background: var(--ifr-bg); color: var(--ifr-fg);
      font-family: inherit; font-size: 12px; cursor: pointer;
    }
    .ifr-select:hover { border-color: var(--ifr-accent); }
    .ifr-color {
      width: 36px; height: 26px; padding: 0; border: 1px solid var(--ifr-line);
      border-radius: 8px; background: transparent; cursor: pointer;
    }
    .ifr-color:hover { border-color: var(--ifr-accent); }
    .ifr-color::-webkit-color-swatch-wrapper { padding: 3px; }
    .ifr-color::-webkit-color-swatch { border: none; border-radius: 5px; }

    .ifr-main { max-width: var(--ifr-width, 720px); margin: 0 auto; padding: 44px 24px 100px; }
    .ifr-title { margin: 0 0 14px; font-size: 1.75em; line-height: 1.35; font-weight: 700; letter-spacing: .01em; }
    .ifr-meta {
      display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 0 0 30px; padding-bottom: 20px;
      border-bottom: 1px solid var(--ifr-line); color: var(--ifr-muted); font-size: 13px;
    }
    .ifr-content { font-size: var(--ifr-fs, 18px); line-height: 1.85; letter-spacing: .01em; overflow-wrap: break-word; }
    .ifr-content * { background-image: none !important; }
    .ifr-content img, .ifr-content picture, .ifr-content svg, .ifr-content video,
    .ifr-content audio, .ifr-content canvas, .ifr-content iframe,
    .ifr-content object, .ifr-content embed { display: none !important; }
    /* 段落朗读按钮里的喇叭图标需要显示，覆盖上面的媒体隐藏规则 */
    .ifr-content .ifr-block-play svg { display: block !important; }

    .ifr-content p { margin: 0 0 1.1em; }
    .ifr-content h1, .ifr-content h2, .ifr-content h3,
    .ifr-content h4, .ifr-content h5, .ifr-content h6 { margin: 1.6em 0 .7em; line-height: 1.4; font-weight: 700; }
    .ifr-content h1 { font-size: 1.45em; }
    .ifr-content h2 { font-size: 1.28em; }
    .ifr-content h3 { font-size: 1.15em; }
    .ifr-content h4, .ifr-content h5, .ifr-content h6 { font-size: 1.05em; }
    .ifr-content a { color: var(--ifr-accent); text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px; }
    .ifr-content ul, .ifr-content ol { margin: 0 0 1.1em; padding-left: 1.5em; }
    .ifr-content li { margin: .35em 0; }
    .ifr-content blockquote {
      margin: 1.2em 0; padding: .4em 1.1em; border-left: 3px solid var(--ifr-accent);
      color: var(--ifr-muted); background: rgba(127,127,127,.06); border-radius: 0 6px 6px 0;
    }
    .ifr-content pre {
      margin: 0 0 1.2em; padding: 14px 16px; overflow-x: auto; border-radius: 10px;
      background: rgba(127,127,127,.12); font-size: .88em; line-height: 1.65;
    }
    .ifr-content code { font-family: ui-monospace, SFMono-Regular, Consolas, "Courier New", monospace; }
    .ifr-content :not(pre) > code { padding: .15em .4em; border-radius: 4px; background: rgba(127,127,127,.14); font-size: .9em; }
    .ifr-content table { display: block; width: 100%; overflow-x: auto; border-collapse: collapse; margin: 0 0 1.2em; font-size: .92em; }
    .ifr-content th, .ifr-content td { border: 1px solid var(--ifr-line); padding: 8px 10px; text-align: left; }
    .ifr-content hr { border: 0; border-top: 1px solid var(--ifr-line); margin: 2em 0; }
    .ifr-content figure { margin: 1.2em 0; }
    .ifr-content figcaption { font-size: .85em; color: var(--ifr-muted); }
    .ifr-block-play {
      appearance: none; float: left; display: inline-flex; align-items: center; justify-content: center;
      width: 22px; height: 22px; margin: 0.32em 8px 0 0; padding: 0;
      border: 1px solid var(--ifr-line); border-radius: 50%; background: transparent; color: var(--ifr-muted);
      cursor: pointer; -webkit-tap-highlight-color: transparent;
      transition: color .15s, border-color .15s, background-color .15s;
    }
    .ifr-block-play:hover { border-color: var(--ifr-accent); color: var(--ifr-accent); }
    .ifr-block-play.is-on { background: var(--ifr-accent); border-color: var(--ifr-accent); color: #fff; }
    .ifr-block-play svg { display: block; }
    .ifr-content [data-ifr-block]::after { content: ""; display: block; clear: both; }
    .ifr-trans {
      display: block;
      width: fit-content;
      max-width: 100%;
      color: var(--ifr-trans-fg, #1b1b1f);
      background: var(--ifr-trans-bg, #fff3c0);
      border-radius: 3px; padding: 0 4px; margin: .1em 0;
      box-decoration-break: clone; -webkit-box-decoration-break: clone;
    }
    .ifr-foot { margin-top: 56px; padding-top: 18px; border-top: 1px solid var(--ifr-line); color: var(--ifr-muted); font-size: 12px; }

    /* 手机 / 触屏设备：紧凑布局、加大触控目标、关闭模糊与半透明背景 */
    @media (max-width: 600px), (hover: none) and (pointer: coarse) {
      .ifr-brand { display: none; }
      .ifr-header {
        background: var(--ifr-bg);
        backdrop-filter: none; -webkit-backdrop-filter: none;
      }
      .ifr-toolbar { padding: 8px 10px; gap: 6px; }
      .ifr-more-panel { padding: 10px 10px 12px; gap: 8px; }
      .ifr-row { gap: 6px; }
      .ifr-btn { min-height: 40px; padding: 8px 12px; font-size: 13px; }
      .ifr-icon { min-width: 44px; }
      .ifr-block-play { width: 28px; height: 28px; margin: 0.08em 8px 0 0; }
      .ifr-select { padding: 8px; font-size: 13px; }
      .ifr-color { width: 44px; height: 34px; }
      .ifr-main { padding: 24px 16px 80px; }
      .ifr-title { font-size: 1.4em; }
    }
  `;

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function applyVisualSettings() {
    if (!shadowRoot) return;
    const root = shadowRoot.querySelector('.ifr-root');
    if (!root) return;

    root.dataset.theme = THEMES.includes(settings.theme) ? settings.theme : 'light';
    root.style.setProperty('--ifr-fs', settings.fontSize + 'px');
    root.style.setProperty('--ifr-width', WIDTH_MAP[settings.width] || WIDTH_MAP.normal);
    root.style.setProperty('--ifr-trans-fg', safeColor(settings.transTextColor, '#1b1b1f'));
    root.style.setProperty('--ifr-trans-bg', safeColor(settings.transBgColor, '#fff3c0'));

    shadowRoot.querySelectorAll('[data-theme-btn]').forEach((btn) => {
      btn.classList.toggle('is-on', btn.dataset.themeBtn === settings.theme);
    });

    const widthBtn = shadowRoot.querySelector('[data-act="width"]');
    if (widthBtn) {
      const label = settings.width === 'wide' ? t('widthNormal') : t('widthWide');
      widthBtn.title = label;
      widthBtn.setAttribute('aria-label', label);
    }

    const langSelect = shadowRoot.querySelector('[data-setting="targetLang"]');
    if (langSelect) langSelect.value = normalizeLang(settings.targetLang) || 'zh';

    const textColorInput = shadowRoot.querySelector('[data-setting="transTextColor"]');
    if (textColorInput) {
      textColorInput.value = safeColor(settings.transTextColor, DEFAULT_SETTINGS.transTextColor);
    }

    const bgColorInput = shadowRoot.querySelector('[data-setting="transBgColor"]');
    if (bgColorInput) {
      bgColorInput.value = safeColor(settings.transBgColor, DEFAULT_SETTINGS.transBgColor);
    }

    const blockPlayBtn = shadowRoot.querySelector('[data-act="toggle-block-play"]');
    if (blockPlayBtn) {
      const on = !!settings.showBlockPlay;
      const label = on ? t('hideBlockPlay') : t('showBlockPlay');
      blockPlayBtn.classList.toggle('is-on', on);
      blockPlayBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      blockPlayBtn.title = label;
      blockPlayBtn.setAttribute('aria-label', label);
    }

    populateVoiceOptions();
    applyBlockPlaySetting();
  }

  function saveSettings() {
    try {
      chrome.storage.sync.set({
        fontSize: settings.fontSize,
        theme: settings.theme,
        width: settings.width,
        targetLang: settings.targetLang,
        transTextColor: settings.transTextColor,
        transBgColor: settings.transBgColor,
        speechVoice: settings.speechVoice,
        showBlockPlay: settings.showBlockPlay,
      });
    } catch (err) {
      /* 忽略 */
    }
  }

  /* ------------------------------------------------------------------ */
  /* 双语对照翻译                                                        */
  /* ------------------------------------------------------------------ */

  function normalizeLang(code) {
    const value = String(code || '')
      .trim()
      .toLowerCase()
      .replace(/_/g, '-');
    if (!value) return '';
    if (value === 'zh-cn' || value === 'zh-hans' || value === 'zh-sg') return 'zh';
    if (value === 'zh-tw' || value === 'zh-hant' || value === 'zh-hk') return 'zh';
    return value.split('-')[0];
  }

  function safeColor(value, fallback) {
    return COLOR_RE.test(String(value || '')) ? value : fallback;
  }

  /** 用 textarea 解码 HTML 实体；textarea 是原始文本元素，不会解析标签 */
  const ENTITY_DECODER = document.createElement('textarea');
  function decodeHtmlEntities(text) {
    const value = String(text || '');
    if (value.indexOf('&') === -1) return value;
    ENTITY_DECODER.innerHTML = value;
    return ENTITY_DECODER.value;
  }

  /** 清洗送给翻译模型的源文本，去掉装饰性部首、零宽与控制字符 */
  function cleanSourceText(text) {
    return decodeHtmlEntities(text)
      .replace(CONTROL_CHAR_RE, '')
      .replace(CJK_DECORATION_RE, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 拉丁语系译文中出现 CJK 部首/全角标点一定是模型带出的噪声，做一次兜底清理 */
  function cleanTranslatedText(text, targetLang) {
    let value = decodeHtmlEntities(text).replace(CONTROL_CHAR_RE, '');
    if (LATIN_TARGET_LANGS.has(targetLang)) {
      value = value
        .replace(CJK_DECORATION_RE, '')
        .replace(/[，、]/g, ', ')
        .replace(/。/g, '. ')
        .replace(/；/g, '; ')
        .replace(/：/g, ': ')
        .replace(/？/g, '? ')
        .replace(/！/g, '! ')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .replace(/\s+([,.;:!?])/g, '$1');
    }
    return value.replace(/\s+/g, ' ').trim();
  }

  function transButton() {
    return shadowRoot ? shadowRoot.querySelector('[data-act="translate"]') : null;
  }

  function setTransButton(text, options) {
    const btn = transButton();
    if (!btn) return;
    const opts = options || {};
    const on = !!opts.on;
    const title = opts.title || text;
    btn.innerHTML = opts.icon || ICON_TRANSLATE;
    btn.classList.toggle('is-on', on);
    btn.title = title;
    btn.setAttribute('aria-label', title);
    if (opts.spin) {
      const icon = btn.querySelector('svg');
      if (icon) icon.classList.add('ifr-spin');
    }
  }

  function destroySession(session) {
    if (!session) return;
    try {
      session.destroy();
    } catch (err) {
      /* 忽略 */
    }
  }

  function destroyTranslator() {
    destroySession(translator);
    translator = null;
  }

  function stopTranslation() {
    translationJob += 1;
    translationActive = false;
    translatedTargetLang = '';
    destroyTranslator();
  }

  /** 按文字脚本粗略判断语种，避免无 lang 属性的中文 / 日文页面被当成英文 */
  function guessScriptLanguage(text) {
    const sample = String(text || '').slice(0, 500);
    if (/[\u3040-\u30ff]/.test(sample)) return 'ja';
    if (/[\uac00-\ud7af]/.test(sample)) return 'ko';
    if (/[\u0400-\u04ff]/.test(sample)) return 'ru';
    if (/[\u0600-\u06ff]/.test(sample)) return 'ar';
    const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    if (cjk > latin && cjk > 0) return 'zh';
    return '';
  }

  /**
   * 同步判断原文语言。
   * 故意不调用异步的 LanguageDetector：首次下载翻译模型要求用户手势，
   * 异步检测可能消耗掉这次手势，导致 Translator.create 抛 NotAllowedError。
   */
  function detectSourceLanguage(sample) {
    const declared = normalizeLang(document.documentElement.getAttribute('lang') || '');
    if (declared) return declared;
    return guessScriptLanguage(sample) || 'en';
  }

  /** 按最近的块级祖先把文本节点分组，保留每个文本节点在整块文本中的偏移 */
  function collectTranslationBlocks(root) {
    const groups = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        let el = node.parentElement;
        while (el && el !== root) {
          if (TRANS_SKIP_TAGS.has(el.tagName) || el.hasAttribute('data-ifr-trans')) {
            return NodeFilter.FILTER_REJECT;
          }
          el = el.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node = walker.nextNode();
    while (node) {
      const block = node.parentElement ? node.parentElement.closest(TRANS_BLOCK_SELECTOR) : null;
      if (block && root.contains(block)) {
        let group = groups.get(block);
        if (!group) {
          group = { block, parts: [], text: '' };
          groups.set(block, group);
        }
        const start = group.text.length;
        group.text += node.nodeValue;
        group.parts.push({ node, start, end: group.text.length });
      }
      node = walker.nextNode();
    }

    return Array.from(groups.values()).filter((group) => group.text.trim().length > 1);
  }

  function splitSentences(text, lang) {
    if (!text) return [];
    if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') {
      return [{ text, index: 0 }];
    }
    const segmenter = new Intl.Segmenter(lang || 'en', { granularity: 'sentence' });
    const sentences = [];
    for (const item of segmenter.segment(text)) {
      if (item.segment.trim()) sentences.push({ text: item.segment, index: item.index });
    }
    return sentences;
  }

  /**
   * 内置翻译模型对长句会截断（实测 70+ 字的中文只翻出最后一句）。
   * 按逗号/分号等软标点把长句切成不超过阈值的小块，逐块翻译后再合并。
   */
  function splitLongSentence(text, lang) {
    const value = String(text || '');
    const limit = /^(zh|ja|ko)$/.test(lang) ? 40 : 200;
    if (value.length <= limit) return [value];

    const pieces = value.split(/(?<=[，、；：,;:])/);
    if (pieces.length === 1) {
      if (/^(zh|ja|ko)$/.test(lang)) {
        const chunks = [];
        for (let i = 0; i < value.length; i += limit) chunks.push(value.slice(i, i + limit));
        return chunks;
      }
      // 拉丁语系没有软标点时按空格切，避免切断单词
      const chunks = [];
      let buffer = '';
      for (const word of value.split(/(\s+)/)) {
        if (buffer && buffer.length + word.length > limit) {
          chunks.push(buffer);
          buffer = '';
        }
        buffer += word;
      }
      if (buffer) chunks.push(buffer);
      return chunks;
    }

    const chunks = [];
    let buffer = '';
    for (const piece of pieces) {
      if (!piece) continue;
      if (buffer && buffer.length + piece.length > limit) {
        chunks.push(buffer);
        buffer = '';
      }
      buffer += piece;
      while (buffer.length > limit * 2) {
        chunks.push(buffer.slice(0, limit));
        buffer = buffer.slice(limit);
      }
    }
    if (buffer) chunks.push(buffer);
    return chunks;
  }

  async function mapLimit(items, limit, worker) {
    let cursor = 0;
    const run = async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        await worker(items[index]);
      }
    };
    const runners = [];
    for (let i = 0; i < Math.min(limit, items.length); i += 1) runners.push(run());
    await Promise.all(runners);
  }

  /** 在句子起始偏移处插入译文节点；调用方需按偏移从大到小执行 */
  function insertTranslation(parts, index, value) {
    let part = null;
    for (const candidate of parts) {
      if (index < candidate.end) {
        part = candidate;
        break;
      }
    }
    if (!part) return;

    const raw = part.node.nodeValue || '';
    const local = Math.max(0, Math.min(index - part.start, raw.length));
    const tail = part.node.splitText(local);
    const span = document.createElement('span');
    span.className = 'ifr-trans';
    span.dataset.ifrTrans = '1';
    span.textContent = value;
    tail.parentNode.insertBefore(span, tail);
  }

  async function startTranslation() {
    if (translationBusy || !shadowRoot || !currentArticleHtml) return;

    if (typeof Translator === 'undefined') {
      setTransButton(t('transUnsupported'), { icon: ICON_WARNING });
      return;
    }

    const contentEl = shadowRoot.querySelector('.ifr-content');
    const titleEl = shadowRoot.querySelector('.ifr-title');
    if (!contentEl && !titleEl) return;

    const blocks = [];
    if (contentEl) blocks.push(...collectTranslationBlocks(contentEl));
    if (titleEl) blocks.push(...collectTranslationBlocks(titleEl));
    if (!blocks.length) {
      setTransButton(t('transNothing'), { icon: ICON_WARNING });
      return;
    }

    translationBusy = true;
    const job = ++translationJob;
    const targetLang = normalizeLang(settings.targetLang) || 'zh';

    try {
      const sourceLang = detectSourceLanguage(blocks[0].text.slice(0, 500));
      if (!sourceLang || sourceLang === targetLang) {
        setTransButton(t('transSameLang'), { icon: ICON_WARNING });
        return;
      }

      let session = null;
      let createError = null;
      try {
        session = await Translator.create({
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
          monitor(monitor) {
            monitor.addEventListener('downloadprogress', (event) => {
              if (job !== translationJob) return;
              const percent = Math.max(0, Math.min(100, Math.round((event.loaded || 0) * 100)));
              setTransButton(t('transDownloading', [String(percent)]), { icon: ICON_SPINNER, spin: true });
            });
          },
        });
      } catch (err) {
        createError = err;
      }

      if (job !== translationJob) {
        destroySession(session);
        return;
      }
      if (!session) {
        if (createError && createError.name === 'NotAllowedError') {
          setTransButton(t('transDownloadClick'), { icon: ICON_DOWNLOAD });
        } else if (createError && createError.name === 'NotSupportedError') {
          setTransButton(t('transUnsupportedPair'), { icon: ICON_WARNING });
        } else {
          setTransButton(t('transModelFailed'), { icon: ICON_WARNING });
        }
        return;
      }
      translator = session;

      // 生成翻译计划：同一句文本只翻译一次
      const pending = new Map();
      const plans = [];

      for (const block of blocks) {
        const sentences = splitSentences(block.text, sourceLang);
        if (!sentences.length) continue;
        const plan = { block, sentences: [] };
        for (const sentence of sentences) {
          const chunks = splitLongSentence(sentence.text, sourceLang);
          const tasks = [];
          for (const chunk of chunks) {
            const text = cleanSourceText(chunk);
            if (!text) continue;
            const key = targetLang + '\u0000' + text;
            let task = pending.get(key);
            if (!task) {
              const cached = translationCache.get(key);
              if (cached !== undefined) {
                task = { key, text, value: cached };
              } else {
                task = { key, text, value: null };
                pending.set(key, task);
              }
            }
            tasks.push(task);
          }
          if (tasks.length) plan.sentences.push({ index: sentence.index, tasks });
        }
        if (plan.sentences.length) plans.push(plan);
      }

      if (!plans.length) {
        destroyTranslator();
        setTransButton(t('transNothing'), { icon: ICON_WARNING });
        return;
      }

      const tasks = Array.from(pending.values());
      let done = 0;
      let failed = 0;

      if (tasks.length) {
        setTransButton(t('transProgress', ['0', String(tasks.length)]), { icon: ICON_SPINNER, spin: true });
      }

      await mapLimit(tasks, TRANS_CONCURRENCY, async (task) => {
        try {
          const value = cleanTranslatedText(await session.translate(task.text), targetLang);
          task.value = value;
          translationCache.set(task.key, value);
        } catch (err) {
          failed += 1;
        } finally {
          done += 1;
          if (job === translationJob && tasks.length) {
            setTransButton(t('transProgress', [String(done), String(tasks.length)]), { icon: ICON_SPINNER, spin: true });
          }
        }
      });

      if (job !== translationJob) return;

      if (tasks.length && failed === tasks.length) {
        destroyTranslator();
        setTransButton(t('transFailed'), { icon: ICON_WARNING });
        return;
      }

      // 从后往前插入，保证前面句子的偏移仍然有效
      for (const plan of plans) {
        for (let i = plan.sentences.length - 1; i >= 0; i -= 1) {
          const item = plan.sentences[i];
          const value = item.tasks
            .map((task) => task.value)
            .filter(Boolean)
            .join(' ');
          if (value) insertTranslation(plan.block.parts, item.index, value);
        }
      }

      translationActive = true;
      translatedTargetLang = targetLang;
      setTransButton(t('transShowOriginal'), {
        on: true,
        title: t('transRestoreTitle'),
        icon: ICON_SHOW_ORIGINAL,
      });
    } finally {
      translationBusy = false;
    }
  }

  function restoreOriginalContent() {
    stopSpeaking();
    stopTranslation();
    cachedSelectionText = '';
    keepSelectionCacheUntil = 0;
    const contentEl = shadowRoot ? shadowRoot.querySelector('.ifr-content') : null;
    if (contentEl && currentArticleHtml) {
      contentEl.innerHTML = currentArticleHtml;
      applyBlockPlaySetting();
    }
    const titleEl = shadowRoot ? shadowRoot.querySelector('.ifr-title') : null;
    if (titleEl && currentArticleTitle) titleEl.textContent = currentArticleTitle;
    setTransButton(t('transAction'), { title: t('translateTitle'), icon: ICON_TRANSLATE });
  }

  function toggleTranslation() {
    if (translationActive) {
      restoreOriginalContent();
      return;
    }
    stopSpeaking();
    startTranslation().catch(() => {
      translationBusy = false;
      setTransButton(t('transFailed'), { icon: ICON_WARNING });
    });
  }

  /* ------------------------------------------------------------------ */
  /* 朗读                                                               */
  /* ------------------------------------------------------------------ */

  function speechSupported() {
    return typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
  }

  function speakButton() {
    return shadowRoot ? shadowRoot.querySelector('[data-act="speak"]') : null;
  }

  /** 读取阅读视图内的选中文字；未选中或选区不在阅读视图内时返回空串 */
  function readerSelection() {
    if (!shadowRoot) return '';
    const candidates = [];
    try {
      if (typeof shadowRoot.getSelection === 'function') candidates.push(shadowRoot.getSelection());
    } catch (err) {
      /* 忽略 */
    }
    try {
      candidates.push(window.getSelection());
    } catch (err) {
      /* 忽略 */
    }
    for (const selection of candidates) {
      if (!selection || !selection.rangeCount) continue;
      const inReader = (node) => {
        if (!node) return false;
        if (shadowRoot.contains(node)) return true;
        return !!hostEl && node === hostEl;
      };
      if (!inReader(selection.anchorNode) && !inReader(selection.focusNode)) continue;
      const text = String(selection.toString() || '').replace(/\u00a0/g, ' ').trim();
      if (text) return text;
    }
    return '';
  }

  /** 优先取当前选区，其次取点击朗读按钮前缓存的选区 */
  function selectedReadableText() {
    return readerSelection() || cachedSelectionText;
  }

  function refreshSpeakButtonTitle() {
    if (speechActive) return;
    const btn = speakButton();
    if (!btn) return;
    const title = selectedReadableText() ? t('speakSelectedTitle') : t('speakTitle');
    btn.title = title;
    btn.setAttribute('aria-label', title);
  }

  function handleSelectionChange() {
    if (!shadowRoot) return;
    const text = readerSelection();
    if (text) cachedSelectionText = text;
    else if (Date.now() > keepSelectionCacheUntil) cachedSelectionText = '';
    refreshSpeakButtonTitle();
  }

  function setSpeakButton(on, title) {
    const btn = speakButton();
    if (!btn) return;
    btn.classList.toggle('is-on', !!on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (title) {
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }
  }

  const SPEAK_SKIP_TAGS = new Set(['BUTTON', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE']);
  const SPEECH_BLOCK_TAGS = /^(P|DIV|SECTION|ARTICLE|LI|UL|OL|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|PRE|TABLE|TR|TD|TH|FIGCAPTION|DT|DD)$/;

  /**
   * 按块级元素切分正文，每个段落一条待朗读文本：
   * 粒度缩小到单段，避免单次朗读过长被浏览器截断。
   * 翻译生效时优先取该段译文；el 用于朗读时高亮段落按钮与滚动定位。
   */
  function collectSpeechBlocks() {
    const contentEl = shadowRoot ? shadowRoot.querySelector('.ifr-content') : null;
    if (!contentEl) return [];
    const items = [];
    const walk = (block) => {
      let buffer = '';
      const flush = () => {
        const text = buffer.replace(/\s+/g, ' ').trim();
        if (text) items.push({ el: block, text });
        buffer = '';
      };
      for (const child of block.childNodes) {
        if (child.nodeType === 3) {
          buffer += child.nodeValue || '';
          continue;
        }
        if (child.nodeType !== 1) continue;
        if (SPEAK_SKIP_TAGS.has(child.tagName)) continue;
        if (child.classList && child.classList.contains('ifr-block-play')) continue;
        if (SPEECH_BLOCK_TAGS.test(child.tagName)) {
          flush();
          walk(child);
          continue;
        }
        buffer += child.textContent || '';
      }
      flush();
    };
    walk(contentEl);
    if (!translationActive) return items;

    const ownerOf = (node) => {
      let cur = node.parentElement;
      while (cur && cur !== contentEl) {
        if (SPEECH_BLOCK_TAGS.test(cur.tagName)) return cur;
        cur = cur.parentElement;
      }
      return contentEl;
    };
    return items.map((item) => {
      const translated = Array.from(item.el.querySelectorAll('.ifr-trans'))
        .filter((span) => ownerOf(span) === item.el)
        .map((span) => textOf(span))
        .filter(Boolean)
        .join(' ');
      return translated ? { el: item.el, text: translated } : item;
    });
  }

  /** 组装朗读队列：段落按钮从该段读到文末；有选中只读所选；否则读标题与正文 */
  function buildSpeechQueue(startBlockIndex) {
    const queue = [];
    if (!shadowRoot) return queue;

    if (typeof startBlockIndex === 'number' && startBlockIndex >= 0) {
      const startEl = shadowRoot.querySelector('[data-ifr-block="' + startBlockIndex + '"]');
      if (!startEl) return queue;
      let started = false;
      for (const item of collectSpeechBlocks()) {
        if (!started && (item.el === startEl || startEl.contains(item.el))) started = true;
        if (started) queue.push(item);
      }
      return queue;
    }

    const selected = selectedReadableText();
    if (selected) {
      String(selected)
        .split(/\n+/)
        .map((text) => text.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .forEach((text) => queue.push({ el: null, text }));
      return queue;
    }

    const titleEl = shadowRoot.querySelector('.ifr-title');
    if (titleEl) {
      let title = '';
      if (translationActive) {
        title = Array.from(titleEl.querySelectorAll('.ifr-trans'))
          .map((el) => textOf(el))
          .filter(Boolean)
          .join(' ');
      }
      if (!title) title = textOf(titleEl);
      if (title) queue.push({ el: titleEl, text: title });
    }
    return queue.concat(collectSpeechBlocks());
  }

  function speechLanguage() {
    let lang = translationActive ? normalizeLang(settings.targetLang) : '';
    if (!lang) lang = normalizeLang(document.documentElement.getAttribute('lang') || '');
    if (!lang) {
      const contentEl = shadowRoot ? shadowRoot.querySelector('.ifr-content') : null;
      lang = guessScriptLanguage(contentEl ? contentEl.textContent : '');
    }
    return SPEECH_LANG_MAP[lang] || lang || 'zh-CN';
  }

  function availableVoices() {
    if (!speechSupported() || typeof window.speechSynthesis.getVoices !== 'function') return [];
    try {
      return window.speechSynthesis.getVoices() || [];
    } catch (err) {
      return [];
    }
  }

  function voiceKey(voice) {
    return voice.voiceURI || voice.name || '';
  }

  /** 填充设置区的朗读声音列表：优先列出与当前朗读语言匹配的语音 */
  function populateVoiceOptions() {
    const select = shadowRoot ? shadowRoot.querySelector('[data-setting="speechVoice"]') : null;
    if (!select) return;

    const all = availableVoices();
    const lang = speechLanguage().toLowerCase();
    const prefix = lang.split('-')[0];
    const matched = all.filter((voice) => {
      const voiceLang = String(voice.lang || '').toLowerCase();
      return voiceLang === lang || (prefix && voiceLang.startsWith(prefix));
    });
    const candidates = matched.length ? matched : all;
    const current = settings.speechVoice || '';

    const options = ['<option value="">' + escapeHtml(t('voiceAuto')) + '</option>'];
    const seen = new Set();
    for (const voice of candidates) {
      const key = voiceKey(voice);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const label = (voice.name || key) + (voice.lang ? ' (' + voice.lang + ')' : '');
      options.push('<option value="' + escapeHtml(key) + '">' + escapeHtml(label) + '</option>');
    }
    // 已保存的语音不在当前语言列表中时也保留，避免设置丢失
    if (current && !seen.has(current)) {
      const saved = all.find((voice) => voiceKey(voice) === current);
      const label = saved
        ? (saved.name || current) + (saved.lang ? ' (' + saved.lang + ')' : '')
        : t('voiceUnavailable');
      options.push('<option value="' + escapeHtml(current) + '">' + escapeHtml(label) + '</option>');
    }

    select.innerHTML = options.join('');
    select.value = current;
  }

  function pickSpeechVoice(lang) {
    const voices = availableVoices();
    if (!voices.length) return null;
    const saved = settings.speechVoice || '';
    if (saved) {
      const matched = voices.find((voice) => voiceKey(voice) === saved);
      if (matched) return matched;
    }
    const lower = lang.toLowerCase();
    const prefix = lower.split('-')[0];
    return (
      voices.find((voice) => voice.lang && voice.lang.toLowerCase() === lower) ||
      voices.find((voice) => voice.lang && voice.lang.toLowerCase().startsWith(prefix)) ||
      null
    );
  }

  /* 可朗读的正文块：与翻译收集块保持一致，跳过空块与只包含嵌套块的外层容器 */
  const SPEAK_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dd, dt, figcaption';

  function blockOwnText(block) {
    let text = '';
    const walk = (node) => {
      if (node.nodeType === 3) {
        text += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== 1) return;
      if (node !== block && node.hasAttribute('data-ifr-block')) return;
      if (node.classList && node.classList.contains('ifr-block-play')) return;
      for (const child of node.childNodes) walk(child);
    };
    walk(block);
    return text.replace(/\s+/g, ' ').trim();
  }

  /** 给正文每个可朗读段落前注入常驻播放按钮，便于从指定位置开始朗读 */
  function decorateSpeakBlocks() {
    if (!shadowRoot) return;
    const contentEl = shadowRoot.querySelector('.ifr-content');
    if (!contentEl || contentEl.querySelector('[data-ifr-block]')) return;

    const blocks = Array.from(contentEl.querySelectorAll(SPEAK_BLOCK_SELECTOR)).filter((el) => {
      if (!blockOwnText(el)) return false;
      // 外层容器若只包裹子块（如 blockquote > p），把按钮留给最内层块
      if (!el.querySelector(SPEAK_BLOCK_SELECTOR)) return true;
      let directText = '';
      for (const child of el.childNodes) {
        if (child.nodeType === 3 && child.nodeValue) directText += child.nodeValue.trim();
      }
      return directText.length > 0;
    });

    blocks.forEach((el, index) => {
      el.dataset.ifrBlock = String(index);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ifr-block-play';
      btn.dataset.act = 'speak-block';
      btn.dataset.blockIndex = String(index);
      const label = t('speakStartHere');
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.innerHTML = PLAY_ICON;
      el.insertBefore(btn, el.firstChild);
    });
  }

  /** 按设置显示或移除段落前的朗读按钮 */
  function applyBlockPlaySetting() {
    if (!shadowRoot) return;
    if (settings.showBlockPlay) {
      decorateSpeakBlocks();
      return;
    }
    shadowRoot.querySelectorAll('.ifr-block-play').forEach((btn) => btn.remove());
    shadowRoot.querySelectorAll('[data-ifr-block]').forEach((el) => el.removeAttribute('data-ifr-block'));
  }

  function setActiveBlockButton(index) {
    if (!shadowRoot) return;
    shadowRoot.querySelectorAll('[data-act="speak-block"]').forEach((btn) => {
      const on = index >= 0 && Number(btn.dataset.blockIndex) === index;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      const title = on ? t('speakStop') : t('speakStartHere');
      btn.title = title;
      btn.setAttribute('aria-label', title);
    });
  }

  /** 当前朗读段落对应的段落按钮序号；标题 / 选区等无按钮的段落返回 -1 */
  function blockIndexFor(el) {
    if (!el || typeof el.closest !== 'function') return -1;
    const holder = el.hasAttribute('data-ifr-block') ? el : el.closest('[data-ifr-block]');
    return holder ? Number(holder.dataset.ifrBlock) : -1;
  }

  /** 把当前朗读的段落滚动到阅读视图中央 */
  function scrollBlockToCenter(el) {
    const root = shadowRoot ? shadowRoot.querySelector('.ifr-root') : null;
    if (!root || !el || !el.isConnected) return;
    if (el.classList && el.classList.contains('ifr-content')) return;
    const rootRect = root.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const delta = elRect.top + elRect.height / 2 - (rootRect.top + rootRect.height / 2);
    if (Math.abs(delta) < 4) return;
    root.scrollTo({ top: root.scrollTop + delta, behavior: 'smooth' });
  }

  function stopSpeaking() {
    speechSession += 1;
    speechActive = false;
    speechBlockIndex = -1;
    if (speechSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch (err) {
        /* 忽略 */
      }
    }
    setSpeakButton(false, selectedReadableText() ? t('speakSelectedTitle') : t('speakTitle'));
    setActiveBlockButton(-1);
  }

  function startSpeaking(startBlockIndex) {
    if (!speechSupported()) {
      setSpeakButton(false, t('speakUnsupported'));
      return;
    }
    const fromBlock = typeof startBlockIndex === 'number' && startBlockIndex >= 0;
    const queue = buildSpeechQueue(fromBlock ? startBlockIndex : undefined);
    if (!queue.length) {
      setSpeakButton(false, t('speakEmpty'));
      return;
    }

    const session = ++speechSession;
    try {
      window.speechSynthesis.cancel();
    } catch (err) {
      /* 忽略 */
    }

    const lang = speechLanguage();
    const voice = pickSpeechVoice(lang);
    let index = 0;
    speechActive = true;
    speechBlockIndex = -1;
    setSpeakButton(true, t('speakStop'));
    setActiveBlockButton(-1);

    const speakNext = () => {
      if (session !== speechSession || !speechActive) return;
      if (index >= queue.length) {
        stopSpeaking();
        return;
      }
      const item = queue[index];
      index += 1;
      speechBlockIndex = blockIndexFor(item.el);
      setActiveBlockButton(speechBlockIndex);
      scrollBlockToCenter(item.el);
      const utterance = new SpeechSynthesisUtterance(item.text);
      utterance.lang = lang;
      if (voice) utterance.voice = voice;
      utterance.onend = speakNext;
      utterance.onerror = () => {
        if (session !== speechSession) return;
        stopSpeaking();
      };
      window.speechSynthesis.speak(utterance);
    };

    // 让出一次事件循环，避免部分 Chromium 版本忽略紧随 cancel 的 speak
    setTimeout(speakNext, 0);
  }

  function toggleSpeaking() {
    if (speechActive) stopSpeaking();
    else startSpeaking();
  }

  function toggleSpeakFromBlock(index) {
    if (speechActive && speechBlockIndex === index) {
      stopSpeaking();
      return;
    }
    startSpeaking(index);
  }

  // 语音列表由浏览器异步加载，就绪后刷新设置区的下拉选项
  try {
    if (speechSupported() && typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', populateVoiceOptions);
    }
  } catch (err) {
    /* 忽略 */
  }

  /* ------------------------------------------------------------------ */
  /* 阅读视图                                                           */
  /* ------------------------------------------------------------------ */

  /** 展开 / 收起顶部「其他功能」区域，箭头方向跟随状态变化 */
  function toggleMorePanel(btn) {
    const panel = shadowRoot ? shadowRoot.querySelector('.ifr-more-panel') : null;
    if (!panel) return;
    const expanded = panel.hidden;
    panel.hidden = !expanded;
    btn.classList.toggle('is-expanded', expanded);
    btn.title = expanded ? t('collapse') : t('moreSettings');
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }

  /**
   * 处理中界面：全屏半透遮罩 + 等待条。
   * 正文提取需要一小段时间，期间用遮罩给出「正在处理」的反馈并挡住页面交互。
   */
  function showProgress() {
    if (progressEl) return;

    const host = document.createElement('div');
    host.id = PROGRESS_HOST_ID;
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;';
    host.setAttribute('data-ifr', 'progress');

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = [
      '<style>',
      ':host{all:initial;}',
      '.ifr-mask{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:rgba(17,20,26,.62);}',
      '.ifr-wait{display:block;width:120px;max-width:60vw;height:auto;}',
      '.ifr-tip{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:rgba(255,255,255,.86);letter-spacing:.02em;}',
      '</style>',
      '<div class="ifr-mask" role="status" aria-live="polite">',
      '  <img class="ifr-wait" src="' + chrome.runtime.getURL('assets/loading-dots.gif') + '" width="120" height="48" alt="" />',
      '  <div class="ifr-tip">' + escapeHtml(t('progressTip')) + '</div>',
      '</div>',
    ].join('');

    progressEl = host;
    document.documentElement.appendChild(host);
  }

  function hideProgress() {
    if (!progressEl) return;
    if (progressEl.parentNode) progressEl.parentNode.removeChild(progressEl);
    progressEl = null;
  }

  function buildHost(article) {
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;';
    host.setAttribute('data-ifr', 'root');

    const shadow = host.attachShadow({ mode: 'open' });
    const readingMinutes = Math.max(1, Math.round(article.textLength / 400));
    const site = location.hostname || '';
    const metaParts = [];
    if (site) metaParts.push(escapeHtml(t('metaSource', [site])));
    metaParts.push(escapeHtml(t('metaReadTime', [String(readingMinutes)])));
    metaParts.push(escapeHtml(t('metaRemoved', [String(article.mediaCount)])));

    // 手机端（Edge 手机版）没有 Esc 键，不展示 Esc 相关文案
    const exitTitle = IS_TOUCH_ONLY ? t('exitTitle') : t('exitTitleEsc');
    const footText = IS_TOUCH_ONLY ? t('footText') : t('footTextEsc');
    const langOptions = TARGET_LANGS.map(
      (item) => '<option value="' + item[0] + '">' + escapeHtml(t(item[1])) + '</option>'
    ).join('');
    const themeButtonsHtml = THEMES.map((theme) => {
      const label = escapeHtml(THEME_LABELS[theme]);
      return (
        '<button class="ifr-btn ifr-icon" data-theme-btn="' + theme + '" title="' + label + '" aria-label="' + label + '">' +
        THEME_ICONS[theme] +
        '</button>'
      );
    }).join('');
    // 手机端宽度固定为单栏，不提供宽屏切换
    const widthLabel = escapeHtml(t('widthWide'));
    const widthBtnHtml = IS_TOUCH_ONLY
      ? ''
      : '<button class="ifr-btn ifr-icon" data-act="width" title="' + widthLabel + '" aria-label="' + widthLabel + '">' + ICON_WIDTH + '</button>';

    shadow.innerHTML = [
      '<style>' + READER_CSS + '</style>',
      '<div class="ifr-root" data-theme="light">',
      '  <div class="ifr-header">',
      '    <div class="ifr-toolbar">',
      '      <span class="ifr-brand">' + escapeHtml(t('brand')) + '</span>',
      '      <span class="ifr-spacer"></span>',
      '      <button class="ifr-btn ifr-icon ifr-speak" data-act="speak" title="' + escapeHtml(t('speakTitle')) + '" aria-label="' + escapeHtml(t('speakTitle')) + '" aria-pressed="false">' + SPEAK_ICON + '</button>',
      '      <button class="ifr-btn ifr-icon ifr-close" data-act="close" title="' + escapeHtml(exitTitle) + '" aria-label="' + escapeHtml(exitTitle) + '">' + ICON_CLOSE + '</button>',
      '      <button class="ifr-btn ifr-icon ifr-more" data-act="more" title="' + escapeHtml(t('moreSettings')) + '" aria-label="' + escapeHtml(t('moreSettings')) + '" aria-expanded="false">' + ICON_MORE + '</button>',
      '    </div>',
      '    <div class="ifr-more-panel" hidden>',
      '      <div class="ifr-row">',
      '        <button class="ifr-btn ifr-icon" data-act="font-dec" title="' + escapeHtml(t('fontDec')) + '" aria-label="' + escapeHtml(t('fontDec')) + '">' + ICON_FONT_DEC + '</button>',
      '        <button class="ifr-btn ifr-icon" data-act="font-inc" title="' + escapeHtml(t('fontInc')) + '" aria-label="' + escapeHtml(t('fontInc')) + '">' + ICON_FONT_INC + '</button>',
      '        <button class="ifr-btn ifr-icon" data-act="font-reset" title="' + escapeHtml(t('fontReset')) + '" aria-label="' + escapeHtml(t('fontReset')) + '">' + ICON_FONT_RESET + '</button>',
      '      </div>',
      '      <div class="ifr-row">',
      themeButtonsHtml,
      widthBtnHtml,
      '      </div>',
      '      <div class="ifr-row">',
      '        <label class="ifr-field">' + escapeHtml(t('targetLangLabel')) + '<select class="ifr-select" data-setting="targetLang">' + langOptions + '</select></label>',
      '        <label class="ifr-field">' + escapeHtml(t('transTextColor')) + '<input class="ifr-color" type="color" data-setting="transTextColor" /></label>',
      '        <label class="ifr-field">' + escapeHtml(t('transBgColor')) + '<input class="ifr-color" type="color" data-setting="transBgColor" /></label>',
      '        <button class="ifr-btn ifr-icon" data-act="translate" title="' + escapeHtml(t('translateTitle')) + '" aria-label="' + escapeHtml(t('translateTitle')) + '">' + ICON_TRANSLATE + '</button>',
      '      </div>',
      '      <div class="ifr-row">',
      '        <label class="ifr-field">' + escapeHtml(t('speechVoiceLabel')) + '<select class="ifr-select" data-setting="speechVoice"></select></label>',
      '        <button class="ifr-btn ifr-icon" data-act="toggle-block-play" aria-pressed="true" title="' + escapeHtml(t('hideBlockPlay')) + '" aria-label="' + escapeHtml(t('hideBlockPlay')) + '">' + ICON_BLOCK_PLAY + '</button>',
      '      </div>',
      '    </div>',
      '  </div>',
      '  <div class="ifr-main">',
      '    <h1 class="ifr-title">' + escapeHtml(article.title || document.title || t('untitledPage')) + '</h1>',
      '    <div class="ifr-meta"><span>' + metaParts.join('</span><span>') + '</span></div>',
      '    <article class="ifr-content">' + article.html + '</article>',
      '    <div class="ifr-foot">' + escapeHtml(footText) + '</div>',
      '  </div>',
      '</div>',
    ].join('');

    shadow.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const themeBtn = target.closest('[data-theme-btn]');
      if (themeBtn) {
        settings.theme = themeBtn.dataset.themeBtn;
        applyVisualSettings();
        saveSettings();
        return;
      }

      const actionBtn = target.closest('[data-act]');
      if (!actionBtn) return;

      switch (actionBtn.dataset.act) {
        case 'close':
          closeReader();
          break;
        case 'font-inc':
          settings.fontSize = Math.min(FONT_MAX, settings.fontSize + 2);
          applyVisualSettings();
          saveSettings();
          break;
        case 'font-dec':
          settings.fontSize = Math.max(FONT_MIN, settings.fontSize - 2);
          applyVisualSettings();
          saveSettings();
          break;
        case 'font-reset':
          settings.fontSize = DEFAULT_SETTINGS.fontSize;
          applyVisualSettings();
          saveSettings();
          break;
        case 'more':
          toggleMorePanel(actionBtn);
          break;
        case 'width':
          settings.width = settings.width === 'wide' ? 'normal' : 'wide';
          applyVisualSettings();
          saveSettings();
          break;
        case 'translate':
          toggleTranslation();
          break;
        case 'speak':
          toggleSpeaking();
          break;
        case 'speak-block':
          toggleSpeakFromBlock(Number(actionBtn.dataset.blockIndex));
          break;
        case 'toggle-block-play':
          settings.showBlockPlay = !settings.showBlockPlay;
          applyVisualSettings();
          saveSettings();
          break;
        default:
          break;
      }
    });

    // 点击朗读按钮时阻止 mousedown 默认行为，避免正文选区被清除
    shadow.addEventListener('mousedown', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-act="speak"]')) {
        const text = readerSelection();
        if (text) cachedSelectionText = text;
        keepSelectionCacheUntil = Date.now() + 500;
        event.preventDefault();
        return;
      }
      // 点击阅读视图其他位置视为放弃之前的选区
      cachedSelectionText = '';
      keepSelectionCacheUntil = 0;
      refreshSpeakButtonTitle();
    });

    shadow.addEventListener('selectionchange', handleSelectionChange);

    // 展开区里的目标语言与译文颜色
    shadow.addEventListener('change', (event) => {
      const field = event.target;
      if (!(field instanceof Element)) return;
      const key = field.getAttribute('data-setting');
      if (!key || !(key in DEFAULT_SETTINGS)) return;
      const value = field.value;
      if ((key === 'transTextColor' || key === 'transBgColor') && !COLOR_RE.test(String(value))) {
        return;
      }
      settings[key] = value;
      applyVisualSettings();
      saveSettings();
    });

    return { host, shadow };
  }

  async function openReader() {
    if (active || opening) return active;
    opening = true;
    const startedAt = Date.now();
    showProgress();

    try {
      let article;
      try {
        article = await extractArticle();
      } catch (err) {
        console.warn('[无图阅读模式] 正文提取失败：', err);
        article = {
          title: document.title,
          html: '<p>' + escapeHtml(t('parseFailed')) + '</p>',
          textLength: 0,
          mediaCount: 0,
        };
      }

      if (active) return true;

      // 处理中界面至少停留 MIN_PROGRESS_MS，避免一闪而过反而更突兀
      const remaining = MIN_PROGRESS_MS - (Date.now() - startedAt);
      if (remaining > 0) await sleep(remaining);

      currentArticleHtml = article.html || '';
      currentArticleTitle = article.title || document.title || t('untitledPage');
      const built = buildHost(article);
      hostEl = built.host;
      shadowRoot = built.shadow;

      savedBodyOverflow = document.body ? document.body.style.overflow : '';
      savedHtmlOverflow = document.documentElement.style.overflow;
      if (document.body) document.body.style.overflow = 'hidden';
      document.documentElement.style.overflow = 'hidden';

      document.documentElement.appendChild(hostEl);
      // 阅读视图已就绪，收起处理中界面
      hideProgress();

      keyHandler = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeReader();
        } else if (event.key === '+' || event.key === '=') {
          settings.fontSize = Math.min(FONT_MAX, settings.fontSize + 2);
          applyVisualSettings();
          saveSettings();
        } else if (event.key === '-' || event.key === '_') {
          settings.fontSize = Math.max(FONT_MIN, settings.fontSize - 2);
          applyVisualSettings();
          saveSettings();
        }
      };
      document.addEventListener('keydown', keyHandler, true);

      applyVisualSettings();
      active = true;
      return true;
    } finally {
      hideProgress();
      opening = false;
    }
  }

  function closeReader() {
    if (!active) return false;

    stopSpeaking();
    stopTranslation();
    cachedSelectionText = '';
    keepSelectionCacheUntil = 0;
    currentArticleHtml = '';
    currentArticleTitle = '';

    if (keyHandler) {
      document.removeEventListener('keydown', keyHandler, true);
      keyHandler = null;
    }
    if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl);
    hostEl = null;
    shadowRoot = null;

    if (document.body) document.body.style.overflow = savedBodyOverflow;
    document.documentElement.style.overflow = savedHtmlOverflow;

    active = false;
    return false;
  }

  function performToggle() {
    if (active) {
      closeReader();
      return Promise.resolve(false);
    }
    return openReader().then(() => active);
  }

  /**
   * 统一的切换入口：页面级快捷键与浏览器命令可能同时触发，用时间窗口去重。
   * 返回 null 表示本次触发被去重忽略。
   */
  function requestToggle() {
    const now = Date.now();
    if (now - lastToggleAt < 400) return null;
    lastToggleAt = now;
    return performToggle();
  }

  // 页面级快捷键兜底：即使浏览器未分配扩展命令（Alt+R 被其他扩展占用等），
  // 只要页面获得了焦点也能切换阅读模式。
  function onPageShortcut(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const key = event.key ? String(event.key).toLowerCase() : '';
    if (event.code !== 'KeyR' && key !== 'r') return;
    event.preventDefault();
    event.stopPropagation();
    requestToggle();
  }

  document.addEventListener('keydown', onPageShortcut, true);

  // 阅读视图内选中 / 取消选中文字时更新朗读按钮提示
  document.addEventListener('selectionchange', () => {
    if (!active) return;
    handleSelectionChange();
  });

  /* ------------------------------------------------------------------ */
  /* 消息通信                                                           */
  /* ------------------------------------------------------------------ */

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return undefined;

    switch (message.type) {
      case 'ifr:toggle': {
        if (message.settings) {
          settings = Object.assign({}, DEFAULT_SETTINGS, message.settings);
        }
        const task = requestToggle();
        if (!task) {
          sendResponse({ active });
          return false;
        }
        task.then(
          (state) => sendResponse({ active: state }),
          () => sendResponse({ active })
        );
        return true;
      }

      case 'ifr:status':
        sendResponse({ active });
        break;

      case 'ifr:settings':
        if (message.settings) {
          settings = Object.assign({}, DEFAULT_SETTINGS, message.settings);
          applyVisualSettings();
          if (translationActive && normalizeLang(settings.targetLang) !== translatedTargetLang) {
            restoreOriginalContent();
            startTranslation();
          }
        }
        sendResponse({ active });
        break;

      default:
        break;
    }
    return undefined;
  });
})();
