/**
 * In-page Chinese localization runtime injected via loopback CDP (`127.0.0.1`).
 * Completely self-contained inside `mountZhCN`; mounts exclusively on `globalThis.__agyZhCN`.
 * Never touches foreign plugin Shadow DOM hosts, `window.fetch`, or host DOM events.
 */
export function mountZhCN(ownerTs, bundleHash, D, rawPatterns) {
  if (globalThis.__agyZhCN?.owner > ownerTs) return 'superseded';
  if (globalThis.__agyZhCN?.owner === ownerTs && globalThis.__agyZhCN?.hash === bundleHash) {
    return true;
  }

  try {
    globalThis.__agyZhCN?.dispose?.();
  } catch {}

  try {
    if (Array.isArray(window.__agZH_observers)) {
      for (const o of window.__agZH_observers) {
        try { o.disconnect(); } catch {}
      }
    } else if (window.__agZH_observer) {
      try { window.__agZH_observer.disconnect(); } catch {}
    }
    delete window.__agZH;
    delete window.__agZH_tr;
    delete window.__agZH_observer;
    delete window.__agZH_observers;
    delete window.__agZH_fullVer;
    delete window.__agZH_trVer;
  } catch {}

  const P = rawPatterns.map(([s, r]) => [new RegExp(s), r]);
  P.push(
    [/^(\d+)s ago$/, '$1 秒前'],
    [/^(\d+)m ago$/, '$1 分钟前'],
    [/^(\d+)h ago$/, '$1 小时前'],
    [/^(\d+)d ago$/, '$1 天前'],
    [/^(\d+)w ago$/, '$1 周前'],
    [/^(\d+)mo ago$/, '$1 个月前'],
    [/^(\d+)y ago$/, '$1 年前'],
  );

  const BEFORE_CODE = {
    Type: '输入',
    Press: '按',
    Run: '运行',
    Use: '使用',
    or: '或',
    and: '和',
  };

  const SKIP = [
    'script',
    'style',
    'code',
    'pre',
    'kbd',
    '[data-markdown-root]',
    '.xterm',
    '.monaco-editor',
    '[data-agzh-skip]',
    '[data-agy-zh-skip]',
    '#agy-mini-bar-auto-host',
    '#agy-mini-bar-host',
    '#agy-zh-update-host',
  ].join(',');

  const SKIP_TEXT = 'textarea,[contenteditable="true"]';
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-placeholder'];
  const INLINE_TAGS = new Set(['SPAN', 'MARK', 'B', 'STRONG', 'EM', 'I', 'U', 'SMALL', 'S']);
  const NON_FLOW_DISPLAY = /^(?:flex|inline-flex|grid|inline-grid|table|table-row)$/;
  const HL_CLASS_RE = /highlight|match|mark|accent|primary|blue|sky|indigo|cyan|yellow|amber|font-(?:medium|semibold|bold)|bg-/i;

  // Proper nouns & technical tokens intentionally kept in English (never flagged as untranslated UI)
  const PROPER_NOUN_RE =
    /^(?:Antigravity|Google|Gemini(?:\s+[\w.()-]+)*|Claude(?:\s+[\w.()-]+)*|GPT(?:-[\w.()-]+|\s+[\w.()-]+)*|MiniMax(?:\s+[\w.()-]+)*|OpenAI|Anthropic|GitHub|GitLab|Bitbucket|Jira|Confluence|Linear|ClickUp|Figma|Canva|Cloudflare|Netlify|Databricks|Looker|Auth0|Bigin|SonarQube|Grafana(?:\s+\w+)?|Tavily|Nord|macOS|Windows|Linux|Passkeys?|Turbo|Swarm|MCP|SSH|JSON|YAML|CSV|PDF|HTML|CSS|URL|URI|API|CLI|IDE|SDK|SQL|HTTP|HTTPS|TCP|UDP|UTF-8|ASCII|Token|Tokens|Agent|Agents|Pro|Flash|High|Medium|Low|OK)$/i;
  const UI_SINGLE_WORD_PARENTS = new Set(['BUTTON', 'LABEL', 'TH', 'H1', 'H2', 'H3', 'H4', 'SUMMARY']);

  const ORIG = new WeakMap();
  const ORIG_ATTR = new WeakMap();
  const MERGED = new WeakSet();
  const observedSet = new WeakSet();
  const observedRoots = [];
  const LONG_KEYS = Object.keys(D).filter(k => k.length >= 30);
  const SNIPPET_CACHE = new Map();

  const seenUntranslated = new Set();
  const queuedUntranslated = [];

  let disposed = false;
  let textCount = 0;
  let attrCount = 0;
  let readyListenerAttached = false;
  let pendingAction = null;
  let versionState = {
    mismatch: false,
    shouldShow: false,
    appVersion: '',
    adaptedVersion: '',
    updating: false,
    updateStalled: false,
    startFailed: false,
    lastError: '',
    updateConversationId: '',
    fallbackPrompt: '',
    untranslatedCount: 0,
    samples: [],
  };

  const prevDocLang = document.documentElement ? document.documentElement.getAttribute('lang') : null;

  const esc = s =>
    String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const look = s => D[s] ?? D[s.charAt(0).toUpperCase() + s.slice(1)];

  function bySnippet(t) {
    const hasLead = /^(\.\.\.|\u2026)/.test(t);
    const hasTrail = /(\.\.\.|\u2026)$/.test(t);
    if (!hasLead && !hasTrail) return undefined;
    if (SNIPPET_CACHE.has(t)) return SNIPPET_CACHE.get(t);
    let core = t;
    if (hasLead) core = core.replace(/^(\.\.\.|\u2026)/, '');
    if (hasTrail) core = core.replace(/(\.\.\.|\u2026)$/, '');
    core = core.trim();
    if (core.length < 24) return undefined;
    const minLen = hasLead ? core.length + 1 : core.length + 3;
    let found;
    let ambiguous = false;
    if (hasLead && !hasTrail) {
      for (let i = 0; i < LONG_KEYS.length; i++) {
        const k = LONG_KEYS[i];
        if (k.length < minLen || !k.endsWith(core)) continue;
        const v = D[k];
        if (found === undefined) found = v;
        else if (found !== v) {
          found = undefined;
          ambiguous = true;
          break;
        }
      }
    }
    if (found === undefined && !ambiguous) {
      for (let i = 0; i < LONG_KEYS.length; i++) {
        const k = LONG_KEYS[i];
        if (k.length < minLen) continue;
        const hit = hasLead ? k.includes(core) : k.startsWith(core);
        if (!hit) continue;
        const v = D[k];
        if (found === undefined) found = v;
        else if (found !== v) {
          found = undefined;
          break;
        }
      }
    }
    if (SNIPPET_CACHE.size > 512) SNIPPET_CACHE.clear();
    SNIPPET_CACHE.set(t, found);
    return found;
  }

  function byPattern(t) {
    for (const [re, rep] of P) {
      const m = t.match(re);
      if (!m) continue;
      let ok = true;
      const out = rep.replace(/\{\$(\d)\}|\$(\d)/g, (_, strict, raw) => {
        if (raw) return m[raw] ?? '';
        const v = look(m[strict] ?? '');
        if (v === undefined) ok = false;
        return v ?? '';
      });
      if (!ok) continue;
      if (/\{\$/.test(rep) || t.length <= 200) return out;
      let capLen = 0;
      for (let i = 1; i < m.length; i++) capLen += m[i] ? m[i].length : 0;
      if (t.length <= 400 && t.length - capLen >= 80) return out;
    }
    return undefined;
  }

  function tr(s, node, staticOnly) {
    const t = s.trim();
    if (!t || t.length > 1500 || !/[A-Za-z]/.test(t)) return null;
    let z;
    if (!staticOnly) {
      let next = node && node.nextSibling;
      while (next && next.nodeType === 3 && !next.data.trim()) next = next.nextSibling;
      if (next && next.nodeType === 1 && /^(CODE|KBD)$/.test(next.tagName)) z = BEFORE_CODE[t];
    }
    if (z === undefined) z = D[t];
    if (z === undefined && !staticOnly) z = byPattern(t);
    if (z === undefined) z = bySnippet(t);
    if (z === undefined) return null;
    const i = s.indexOf(t);
    return s.slice(0, i) + z + s.slice(i + t.length);
  }

  function isUserContentArea(el) {
    if (!el || !el.closest) return false;
    // Skip sidebar project/conversation history scroll area, chat links, and model selector
    if (
      el.closest(
        'a[href^="/c/"], [data-testid="model-selector-trigger"], [role="option"], [data-lexical-editor]',
      )
    ) {
      return true;
    }
    const scrollBox = el.closest('.overflow-y-auto');
    if (scrollBox && scrollBox.getBoundingClientRect && scrollBox.getBoundingClientRect().right <= 280) {
      return true;
    }
    return false;
  }

  function recordUntranslatedIfGenuineUi(raw, contextEl, isAttr = false) {
    if (!versionState.mismatch || seenUntranslated.size >= 200) return;
    const t = String(raw || '').trim();
    if (t.length < 3 || t.length > 120) return;
    if (seenUntranslated.has(t)) return;
    if (!/^[A-Z]/.test(t) || /[\u4e00-\u9fff]/.test(t)) return;
    if (/[\/\\_{}\[\]<>=@#$`|~^]/.test(t) || /\.[a-z0-9]{1,5}$/i.test(t)) return;
    if (/^v?\d+\.\d+/i.test(t) || /\b(?:tok\/s|ms|KB|MB|GB)\b/.test(t)) return;
    if (/^[A-Z][a-z]+[A-Z]\w*$/.test(t) || /^[A-Z0-9-]+$/.test(t)) return;
    if (PROPER_NOUN_RE.test(t)) return;
    if (contextEl && isUserContentArea(contextEl)) return;

    const hasSpace = /\s/.test(t);
    if (hasSpace) {
      if (!/^[A-Z][A-Za-z0-9'()-]*(?:\s+[A-Za-z0-9'(),.:/-]+)+[.…?:!]*$/.test(t)) return;
    } else {
      if (!/^[A-Z][a-z]{2,24}[.…?:]*$/.test(t)) return;
      if (!isAttr) {
        const tag = contextEl?.tagName || '';
        const role = contextEl?.getAttribute?.('role') || '';
        if (!UI_SINGLE_WORD_PARENTS.has(tag) && !['tab', 'menuitem', 'button'].includes(role)) return;
      }
    }

    seenUntranslated.add(t);
    queuedUntranslated.push(t);
  }

  const baseArrayMap = Array.prototype.__agZH_origMap || Array.prototype.map;
  const patchedArrayMap = function (fn, thisArg) {
    const res = baseArrayMap.call(this, fn, thisArg);
    if (
      !disposed &&
      res.length > 0 &&
      res[0] &&
      typeof res[0] === 'object' &&
      (('accelerator' in res[0] && 'label' in res[0]) ||
        (res[0].type === 'separator' &&
          res.some(item => item && typeof item === 'object' && 'accelerator' in item && 'label' in item)))
    ) {
      for (let i = 0; i < res.length; i++) {
        const item = res[i];
        if (item && typeof item === 'object' && typeof item.label === 'string') {
          const r = tr(item.label);
          if (r !== null && r !== item.label) item.label = r;
        }
      }
    }
    return res;
  };
  Array.prototype.map = patchedArrayMap;

  const isForeignSkippedHost = el =>
    Boolean(
      el &&
        (el.id === 'agy-mini-bar-auto-host' ||
          el.id === 'agy-mini-bar-host' ||
          el.id === 'agy-zh-update-host'),
    );

  const skipped = el => Boolean(el && (isForeignSkippedHost(el) || (el.closest && el.closest(SKIP))));

  function rawText(tn) {
    const rec = ORIG.get(tn);
    return rec && tn.data === rec.trans && (!rec.owner || rec.owner.contains(tn)) ? rec.orig : tn.data;
  }

  function setText(tn, orig, trans, owner) {
    if (!ORIG.has(tn)) textCount++;
    ORIG.set(tn, { orig, trans, owner });
    if (tn.data !== trans) tn.data = trans;
  }

  function doText(n) {
    const p = n.parentElement;
    if (skipped(p) || (p && p.closest(SKIP_TEXT))) return;
    const rec = ORIG.get(n);
    if (rec) {
      if (n.data === rec.trans) {
        if (!rec.owner || rec.owner.contains(n)) return;
        n.data = rec.orig;
      }
      ORIG.delete(n);
    }
    const orig = n.data;
    const r = tr(orig, n);
    if (r !== null && r !== orig) {
      setText(n, orig, r, null);
    } else if (r === null) {
      recordUntranslatedIfGenuineUi(orig, p, false);
    }
  }

  function collectInline(el) {
    if (!el || el.nodeType !== 1 || el.childNodes.length < 2) return null;
    if (skipped(el) || el.closest(SKIP_TEXT)) return null;
    const nodes = [];
    const childEls = [];
    function visit(cur, depth) {
      for (let c = cur.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          nodes.push(c);
          if (nodes.length > 128) return false;
        } else if (c.nodeType === 1) {
          if (depth >= 3 || childEls.length >= 64) return false;
          if (!INLINE_TAGS.has(c.tagName) || MERGED.has(c)) return false;
          if (c.matches(SKIP) || c.matches(SKIP_TEXT)) return false;
          if (c.hasAttribute('role') || c.hasAttribute('tabindex')) return false;
          childEls.push(c);
          if (!visit(c, depth + 1)) return false;
        } else if (c.nodeType !== 8) {
          return false;
        }
      }
      return true;
    }
    return visit(el, 0) && nodes.length >= 2 ? { nodes, childEls } : null;
  }

  function isInlineFlow(el, childEls) {
    if (typeof getComputedStyle !== 'function' || !el.isConnected) return true;
    const d = getComputedStyle(el).display;
    if (d && NON_FLOW_DISPLAY.test(d)) return false;
    for (let i = 0; i < childEls.length; i++) {
      const cd = getComputedStyle(childEls[i]).display;
      if (cd && cd !== 'inline') return false;
    }
    return true;
  }

  function nodePriority(el, tn) {
    const p = tn.parentNode;
    if (p === el) return 0;
    if (!p || p.nodeType !== 1) return 4;
    if (p.tagName === 'MARK' || p.tagName === 'B' || p.tagName === 'STRONG') return 3;
    const cls = typeof p.className === 'string' ? p.className : '';
    const hasStyle = p.hasAttribute('style');
    if (p.tagName === 'SPAN' && !cls && !hasStyle) return 1;
    if (!hasStyle && !HL_CLASS_RE.test(cls)) return 2;
    return 3;
  }

  function pickHostNode(el, nodes, raws) {
    let best = 0;
    let bestPrio = 99;
    let bestLen = -1;
    for (let i = 0; i < nodes.length; i++) {
      const len = raws[i].trim().length;
      const prio = nodePriority(el, nodes[i]) + (len === 0 ? 10 : 0);
      if (prio < bestPrio || (prio === bestPrio && prio >= 2 && len > bestLen)) {
        best = i;
        bestPrio = prio;
        bestLen = len;
      }
    }
    return best;
  }

  function restoreOwned(el) {
    if (!MERGED.has(el)) return;
    MERGED.delete(el);
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const restored = [];
    while (w.nextNode()) {
      const tn = w.currentNode;
      const rec = ORIG.get(tn);
      if (rec && rec.owner === el) {
        if (tn.data === rec.trans) tn.data = rec.orig;
        ORIG.delete(tn);
        restored.push(tn);
      }
    }
    for (let i = 0; i < restored.length; i++) doText(restored[i]);
  }

  function doMerged(el) {
    const info = collectInline(el);
    if (!info) {
      if (MERGED.has(el)) restoreOwned(el);
      return false;
    }
    const { nodes, childEls } = info;
    for (let i = 0; i < nodes.length; i++) {
      const rec = ORIG.get(nodes[i]);
      if (rec && rec.owner && rec.owner !== el && nodes[i].data === rec.trans && rec.owner.contains(nodes[i])) {
        return false;
      }
    }
    const raws = new Array(nodes.length);
    let combined = '';
    for (let i = 0; i < nodes.length; i++) {
      const r = rawText(nodes[i]);
      raws[i] = r;
      combined += r;
    }
    const translated = tr(combined, null, true);
    if (translated === null || translated === combined || !isInlineFlow(el, childEls)) {
      if (MERGED.has(el)) restoreOwned(el);
      return false;
    }
    const hostIdx = pickHostNode(el, nodes, raws);
    MERGED.add(el);
    for (let i = 0; i < nodes.length; i++) {
      setText(nodes[i], raws[i], i === hostIdx ? translated : '', el);
    }
    return true;
  }

  function queueAncestors(el, set) {
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 4; depth++) {
      if (skipped(cur) || cur.closest(SKIP_TEXT)) break;
      set.add(cur);
      if (!INLINE_TAGS.has(cur.tagName)) break;
      cur = cur.parentElement;
    }
  }

  function doEl(el) {
    let attrMap = ORIG_ATTR.get(el);
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v) continue;
      const existing = attrMap?.get(a);
      if (existing && v === existing.trans) continue;
      const r = tr(v);
      if (r !== null && r !== v) {
        if (!attrMap) {
          attrMap = new Map();
          ORIG_ATTR.set(el, attrMap);
        }
        if (!existing) attrCount++;
        attrMap.set(a, { orig: v, trans: r });
        el.setAttribute(a, r);
      } else {
        if (existing) attrMap.delete(a);
        if (r === null && (a === 'placeholder' || a === 'aria-label' || a === 'title')) {
          recordUntranslatedIfGenuineUi(v, el, true);
        }
      }
    }
  }

  function walk(root) {
    if (disposed || !root) return;
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (skipped(root)) return;
      doEl(root);
      doMerged(root);
      if (root.shadowRoot && !isForeignSkippedHost(root)) observe(root.shadowRoot);
    }
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n =>
        n.nodeType === 1 && (isForeignSkippedHost(n) || n.matches(SKIP))
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    while (w.nextNode()) {
      const n = w.currentNode;
      if (n.nodeType === 3) {
        doText(n);
      } else {
        doEl(n);
        doMerged(n);
        if (n.shadowRoot && !isForeignSkippedHost(n)) observe(n.shadowRoot);
      }
    }
  }

  // =========================================================================
  // Subtle Native-Styled Version Sync Badge & Right-Side Non-Conflicting Card
  // =========================================================================
  let updateHost = null;
  let updateShadow = null;
  let hoverOpen = false;
  let hoverHideTimer = null;
  let localOptimisticUpdating = false;

  function findSettingsButton() {
    if (typeof document?.querySelector !== 'function') return null;
    return document.querySelector('[data-testid="settings-button"]');
  }

  function isSettingsUiActive() {
    try {
      const path = String(location?.pathname || '');
      if (path.startsWith('/settings')) return true;
      if (typeof document?.querySelector === 'function' && document.querySelector('[role="dialog"]')) {
        return true;
      }
    } catch {}
    return false;
  }

  function destroyUpdateWidget() {
    clearTimeout(hoverHideTimer);
    clearTimeout(copiedResetTimer);
    hoverOpen = false;
    if (updateHost) {
      try { updateHost.remove(); } catch {}
      updateHost = null;
      updateShadow = null;
    }
  }

  function ensureUpdateWidgetMounted() {
    if (disposed || !versionState.shouldShow || isSettingsUiActive()) {
      destroyUpdateWidget();
      return;
    }
    const settingsBtn = findSettingsButton();
    const footer = settingsBtn?.parentElement;
    if (!settingsBtn || !footer) {
      destroyUpdateWidget();
      return;
    }
    const btnRect = settingsBtn.getBoundingClientRect?.();
    if (btnRect && (btnRect.width < 80 || btnRect.height <= 0)) {
      destroyUpdateWidget();
      return;
    }

    if (!updateHost) {
      updateHost = document.createElement('div');
      updateHost.id = 'agy-zh-update-host';
      updateHost.setAttribute('data-agy-zh-skip', 'true');
      updateHost.style.cssText = 'display:block;width:100%;margin:0 0 2px 0;padding:0;';
      updateShadow = updateHost.attachShadow({ mode: 'open' });
      updateShadow.innerHTML = `
        <style>
          :host { all: initial; display: block; width: 100%; }
          * { box-sizing: border-box; }
          @keyframes zhPulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.38; }
          }
          .zh-row {
            width: 100%;
            height: 30px;
            padding: 0 8px;
            border-radius: 8px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            cursor: pointer;
            user-select: none;
            font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", system-ui, sans-serif;
            font-size: 13px;
            line-height: 1;
            color: var(--secondary-foreground, #3F3F46);
            background: transparent;
            transition: background-color 0.14s ease, color 0.14s ease;
          }
          .zh-row:hover, .zh-row[data-open="true"] {
            background: var(--sidebar-muted, rgba(10, 10, 12, 0.045));
            color: var(--foreground, #0A0A0C);
          }
          .zh-left {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            min-width: 0;
          }
          .zh-dot {
            width: 6.5px;
            height: 6.5px;
            border-radius: 50%;
            background: var(--primary, #2F75C3);
            flex-shrink: 0;
          }
          .zh-dot[data-updating="true"] {
            animation: zhPulse 1.5s infinite ease-in-out;
          }
          .zh-lbl {
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          .zh-chip {
            font-size: 11px;
            font-weight: 500;
            padding: 2.5px 7px;
            border-radius: 999px;
            white-space: nowrap;
            font-variant-numeric: tabular-nums;
            color: var(--primary, #2F75C3);
            background: color-mix(in srgb, var(--primary, #2F75C3) 11%, transparent);
          }
          .zh-card {
            position: fixed;
            z-index: 999990;
            width: 316px;
            padding: 13px 14px;
            border-radius: 12px;
            background: color-mix(in srgb, var(--card, #FFFFFF) 96%, transparent);
            backdrop-filter: blur(18px);
            -webkit-backdrop-filter: blur(18px);
            border: 1px solid color-mix(in srgb, var(--foreground, #0A0A0C) 10%, transparent);
            box-shadow: 0 12px 32px -8px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0, 0, 0, 0.06);
            color: var(--foreground, #0A0A0C);
            font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", system-ui, sans-serif;
            font-size: 12px;
            line-height: 1.45;
            font-variant-numeric: tabular-nums;
          }
          .zh-card[hidden] { display: none; }
          .zh-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-bottom: 5px;
          }
          .zh-title {
            font-size: 13px;
            font-weight: 600;
          }
          .zh-ver {
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 10.5px;
            padding: 2px 6px;
            border-radius: 6px;
            color: var(--muted-foreground, #71717A);
            background: color-mix(in srgb, var(--foreground, #71717A) 7%, transparent);
            white-space: nowrap;
          }
          .zh-sub {
            font-size: 11.5px;
            color: var(--muted-foreground, #71717A);
            margin-bottom: 8px;
          }
          .zh-list {
            padding: 7px 9px;
            margin-bottom: 10px;
            border-radius: 9px;
            background: var(--sidebar, rgba(10, 10, 12, 0.03));
            border: 1px solid var(--border, rgba(10, 10, 12, 0.06));
            display: flex;
            flex-direction: column;
            gap: 4px;
          }
          .zh-item {
            display: flex;
            align-items: center;
            gap: 7px;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 11px;
            color: var(--secondary-foreground, #3F3F46);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          .zh-item i {
            width: 4px;
            height: 4px;
            border-radius: 50%;
            background: var(--primary, #2F75C3);
            flex-shrink: 0;
          }
          .zh-actions {
            display: grid;
            grid-template-columns: 1fr auto;
            gap: 7px;
          }
          .zh-btn {
            appearance: none;
            border: none;
            border-radius: 8px;
            padding: 6.5px 11px;
            font: inherit;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            transition: opacity 0.14s ease, background-color 0.14s ease;
            white-space: nowrap;
          }
          .zh-btn:disabled {
            opacity: 0.62;
            cursor: default;
          }
          .zh-btn-primary {
            background: var(--foreground, #18181B);
            color: var(--background, #FFFFFF);
          }
          .zh-btn-primary:hover:not(:disabled) {
            opacity: 0.88;
          }
          .zh-btn-sec {
            font-weight: 500;
            color: var(--secondary-foreground, #3F3F46);
            background: color-mix(in srgb, var(--foreground, #71717A) 7%, transparent);
            border: 1px solid var(--border, rgba(10, 10, 12, 0.06));
          }
          .zh-btn-sec:hover:not(:disabled) {
            background: color-mix(in srgb, var(--foreground, #71717A) 12%, transparent);
          }
          .zh-aux-row {
            margin-bottom: 8px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
          }
          .zh-link-btn {
            appearance: none;
            border: 1px solid color-mix(in srgb, var(--primary, #2F75C3) 22%, transparent);
            background: color-mix(in srgb, var(--primary, #2F75C3) 8%, transparent);
            color: var(--primary, #2F75C3);
            border-radius: 7px;
            padding: 4.5px 9px;
            font: inherit;
            font-size: 11.5px;
            font-weight: 500;
            cursor: pointer;
            width: 100%;
            text-align: center;
            transition: background-color 0.14s ease;
          }
          .zh-link-btn:hover {
            background: color-mix(in srgb, var(--primary, #2F75C3) 14%, transparent);
          }
        </style>
        <div class="zh-row" data-el="row"></div>
        <div class="zh-card" data-el="card" hidden></div>
      `;

      const rowEl = updateShadow.querySelector('[data-el="row"]');
      const cardEl = updateShadow.querySelector('[data-el="card"]');

      const openCard = () => {
        if (isSettingsUiActive()) return;
        clearTimeout(hoverHideTimer);
        hoverOpen = true;
        renderUpdateWidgetContent();
      };
      const scheduleClose = () => {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = setTimeout(() => {
          hoverOpen = false;
          renderUpdateWidgetContent();
        }, 150);
      };

      rowEl.onmouseenter = openCard;
      rowEl.onmouseleave = scheduleClose;
      rowEl.onclick = e => {
        e.stopPropagation();
        hoverOpen = !hoverOpen;
        renderUpdateWidgetContent();
      };
      cardEl.onmouseenter = () => clearTimeout(hoverHideTimer);
      cardEl.onmouseleave = scheduleClose;
    }

    if (updateHost.parentElement !== footer || updateHost.nextElementSibling !== settingsBtn) {
      footer.insertBefore(updateHost, settingsBtn);
    }

    renderUpdateWidgetContent();
  }

  let copiedPromptAt = 0;
  let copiedResetTimer = null;

  function copyTextToClipboard(text) {
    if (!text) return Promise.resolve(false);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => fallbackCopyText(text),
      );
    }
    return Promise.resolve(fallbackCopyText(text));
  }

  function fallbackCopyText(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body?.appendChild?.(ta);
      ta.select?.();
      const ok = Boolean(document.execCommand?.('copy'));
      ta.remove?.();
      return ok;
    } catch {
      return false;
    }
  }

  function renderUpdateWidgetContent() {
    if (!updateHost || !updateShadow) return;
    const rowEl = updateShadow.querySelector('[data-el="row"]');
    const cardEl = updateShadow.querySelector('[data-el="card"]');
    if (!rowEl || !cardEl) return;

    const isUpdating = Boolean(versionState.updating || localOptimisticUpdating);
    const isStalled = Boolean(!isUpdating && versionState.updateStalled);
    const isStartFailed = Boolean(!isUpdating && versionState.startFailed);
    const convId = String(versionState.updateConversationId || '').trim();
    const count = Math.max(versionState.untranslatedCount || 0, seenUntranslated.size);

    const rowLabel = isUpdating
      ? '词库后台同步中'
      : isStalled
        ? '词库同步待查看'
        : '词库待同步';
    const rowChip = isUpdating
      ? '更新中'
      : isStalled
        ? '待处理'
        : isStartFailed
          ? '启动失败'
          : `${count} 处新词`;

    rowEl.dataset.open = hoverOpen ? 'true' : 'false';
    rowEl.innerHTML = `
      <span class="zh-left">
        <i class="zh-dot" data-updating="${isUpdating}"></i>
        <span class="zh-lbl">${rowLabel}</span>
      </span>
      <span class="zh-chip">${rowChip}</span>
    `;

    if (!hoverOpen || isSettingsUiActive()) {
      cardEl.hidden = true;
      return;
    }

    const samples = (versionState.samples?.length ? versionState.samples : [...seenUntranslated]).slice(0, 3);
    const listHtml = samples.length
      ? `<div class="zh-list">${samples.map(s => `<div class="zh-item"><i></i><span>${esc(s)}</span></div>`).join('')}</div>`
      : '';

    const subTxt = isUpdating
      ? '已在当前汉化项目下启动后台更新会话，完成后将自动热生效（不打断您当前对话）。'
      : isStalled
        ? '后台更新会话已暂停或结束，但词库基准尚未推进，可查看会话进度或重试。'
        : isStartFailed
          ? '后台更新会话未能自动拉起，可重试或复制同步指令手动发送给 Agent。'
          : `已在当前界面捕获 ${count} 处新增未译英文：`;

    const auxButtons = [];
    if ((isUpdating || isStalled) && convId) {
      auxButtons.push('<button type="button" class="zh-link-btn" data-act="open-conv">查看同步会话 →</button>');
    }
    if (isStartFailed && versionState.fallbackPrompt) {
      const copied = copiedPromptAt > 0 && Date.now() - copiedPromptAt < 2500;
      auxButtons.push(
        `<button type="button" class="zh-link-btn" data-act="copy-prompt">${copied ? '已复制同步指令' : '复制同步指令'}</button>`,
      );
    }
    const auxHtml = auxButtons.length ? `<div class="zh-aux-row">${auxButtons.join('')}</div>` : '';

    const primaryLabel = isUpdating
      ? '正在后台同步词库...'
      : isStalled || isStartFailed
        ? '重试后台更新'
        : '后台静默更新词库';

    cardEl.innerHTML = `
      <div class="zh-head">
        <span class="zh-title">发现新版本未译词条</span>
        <span class="zh-ver">v${esc(versionState.adaptedVersion || '--')} -&gt; v${esc(versionState.appVersion || '--')}</span>
      </div>
      <div class="zh-sub">${esc(subTxt)}</div>
      ${listHtml}
      ${auxHtml}
      <div class="zh-actions">
        <button type="button" class="zh-btn zh-btn-primary" data-act="update" ${isUpdating ? 'disabled' : ''}>
          ${primaryLabel}
        </button>
        <button type="button" class="zh-btn zh-btn-sec" data-act="dismiss">忽略此版</button>
      </div>
    `;

    const updateBtn = cardEl.querySelector('[data-act="update"]');
    const dismissBtn = cardEl.querySelector('[data-act="dismiss"]');
    const openConvBtn = cardEl.querySelector('[data-act="open-conv"]');
    const copyPromptBtn = cardEl.querySelector('[data-act="copy-prompt"]');

    if (updateBtn) {
      updateBtn.onclick = e => {
        e.stopPropagation();
        if (isUpdating) return;
        localOptimisticUpdating = true;
        pendingAction = { type: 'start-update', version: versionState.appVersion };
        renderUpdateWidgetContent();
      };
    }
    if (dismissBtn) {
      dismissBtn.onclick = e => {
        e.stopPropagation();
        pendingAction = { type: 'dismiss', version: versionState.appVersion };
        versionState.shouldShow = false;
        destroyUpdateWidget();
      };
    }
    if (openConvBtn && convId) {
      openConvBtn.onclick = e => {
        e.stopPropagation();
        const targetPath = `/c/${encodeURIComponent(convId)}`;
        try {
          window.location.assign(targetPath);
        } catch {
          try {
            window.location.href = targetPath;
          } catch {}
        }
      };
    }
    if (copyPromptBtn && versionState.fallbackPrompt) {
      copyPromptBtn.onclick = e => {
        e.stopPropagation();
        void copyTextToClipboard(versionState.fallbackPrompt).then(() => {
          copiedPromptAt = Date.now();
          clearTimeout(copiedResetTimer);
          renderUpdateWidgetContent();
          copiedResetTimer = setTimeout(() => {
            copiedPromptAt = 0;
            renderUpdateWidgetContent();
          }, 2500);
        });
      };
    }

    cardEl.hidden = false;

    const r = updateHost.getBoundingClientRect?.();
    const sidebarRight = Math.max(r?.right ? r.right + 8 : 256, 240);
    const left = Math.min(sidebarRight + 10, Math.max(12, (window.innerWidth || 1200) - 332));
    const cardH = cardEl.getBoundingClientRect?.()?.height || 230;
    const targetTop = r ? Math.min(Math.max(12, r.bottom - cardH + 6), (window.innerHeight || 800) - cardH - 12) : 500;
    cardEl.style.left = `${Math.round(left)}px`;
    cardEl.style.top = `${Math.round(targetTop)}px`;
  }

  const onDocClick = e => {
    if (!hoverOpen || !updateHost) return;
    if (e.composedPath?.().includes(updateHost)) return;
    hoverOpen = false;
    renderUpdateWidgetContent();
  };
  const onDocKeydown = e => {
    if (e.key === 'Escape' && hoverOpen) {
      hoverOpen = false;
      renderUpdateWidgetContent();
    }
  };
  document.addEventListener?.('click', onDocClick);
  document.addEventListener?.('keydown', onDocKeydown);

  function observe(root) {
    if (disposed || !root || observedSet.has(root)) {
      if (!disposed && root) walk(root);
      return;
    }
    observedSet.add(root);
    walk(root);
    const obs = new MutationObserver(ms => {
      if (disposed) return;
      const dirtyEls = new Set();
      const dirtyTexts = new Set();
      const addedNodes = [];
      for (const m of ms) {
        if (m.type === 'childList') {
          if (m.target && m.target.nodeType === 1 && !skipped(m.target)) queueAncestors(m.target, dirtyEls);
          for (let i = 0; i < m.addedNodes.length; i++) addedNodes.push(m.addedNodes[i]);
        } else if (m.type === 'characterData') {
          const tn = m.target;
          const rec = ORIG.get(tn);
          if (rec && tn.data === rec.trans) continue;
          if (rec && rec.owner) dirtyEls.add(rec.owner);
          if (tn.parentElement) queueAncestors(tn.parentElement, dirtyEls);
          dirtyTexts.add(tn);
        } else if (m.type === 'attributes' && !skipped(m.target)) {
          doEl(m.target);
        }
      }
      for (const el of dirtyEls) if (el.isConnected) doMerged(el);
      for (let i = 0; i < addedNodes.length; i++) if (addedNodes[i].isConnected) walk(addedNodes[i]);
      for (const tn of dirtyTexts) if (tn.isConnected) doText(tn);
      if (versionState.shouldShow && (!updateHost || !updateHost.isConnected)) {
        ensureUpdateWidgetMounted();
      }
    });
    obs.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    });
    observedRoots.push({ ref: typeof WeakRef === 'function' ? new WeakRef(root) : { deref: () => root }, obs });
  }

  function restoreSubtree(root) {
    if (!root) return;
    const restoreElAttrs = el => {
      if (MERGED.has(el)) MERGED.delete(el);
      const attrMap = ORIG_ATTR.get(el);
      if (attrMap) {
        for (const [a, rec] of attrMap.entries()) {
          if (el.getAttribute(a) === rec.trans) {
            el.setAttribute(a, rec.orig);
          }
        }
        ORIG_ATTR.delete(el);
      }
    };
    if (root.nodeType === 1) restoreElAttrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const n = w.currentNode;
      if (n.nodeType === 3) {
        const rec = ORIG.get(n);
        if (rec) {
          if (n.data === rec.trans) n.data = rec.orig;
          ORIG.delete(n);
        }
      } else if (n.nodeType === 1) {
        restoreElAttrs(n);
      }
    }
  }

  const start = () => {
    if (disposed || !document.documentElement) return;
    document.documentElement.lang = 'zh-CN';
    observe(document.documentElement);
  };

  if (document.documentElement) {
    start();
  } else {
    readyListenerAttached = true;
    document.addEventListener('readystatechange', start, { once: true });
  }

  globalThis.__agyZhCN = {
    owner: ownerTs,
    hash: bundleHash,
    translate(text) {
      return typeof text === 'string' ? tr(text) : null;
    },
    readState(expectedOwner) {
      if (ownerTs > expectedOwner) return 'superseded';
      const batch = queuedUntranslated.length ? queuedUntranslated.splice(0, 50) : [];
      const action = pendingAction;
      pendingAction = null;
      return {
        owner: ownerTs,
        hash: bundleHash,
        lang: document.documentElement?.lang || '',
        appVersion: String(window.__APP_CONFIG__?.appVersion || ''),
        textCount,
        attrCount,
        newUntranslated: batch,
        pendingAction: action,
      };
    },
    syncVersionState(nextState, expectedOwner) {
      if (disposed || ownerTs > expectedOwner || !nextState || typeof nextState !== 'object') return false;
      const prevMismatch = versionState.mismatch;
      versionState = { ...versionState, ...nextState };
      if (!versionState.updating) {
        localOptimisticUpdating = false;
      }
      if (!prevMismatch && versionState.mismatch && document.documentElement) {
        walk(document.documentElement);
      }
      ensureUpdateWidgetMounted();
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      destroyUpdateWidget();
      document.removeEventListener?.('click', onDocClick);
      document.removeEventListener?.('keydown', onDocKeydown);
      if (readyListenerAttached) {
        try { document.removeEventListener('readystatechange', start); } catch {}
      }
      for (const item of observedRoots) {
        try { item.obs.disconnect(); } catch {}
      }
      for (const item of observedRoots) {
        try {
          const root = item.ref.deref();
          if (root) restoreSubtree(root);
        } catch {}
      }
      observedRoots.length = 0;
      SNIPPET_CACHE.clear();
      seenUntranslated.clear();
      queuedUntranslated.length = 0;

      if (document.documentElement) {
        if (prevDocLang === null) document.documentElement.removeAttribute('lang');
        else document.documentElement.setAttribute('lang', prevDocLang);
      }

      if (Array.prototype.map === patchedArrayMap) {
        Array.prototype.map = baseArrayMap;
      }

      if (globalThis.__agyZhCN?.owner === ownerTs) {
        delete globalThis.__agyZhCN;
      }
    },
  };

  return true;
}
