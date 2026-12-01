# 无图阅读模式

一个 Edge / Chrome 扩展（Manifest V3），一键把当前网页转换为专注的阅读视图：自动提取正文，去掉图片、视频、广告、导航与各类杂乱版面，只保留文字内容。阅读视图渲染在 Shadow DOM 中，不受页面自身样式干扰。

- 版本：1.2.0
- 最低浏览器版本：Chromium 102
- 所有处理都在本地页面内完成，不上传任何页面内容

## 安装

1. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`）；
2. 开启「开发者模式」；
3. 点击「加载解压缩的扩展」，选择本目录（`plugins/reader-no-image`）；
4. 也可以在仓库根目录执行 `node scripts/build.mjs package reader-no-image`，解压 `release/reader-no-image-1.2.0.zip` 后再加载。

扩展更新后，需要重新加载扩展并刷新已打开的网页。

## 使用方式

| 入口 | 操作 |
| --- | --- |
| 工具栏图标 | 左键点击直接切换（进入 / 退出阅读模式） |
| 右键工具栏图标 | 选择「阅读设置」，打开设置窗口 |
| 浏览器快捷键 | `Alt + R` 切换（可在 `edge://extensions/shortcuts` 重新绑定） |
| 页面内快捷键 | 页面获得焦点时按 `Alt + R` 也可切换，作为浏览器命令未生效时的兜底 |
| 阅读视图内 | 按 `Esc`、点「退出 Esc」按钮退出；`+ / -` 调整字号 |

同一页面内，浏览器快捷键与页面级快捷键可能同时触发，扩展用 400ms 时间窗口去重，避免连续开合。若内容脚本尚未注入（如刚安装扩展、页面未刷新），会自动补注入一次后重试。

## 阅读视图功能

- **正文提取**：等待正文渲染稳定后，优先选取视口附近正在阅读的 `article` / `main`，否则用类 Readability 的评分算法挑选正文容器；
- **字号调整**：14–30px，步长 2，默认 18px；
- **主题切换**：日间 / 护眼（sepia）/ 夜间；
- **版面宽度**：标准宽 720px、宽屏 960px；
- **阅读信息**：显示来源域名、预计阅读时长（按 400 字/分钟估算）、已移除的图片 / 媒体数量；
- **设置持久化**：字号、主题、宽度保存在 `chrome.storage.sync`，下次打开自动沿用。

## 正文提取与清理规则

1. **等待渲染**：页面未加载完成时先等 `load`（最多 1 秒），再最多 2 秒等待文本量稳定，应对纯前端渲染站点；
2. **定位当前文章**：在 `article` / `[itemprop="articleBody"]`、`main` / `[role="main"]` 中，按「距离视口越近越优先 + 文本量加权」选择，避免误取页面下方预加载的下一篇长文；
3. **评分兜底**：对 `p` / `pre` / `blockquote` / `li` 按文本长度、标点数量加权向上累计父级得分；要求至少 2 个长段落，并按链接密度、段落平均长度、`article` / `main` 标签、class / id 语义（`article` / `post` / `content` / 正文 加权，`comment` / `sidebar` / `related` / `card` 等降权）修正；
4. **深度克隆**：展开 Shadow DOM 与 `<slot>`，把自定义元素（含 `-` 的标签）拍平为 `div`，避免其在阅读视图中重新渲染出图片或广告；
5. **直接丢弃的元素**：`script` / `style` / `noscript` / `template` / `iframe` / `frame` / `object` / `embed` / `video` / `audio` / `canvas` / `svg` / `img` / `picture` / `source` / `track` / `form` / `button` / `input` / `select` / `textarea` / `nav` / `aside` / `footer` / `dialog` 等，以及以 `-IMAGE` / `-VIDEO` / `-PLAYER` / `-BUTTON` 结尾的站点自定义组件；
6. **噪声区块**：class / id 命中 `nav` / `menu` / `sidebar` / `footer` / `comment` / `share` / `related` / `recommend` / `ad` / `banner` / `cookie` / `popup` / `subscribe` / `pagination` / `toolbar` / `search` / `login` 等关键词且文本不足 1200 字的区块会被移除；
7. **标题去重**：正文内与页面标题完全相同的首个 `h1` / `h2` 会被删除；
8. **空块清理**：自底向上移除没有文字、也不含 `br` / `hr` / `table` 的空 `p` / `div` / `section` / `li` / `blockquote` / `figure` 等；
9. **链接处理**：站内链接统一改为新标签页打开（`target="_blank"` + `rel="noopener noreferrer"`），并移除 `javascript:` 链接。

提取后正文文本少于 120 字时逐级兜底，最终退回已清理的整页内容；仍无法解析时显示「无法解析当前页面正文」。

## 支持与不支持

| 类型 | 支持情况 |
| --- | --- |
| `http://` / `https://` 普通网页 | 支持 |
| 本地 `file://` 页面 | 支持 |
| `edge://`、`chrome://` 等浏览器内部页面 | 不支持，浏览器禁止注入脚本 |
| 扩展商店等受限页面 | 不支持 |
| 浏览器内置 PDF 阅读器等非 HTML 页面 | 不支持 |
| 正文藏在纯图片 / Canvas 中的页面 | 可进入阅读视图，但没有可提取的文字 |
| Shadow DOM / Web Component 正文 | 支持，会展开并拍平后提取 |

## 已知限制

- 正文提取是启发式算法，非文章型页面（列表页、论坛、后台系统）可能提取不完整或混入无关内容；
- 部分站点依赖登录态或异步懒加载正文，如果内容尚未渲染，提取结果可能偏少；
- 阅读视图会移除表单、按钮与交互控件，仅用于阅读，不保留页面原有交互；
- 扩展更新后必须刷新网页，页面中的旧内容脚本才会被替换；
- 页面级 `Alt + R` 会根据焦点位置下发，输入框内按下时优先走浏览器命令，行为以实际浏览器为准。

## 可优化或新增的功能

- 正文提取接入更强的 Readability 类算法或可配置的严格 / 宽松模式；
- 支持「保留图片」开关（当前固定移除全部媒体）；
- 增加全文搜索、目录（大纲）导航与位置记忆；
- 支持导出 Markdown / 纯文本 / PDF；
- 支持代码块高亮、表格横向滚动优化与脚注还原；
- 增加站点白名单 / 黑名单与自动进入阅读模式；
- 主题与字号支持自定义取色、行高、字体；
- 多语言界面。

## 目录结构

```
reader-no-image/
├── manifest.json         扩展清单（权限、快捷键、内容脚本注入范围）
├── background.js         后台 Service Worker：图标点击、快捷键、右键「阅读设置」入口
├── content/reader.js     内容脚本：正文提取、媒体清理、Shadow DOM 阅读视图、快捷键兜底
├── popup/                设置 / 状态弹窗（popup.html / popup.css / popup.js）
├── assets/               图标（16 / 32 / 48 / 128）
├── package.json          构建脚本读取的插件元信息
└── README.md             本说明文件
```

## 相关命令

在仓库根目录执行：

```bash
node scripts/build.mjs sync                    # 同步 shared/、vendor/ 依赖到各插件 libs/
node scripts/build.mjs package reader-no-image # 打包为 release/reader-no-image-1.2.0.zip
```
