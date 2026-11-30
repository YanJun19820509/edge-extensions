# Edge 扩展插件总工程

多插件单仓库（monorepo）。每个插件独立开发、独立打包、独立发布，共用配置与第三方库统一放在仓库顶层。

## 目录结构

```
edge-extension/
├─ plugins/                  # 插件目录，一个插件一个子目录（npm workspaces 成员）
│  └─ <plugin-name>/         # 见下方「单个插件目录规范」
├─ shared/                   # 插件间共用的自研代码与配置（打包时注入到插件）
│  ├─ js/                    # 公共 JS 工具函数
│  └─ config/                # 公共配置（默认设置、常量、文案表等）
├─ vendor/                   # 第三方库原始文件（只读，不直接在插件里引用）
├─ scripts/
│  └─ build.mjs              # 同步（调试注入）与打包脚本
├─ release/                  # 打包产物：<插件目录名>-<版本>.zip（不入库）
├─ package.json              # 根配置：workspaces、脚本、公共 devDependencies
├─ .editorconfig
└─ .gitignore
```

## 单个插件目录规范

```
plugins/<plugin-name>/
├─ manifest.json             # MV3 清单，必须位于插件根目录
├─ background.js             # Service Worker（按需）
├─ content/                  # 内容脚本
├─ popup/                    # popup.html + css + js
├─ options/                  # 选项页（按需）
├─ js/                       # 插件自身业务代码
├─ assets/                   # 图标、图片等静态资源
├─ libs/                     # 由脚本注入的 shared/ 与 vendor/（自动生成，git 忽略，勿手改）
└─ package.json              # 名称、版本、注入声明
```

## 命名与代码约定

- 插件目录名使用 kebab-case（如 `tab-group-manager`），只允许小写字母、数字、连字符。
- 安装包命名固定为 `<插件目录名>-<manifest.version>.zip`，版本以 `manifest.json` 的 `version` 为准。
- 插件目录内代码保持「原生 JS + 无构建」，浏览器「加载解压缩的扩展」即可调试，不引入打包器。
- 列表、常量等可复用配置放 `shared/`；同一份代码被两个以上插件使用时应上移到 `shared/`.

## 共用代码与第三方库的使用

插件不跨目录引用文件（扩展根目录即插件目录），因此 `shared/`、`vendor/` 由脚本注入到插件内：

1. 在插件 `package.json` 中声明需要注入的文件：

```json
{
  "name": "tab-group-manager",
  "version": "1.0.0",
  "private": true,
  "extension": {
    "shared": ["js/browser.js"],
    "vendor": ["dayjs/dayjs.min.js"]
  }
}
```

2. 注入后的访问路径：

```
libs/shared/js/browser.js
libs/vendor/dayjs/dayjs.min.js
```

## 常用命令

```bash
npm install                 # 首次安装（仅根目录，用于打包依赖）
npm run sync                # 把 shared/、vendor/ 注入各插件 libs/，然后可在 Edge 中加载 plugins/<name> 调试
npm run package             # 打包全部插件到 release/
npm run package -- <name>   # 只打包指定插件
```

## 打包内容规则

- 打包时以插件目录为扩展根，产物内的 `manifest.json` 位于 zip 根层。
- 自动排除：`node_modules/`、`libs/`（重新注入）、`package.json`、`*.md`、`*.zip`、`*.log`、`.git/`、`.vscode/`。
- 注入的 `shared/`、`vendor/` 会写入 `libs/` 并一并打入安装包。
- 临时 staging 目录 `release/.staging/` 在打包结束后自动清理。

## 新增插件步骤

1. 在 `plugins/` 下新建 kebab-case 目录，放入 `manifest.json`、`package.json`（含 `extension` 注入声明）。
2. 运行 `npm install` 让 workspaces 识别新成员（可选，无独立依赖时可跳过）。
3. 开发调试：`npm run sync` 后加载 `plugins/<name>`；发布：`npm run package -- <name>`。
