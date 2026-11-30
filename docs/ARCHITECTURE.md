# 架构设计与安全模型说明（Architecture & Security）

本文档说明 `antigravity-zh` 如何以 **零侵入官方 Plugin Sidecar** 形态完成 Google Antigravity 主界面简体中文汉化、双层词典无刷热更新与客户端升级后的 AI 词库自进化闭环。

---

## 一、全景架构

![Antigravity 简体中文汉化官方 Plugin Sidecar 自包含架构](./assets/architecture.png)

### 核心组件职责

| 路径 | 职责 |
| :--- | :--- |
| `zh_dict.json` / `zh_patterns.json` | 根目录权威静态词典（4,300+ 条）与动态正则句式（840+ 条），受 Git 跟踪 |
| `antigravity-zh/plugin.json` & `sidecars/zh_cn/sidecar.json` | 官方插件元数据与 Sidecar 声明（严格仅含 `sidecars/`，零多余扩展能力） |
| `antigravity-zh/sidecars/zh_cn/server.mjs` | Sidecar 进程入口：启动即释放工作目录句柄（`cwd` 安全切换，常驻 FD = 0），托管纯只读状态面板 |
| `antigravity-zh/sidecars/zh_cn/bundle_compiler.mjs` | 基于 `statSync`（零 `fs.watch` 句柄）的 SHA-256 词库编译器，支持 `权威词典 + state/local_*` 双层叠加与 2~4 秒无刷热更新 |
| `antigravity-zh/sidecars/zh_cn/zh_injector.mjs` | 回环 `127.0.0.1` CDP 注入器：校验 `hub_<port>.json` 主窗口 Origin，通过 `Page.addScriptToEvaluateOnNewDocument` 首帧零闪挂载 |
| `antigravity-zh/sidecars/zh_cn/page_runtime.mjs` | 独立挂载于 `globalThis.__agyZhCN` 的渲染层运行时：纯翻译 UI / 提示属性 / 右键菜单，支持 `dispose()` 免重启还原英文 |
| `antigravity-zh/sidecars/zh_cn/version_sync.mjs` | 客户端版本升级比对、未译新词捕获、本地 `ConversationService/CreateConversation` 后台更新调度与 `GetConversation` 防卡死轮询 |
| `antigravity-zh/sidecars/zh_cn/apply_dict_patch.mjs` | 零依赖词典校验合并脚本：拦截非法 JSON/正则，默认原子写入 `state/local_*`（零 `git pull` 冲突） |
| `antigravity-zh/sidecars/zh_cn/debug_relaunch.mjs` & `relaunch_worker.mjs` | 优先复用已有 `DevToolsActivePort`；仅在冷启动缺少调试端口时按需温和重拉（带冷却、退避与同行插件礼让锁） |
| `scripts/manage.mjs` & `scripts/promote_local_dict.mjs` | 跨三端（macOS / Linux / Windows）安装卸载核心脚本与维护者一键合入主词典脚本 |

---

## 二、安全、隐私与 0% 4x 费率合规模型

1. **零侵入原版客户端**：不解包 `app.asar`、不修改 `Info.plist` / 应用签名、不改写 `~/.gemini/config/config.json`，不在系统级安装 `LaunchAgent` 或后台常驻守护进程。
2. **严格仅注入已校验主窗口**：
   - 仅访问 `127.0.0.1` 本地回环 `DevToolsActivePort`；
   - 通过读取本地 `~/.gemini/antigravity/daemon/hub_<port>.json` 校验主窗口 HTTPS Origin，**严格拒绝** `plugin://` 第三方插件 `iframe` 与独立离线 `data:text/html` 弹窗。
3. **0% 触发 4x 费率红线**：
   - `antigravity-zh/` 目录仅保留 `plugin.json`、`logo.svg` 与 `sidecars/`；
   - 严禁包含 `agents/`、`rules/`、`skills/`、`hooks.json` 或 `mcp_config.json`（自动化 CI 强制校验）；
   - 日常运行期间 **0 次自动大模型调用**；仅当用户主动点击展开卡中的「后台静默更新词库」时，才通过本地 `ConversationService/CreateConversation` 发起一次后台同步会话。
4. **自包含与零句柄锁盘**：
   - 所有编译缓存（`state/bundle-cache.json`）、本地增量词库（`state/local_dict.json` / `state/local_patterns.json`）与版本同步状态均以 `writeFileSync(tmp) + renameSync(tmp, target)` 瞬时原子替换；
   - Sidecar 进程启动后立即切换工作目录（POSIX 切至 `/`，Windows 切至系统根目录），常驻打开文件句柄数为 `0`——即使仓库存放于外置固态移动硬盘，亦可随时安全推出。

---

## 三、双层词典与 AI 词库自进化闭环

![客户端升级静默检测与 AI 词库自进化预览](./assets/version-sync-card.png)

### 触发与防干扰设计
- **平时 0 像素完全隐形**：仅当 `当前客户端版本 !== state/version-meta.json.adaptedVersion` **且** 界面实测捕获到至少 1 条过滤后的真实未译 UI 英文（且当前版本未被点击「忽略此版」）时，才在左侧栏底部 `[data-testid="settings-button"]` 正上方渲染原生风静默微标。
- **三重防遮挡**：DOM 原位上置于「设置」按钮上方；悬停展开卡固定向右跨栏弹出；打开 `/settings` 设置页或 `[role="dialog"]` 对话框时自动隐身。
- **零 `git pull` 冲突**：AI 后台更新通过 `apply_dict_patch.mjs` 默认写入 `.gitignore` 隔离的 `state/local_dict.json` 与 `state/local_patterns.json`，2~4 秒内自动叠加编译并无刷热更新页面译文；未来运行 `git pull` 拉取上游词库更新永远不会发生合并冲突。维护者或贡献者可通过 `node scripts/promote_local_dict.mjs` 一键将本地增量规范合入主词典提交 PR。

---

## 四、极简纯只读状态面板

![极简纯只读状态面板预览](./assets/status-panel.png)

---

## 五、翻译边界

- **翻译范围**：经 `hub_<port>.json` 校验通过的 Antigravity 主界面窗口文本、占位与提示属性（`placeholder` / `title` / `aria-label` / `alt` / `data-placeholder`）以及主窗口内组装的右键上下文菜单标签。
- **显式跳过保护区**：AI 回复 Markdown 正文（`[data-markdown-root]`）、代码与快捷键标签（`code` / `pre` / `kbd`）、Monaco 代码编辑器（`.monaco-editor`）、内置终端（`.xterm`）、用户输入框正文（`textarea` / `[contenteditable="true"]`）、第三方插件独立 `iframe`（`plugin://`）及系统原生顶部菜单栏/Dock 菜单。
