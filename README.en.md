<p align="center">
  <img src="./antigravity-zh/logo.svg" alt="antigravity-zh logo" width="84" height="84" />
</p>

<h1 align="center">antigravity-zh</h1>

<p align="center">
  <strong>Zero-Invasion Simplified Chinese Localization Plugin (Official Plugin Sidecar) for Google Antigravity</strong><br/>
  Instant Toggle Without Restart · Layered Hot-Reload Dictionary · AI Self-Evolving Sync · 0% 4x Rate Risk
</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-2.2.0-2563EB?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" />
  <img alt="Platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows%20(Beta)-334155?style=flat-square" />
  <img alt="Dictionary" src="https://img.shields.io/badge/dictionary-4%2C300%2B%20entries%20%C2%B7%20840%2B%20patterns-6D28D9?style=flat-square" />
  <img alt="4x Rate Redline" src="https://img.shields.io/badge/4x%20rate%20risk-0%25%20(sidecar%20only)-059669?style=flat-square" />
</p>

---

## Why `antigravity-zh`?

Unlike `app.asar` binary patches or standalone launcher wrappers, `antigravity-zh` runs as a **pure official Antigravity Plugin Sidecar** with an **AI-powered self-evolving dictionary**:

| Feature | `app.asar` Patching | External Launcher / Daemon | **`antigravity-zh` (This Plugin)** |
| :--- | :--- | :--- | :--- |
| **Modifies Antigravity App Bundle** | Yes (unpack/overwrite) | No (replaces launch flow) | **Never** (original app & icon untouched) |
| **macOS Code Signature** | Broken | Intact | **100% Intact** |
| **Survives Client Updates** | Breaks on every update | Depends on wrapper | **Survives updates automatically** |
| **Toggle On / Off** | Restore backup + restart | Kill daemon + restart | **Native `Customize → Plugins` toggle; instant live revert to English** |
| **New UI Strings After Updates** | Waits for manual author release | Waits for manual release | **Self-evolving local AI sync with 2–4s live hot-reload** |
| **4x Rate Multiplier Risk** | None | None | **0%** (strictly `sidecars/` only — no `skills`, `rules`, `agents`, `hooks`, or `mcp`) |
| **Portable / Zero System Clutter** | Writes inside app bundle | Writes LaunchAgents / system caches | **Self-contained workspace** (works on internal or external drives, 0 open FDs) |

---

## Visual Preview

### AI Self-Evolving Dictionary Sync (0px Invisible Until Needed)

Completely hidden during normal use. When Antigravity upgrades and genuine untranslated UI strings appear, a native-styled subtle badge surfaces above **Settings** in the bottom-left sidebar. Clicking **Background Sync** invokes Antigravity's local `ConversationService/CreateConversation` without interrupting your active chat, validates & writes new entries to a gitignored local overlay (`state/local_*` — zero `git pull` conflicts), and hot-reloads the UI within 2–4 seconds:

![Version Sync Preview](./docs/assets/version-sync-card.png)

### Minimal Read-Only Status Panel & Architecture

![Status Panel Preview](./docs/assets/status-panel.png)

<details>
<summary>Expand Architecture Diagram</summary>

![Architecture Overview](./docs/assets/architecture.png)

</details>

---

## Quick Start (30 Seconds)

> Requirement: Google Antigravity 2.x (automatically reuses Antigravity's bundled `agy-node`, or falls back to system Node.js >= 22).

### macOS / Linux

```bash
git clone https://github.com/dingdingbro/antigravity-zh.git
cd antigravity-zh
./install.sh
```

### Windows (PowerShell, Beta)

```powershell
git clone https://github.com/dingdingbro/antigravity-zh.git
cd antigravity-zh
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### Enable / Disable / Uninstall

1. Open Antigravity → **Customize → Plugins** → enable **简体中文汉化 (`antigravity-zh`)**.
2. Disable the toggle anytime to immediately revert the UI back to English without restarting.
3. Uninstall cleanly (removes only the single path entry in `~/.gemini/config/plugins.json` and clears `state/`):
   - macOS / Linux: `./uninstall.sh`
   - Windows: `powershell -ExecutionPolicy Bypass -File .\uninstall.ps1`

---

## Cold-Start Behavior & Optional Zero-Flash Launch

Antigravity requires a loopback debugging port (`127.0.0.1` `DevToolsActivePort`) so the official Sidecar can attach to the verified main window.

- **Default (Zero Config)**: On a fresh cold launch without the debug flag, the sidecar performs a single gentle relaunch with cooldown/backoff protection (and automatically reuses any existing debug port or yields to peer plugins without races).
- **Optional Zero-Flash (Windows / Linux)**: Append the following flags to your Antigravity `.lnk` shortcut or `.desktop` entry to skip the initial cold-start relaunch:
  ```text
  --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
  ```

---

## Security, Privacy & Compliance

- **100% Plain-Text ESM, Zero Obfuscation, Zero External npm Dependencies**.
- **Strict Loopback & Origin Verification**: Connects strictly to `127.0.0.1` and verifies the Antigravity main window HTTPS Origin against `~/.gemini/antigravity/daemon/hub_<port>.json`. Third-party `plugin://` iframes and offline `data:text/html` dialogs are strictly rejected.
- **Zero Telemetry & Zero Unprompted LLM Calls**: No outbound network traffic. Zero model invocations occur unless you explicitly click the sync button.
- **0% 4x Rate Multiplier Compliance**: `antigravity-zh/` strictly contains only `plugin.json`, `logo.svg`, and `sidecars/` (enforced in automated CI tests).
- **Content Protection**: Skips AI Markdown responses, code blocks, Monaco editor, xterm terminals, and user input text.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) (Chinese) for full architectural details.

---

## Positioning Ahead of Official Native Chinese (Issue #1373)

This plugin is designed as a **clean, zero-invasion bridge** until Google Antigravity ships native Simplified Chinese localization. Whenever official support arrives, simply turn off the plugin and run the uninstall script for a zero-residue exit.

**Non-Goals**: Strictly scoped to Simplified Chinese UI localization and dictionary sync — no prompt hooks, no model tweaks, no extra status-bar widgets.

---

## Contributing Translations

```bash
# Promote locally AI-synced entries from state/local_* into base dictionaries for a PR
node scripts/promote_local_dict.mjs

# Run unit, regex, and compliance tests
node --test test/zh_plugin.test.mjs
```

---

## Contributors & Acknowledgments

- **Maintainer**: [@dingdingbro](https://github.com/dingdingbro)
- **AI Co-Development**: [Google Antigravity](https://antigravity.google) (co-engineered the zero-invasion official Plugin Sidecar architecture, isolated CDP runtime, self-updating dictionary loop, and automated test suite)

---

## License

Released under the [MIT License](./LICENSE).
