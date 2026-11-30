# 仓库上下文与开发约束

## 目录速览

- `zh_dict.json`（~274 KB）/ `zh_patterns.json`（~76 KB）：主界面权威静态词典与动态正则句式数据源（原位保存在根目录）。
- `antigravity-zh/`：官方插件实体目录（通过 `~/.gemini/config/plugins.json` 一层目录扫描挂载），仅含 `plugin.json`、`logo.svg` 与 `sidecars/zh_cn/`（`server.mjs`、`zh_injector.mjs`、`bundle_compiler.mjs`、`page_runtime.mjs`、`version_sync.mjs`、`apply_dict_patch.mjs`、`dict_baseline.json`、`debug_relaunch.mjs`、`relaunch_worker.mjs`、`atomic_fs.mjs`）。
- `scripts/`：跨平台安装卸载核心脚本 `manage.mjs` 与维护者词典合并脚本 `promote_local_dict.mjs`。
- `state/`（已加入 `.gitignore`）：运行态自包含缓存与本地增量目录（`bundle-cache.json`、`version-meta.json`、`pending-strings.json`、`local_dict.json`、`local_patterns.json`，全部采用 `tmp + rename` 瞬时原子写，零常驻 FD）。
- `test/zh_plugin.test.mjs`：`node --test` / `agy-node --test` 单元与集成测试套件。
- `install.sh` / `uninstall.sh`（macOS & Linux）、`install.ps1` / `uninstall.ps1`（Windows）：薄壳入口，维护 `~/.gemini/config/plugins.json` 单条路径指针。
- `docs/`：架构与安全说明 `ARCHITECTURE.md` 及展示图 `docs/assets/`。

## Agent 与贡献者操作约束

1. **自包含与零侵入红线**：严禁修改原版 Antigravity 应用包或 `~/.gemini/config/config.json`；所有运行态状态、编译缓存、单测临时目录与临时脚本必须收敛在仓库 `state/` 或 `.tmp/` 内，严禁写入系统目录、`~/Library/...`、`sidecar_data` 或 `os.tmpdir()`（内置盘、外置盘均可原位闭环且零句柄锁盘）。
2. **禁止全量读取大词典**：严禁使用 `read_file` 或 `cat` 全量读取 `zh_dict.json`、`zh_patterns.json`；查询、统计或增量修改一律通过 `grep`/`rg`、`apply_dict_patch.mjs` 或 `scripts/promote_local_dict.mjs` 按需处理。
3. **零临时文件残留**：排查、测试或绘图产生的一次性脚本仅允许放在本目录 `.tmp/scratch/` 下，用完立即删除，不得留存工作区。
4. **纯粹汉化单一职责（0% 4x 费率红线）**：插件仅保留主界面简体中文翻译与客户端升级新词同步能力（唯一渲染层命名空间 `globalThis.__agyZhCN`），严禁在 `antigravity-zh/` 下添加 `agents/`、`rules/`、`skills/`、`hooks.json`、`mcp_config.json`，严禁后台未经用户点击自动调用大模型。
