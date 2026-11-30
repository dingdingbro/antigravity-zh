<p align="center">
  <img src="./antigravity-zh/logo.svg" alt="antigravity-zh logo" width="84" height="84" />
</p>

<h1 align="center">antigravity-zh</h1>

<p align="center">
  <strong>零侵入官方 Plugin Sidecar 形态的 Google Antigravity 简体中文汉化插件</strong><br/>
  免重启开关即时中英还原 · 双层词典无刷热更新 · AI 词库自进化闭环 · 严守 0% 4x 费率红线
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-2.2.0-2563EB?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" />
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows%20(Beta)-334155?style=flat-square" />
  <img alt="Dictionary" src="https://img.shields.io/badge/dictionary-4%2C300%2B%20entries%20%C2%B7%20840%2B%20patterns-6D28D9?style=flat-square" />
  <img alt="4x Rate Redline" src="https://img.shields.io/badge/4x%20rate%20risk-0%25%20(sidecar%20only)-059669?style=flat-square" />
</p>

---

## 为什么选择 `antigravity-zh`？

对比市面上常见的 `app.asar` 魔改补丁与外置独立启动器，本项目坚持**官方插件原生体验**与**长期自进化词库**：

| 对比维度 | 修改 `app.asar` 方案 | 外部启动器 / 独立进程 | **`antigravity-zh`（本插件）** |
| :--- | :--- | :--- | :--- |
| **修改原版客户端应用包** | 是（解包覆写） | 否（需更换启动入口） | **零修改**（保持原版应用与原生图标） |
| **macOS 应用签名完整性** | 破坏（可能触发 Gatekeeper） | 完整 | **100% 完整** |
| **Antigravity 升级后存活** | 每次升级即失效重打 | 需维护启动脚本 | **升级自动保持生效** |
| **开关启停与还原英文** | 需还原备份并重启 | 需关停进程并重启 | **官方「自定义 → 插件」原生开关，免重启瞬间还原英文** |
| **新版本新增英文词条跟进** | 依赖作者人工日更 | 依赖作者人工日更 | **内置 AI 词库自进化闭环，一键后台静默增量补齐并热更新** |
| **触发 4x 费率红线风险** | 无 | 无 | **0%**（严禁含 `skills/`/`rules/`/`agents/`/`hooks`/`mcp`） |
| **系统目录散落与外置盘便携** | 写入应用目录 | 写入系统配置/守护进程 | **自包含零散落**（内置/外置硬盘均可原位运行，常驻 FD = 0） |

---

## 核心特性预览

### 1. 客户端升级静默检测与 AI 词库自进化

平时版本一致或无未译新词时 **0 像素完全隐形**。当 Antigravity 升级且界面实测出现未翻译英文时，在左下角「设置」正上方浮现原生风微标，点击即可通过本地 `ConversationService/CreateConversation` 发起**不打断当前对话**的后台更新会话，写入本地增量层（`state/local_*`，`git pull` 永远零冲突）并在 2~4 秒内自动无刷热生效：

![客户端升级静默检测与 AI 词库自进化预览](./docs/assets/version-sync-card.png)

### 2. 极简纯只读状态面板与全景架构

![极简纯只读状态面板预览](./docs/assets/status-panel.png)

<details>
<summary>点击展开完整自包含架构图（回环 Origin 强校验与双层词典拓扑）</summary>

![Antigravity 简体中文汉化官方 Plugin Sidecar 自包含架构](./docs/assets/architecture.png)

</details>

---

## 30 秒快速开始

> 依赖：Google Antigravity 2.x（优先自动复用客户端自带的 `agy-node`，无须单独安装 Node.js；亦可回退系统 Node.js >= 22）。

### macOS / Linux

```bash
git clone https://github.com/dingdingbro/antigravity-zh.git
cd antigravity-zh
./install.sh
```

### Windows（PowerShell，Beta）

```powershell
git clone https://github.com/dingdingbro/antigravity-zh.git
cd antigravity-zh
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### 启用与停用

1. 打开 Antigravity，进入左侧栏 **Customize → Plugins（自定义 → 插件）**，开启 **「简体中文汉化」**。
2. 如需随时恢复原版英文，直接在同一页面关闭该插件开关即可**免重启无刷还原**。
3. 彻底卸载（仅移除 `~/.gemini/config/plugins.json` 中本目录的单条注册指针并清理 `state/` 缓存，不删除仓库源码）：
   - macOS / Linux：`./uninstall.sh`
   - Windows：`powershell -ExecutionPolicy Bypass -File .\uninstall.ps1`

---

## 冷启动说明与可选「零闪启」配置

Antigravity 需开启本地回环调试通道（`127.0.0.1` `DevToolsActivePort`）供官方 Sidecar 挂载渲染层翻译。

- **默认开箱行为（零配置）**：首次从系统图标冷启动 Antigravity 且尚未携带调试参数时，插件会在极短延迟后自动温和重拉一次客户端补齐本地回环参数（自带冷却锁与失败退避保护，绝不死循环；若已有其他同行插件开启了调试端口则直接复用、零重复重启）。
- **可选：Windows / Linux 原生「零闪启」配置**：在 Antigravity 桌面/开始菜单快捷方式（`.lnk`）或 `.desktop` 文件的启动命令后追加以下参数，即可跳过首次冷启重拉：
  ```text
  --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
  ```

---

## 安全、隐私与合规说明

我们深知涉及本地 CDP 注入的开源工具需要最高级别的透明度和可审计性：

1. **100% 纯文本源码、零混淆、零外部依赖**：全部运行时由不到千行标准 ESM JavaScript 编写，可直接逐行审计。
2. **严格回环与 Origin 校验**：仅访问 `127.0.0.1` 本地调试端口，并对照 `~/.gemini/antigravity/daemon/hub_<port>.json` 强校验 Antigravity 主窗口 HTTPS Origin，严格拒绝注入第三方插件 `iframe`（`plugin://`）与离线弹窗（`data:text/html`）。
3. **零遥测、零外联、零后台自动调模型**：插件本身不向任何第三方服务器发送请求；在您主动点击「后台静默更新词库」前，产生 **0 次**大模型调用。
4. **0% 触发 4x 费率红线**：插件包 `antigravity-zh/` 仅含 `plugin.json`、`logo.svg` 与 `sidecars/`，CI 自动校验严禁存在 `agents/`、`rules/`、`skills/`、`hooks.json` 或 `mcp_config.json`。
5. **跳过敏感内容区**：明确跳过 AI 回复 Markdown 正文、代码/快捷键标签、Monaco 编辑器、内置终端与用户输入文本，仅翻译界面控件文案。

更多技术细节请参阅 [架构设计与安全模型说明](./docs/ARCHITECTURE.md)。

---

## 关于官方原生中文（Issue #1373）与项目边界

- **项目定位**：在 Google Antigravity 推出官方原生简体中文支持之前，提供一个**零侵入、零残留、可随时无痛退场**的高质量社区过渡方案。当未来官方上线原生中文时，只需在插件页关闭并执行卸载脚本，系统不会留下任何历史残留。
- **Non-Goals（明确不做清单）**：为保持极致稳定、极低维护成本并死守 0% 4x 费率红线，本插件**只做主界面简体中文翻译与词库同步**，不集成模型参数修改、上下文底栏小组件、Hook 拦截或 Prompt 注入等无关功能。

---

## 贡献译文与本地开发

- **日常自定义译文**：修改 `zh_dict.json` / `zh_patterns.json` 或通过 AI 同步写入 `state/local_dict.json` 后，保存 **2~4 秒内自动无刷热生效**，无需重启客户端。
- **将本地 AI 同步词条提交 PR 回馈社区**：
  ```bash
  # 将 state/local_dict.json 与 state/local_patterns.json 校验并合入主词典
  node scripts/promote_local_dict.mjs

  # 运行自动化单元与合规红线测试
  node --test test/zh_plugin.test.mjs
  ```
- 若发现漏翻或更地道的中文表达，也欢迎直接提交 [漏翻词条反馈 Issue](./.github/ISSUE_TEMPLATE/missing-translations.yml)（可直接粘贴 `state/pending-strings.json` 内容）。

---

## 贡献与致谢

- **维护者**：[@dingdingbro](https://github.com/dingdingbro)
- **AI 协作开发**：[Google Antigravity](https://antigravity.google)（协同完成官方 Plugin Sidecar 零侵入架构、CDP 隔离注入引擎、AI 词库自进化闭环与测试套件）

---

## 开源协议

基于 [MIT License](./LICENSE) 开源。
