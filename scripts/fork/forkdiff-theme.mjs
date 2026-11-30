const THEME_STYLE_ID = "paseo-forkdiff-theme";
const THEME_SCRIPT_ID = "paseo-forkdiff-enhance";

function escapeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function sanitizeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return "";
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function sanitizeLogoPath(rawLogo) {
  if (typeof rawLogo !== "string" || !rawLogo.trim()) {
    return "";
  }
  const trimmed = rawLogo.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return sanitizeHttpUrl(trimmed);
  }
  return trimmed;
}

export function buildGitHubCompareUrl({ baseUrl, baseHash, forkUrl, forkName, forkHash }) {
  const safeBaseUrl = sanitizeHttpUrl(baseUrl);
  if (!safeBaseUrl || !baseHash || !forkHash) {
    return "";
  }

  let forkSlug = "";
  const safeForkUrl = sanitizeHttpUrl(forkUrl);
  if (safeForkUrl) {
    try {
      const segments = new URL(safeForkUrl).pathname.split("/").filter(Boolean);
      if (segments.length >= 2) {
        forkSlug = `${segments[0]}:${segments[1]}`;
      }
    } catch {
      forkSlug = "";
    }
  }
  if (!forkSlug && typeof forkName === "string") {
    const parts = forkName.split("/").filter(Boolean);
    if (parts.length === 2) {
      forkSlug = `${parts[0]}:${parts[1]}`;
    }
  }
  if (!forkSlug) {
    return "";
  }
  return `${safeBaseUrl}/compare/${baseHash}...${forkSlug}:${forkHash}`;
}

const MODERN_THEME_CSS = `
<style id="${THEME_STYLE_ID}">
  :root,
  [data-bs-theme="light"] {
    --pf-bg: #f6f8fa;
    --pf-surface: #ffffff;
    --pf-surface-subtle: #f3f5f8;
    --pf-surface-hover: #eef2f7;
    --pf-border: #d8dee4;
    --pf-border-subtle: #eaeef2;
    --pf-text: #1f2328;
    --pf-muted: #59636e;
    --pf-accent: #2563eb;
    --pf-accent-soft: rgba(37, 99, 235, 0.1);
    --pf-add-fg: #116329;
    --pf-add-bg: #dafbe1;
    --pf-del-fg: #cf222e;
    --pf-del-bg: #ffebe9;
    --pf-diff-bg: #fcfdff;
    --pf-diff-fg: #24292f;
    --pf-diff-hunk: #0550ae;
    --pf-shadow: 0 1px 2px rgba(16, 24, 40, 0.04), 0 4px 14px rgba(16, 24, 40, 0.04);
  }

  [data-bs-theme="dark"] {
    --pf-bg: #0d1117;
    --pf-surface: #161b22;
    --pf-surface-subtle: #1c2128;
    --pf-surface-hover: #21262d;
    --pf-border: #30363d;
    --pf-border-subtle: #262c36;
    --pf-text: #e6edf3;
    --pf-muted: #8b949e;
    --pf-accent: #58a6ff;
    --pf-accent-soft: rgba(88, 166, 255, 0.14);
    --pf-add-fg: #3fb950;
    --pf-add-bg: rgba(46, 160, 67, 0.22);
    --pf-del-fg: #f85149;
    --pf-del-bg: rgba(248, 81, 73, 0.22);
    --pf-diff-bg: #0d1117;
    --pf-diff-fg: #c9d1d9;
    --pf-diff-hunk: #79c0ff;
    --pf-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 8px 24px rgba(0, 0, 0, 0.22);
  }

  * {
    box-sizing: border-box;
  }

  body {
    background: var(--pf-bg);
    color: var(--pf-text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB",
      "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    margin: 0;
  }

  code,
  pre,
  .term-container {
    font-family: "SFMono-Regular", ui-monospace, "JetBrains Mono", Menlo, Monaco, Consolas,
      monospace;
  }

  body.pf-enhanced .pf-original-toggle-row {
    display: none !important;
  }

  body.pf-enhanced > div:first-of-type {
    max-width: 1440px;
    width: 100%;
    padding: 0 24px 48px !important;
  }

  .pf-hero {
    background: var(--pf-surface);
    border: 1px solid var(--pf-border);
    border-radius: 16px;
    padding: 20px 24px;
    margin: 20px 0 18px;
    box-shadow: var(--pf-shadow);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }

  .pf-hero-brand {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
  }

  .pf-hero-logo {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    border: 1px solid var(--pf-border);
    flex-shrink: 0;
  }

  .pf-hero-title {
    font-size: 1.2rem;
    font-weight: 700;
    margin: 0;
    letter-spacing: -0.01em;
    color: var(--pf-text);
  }

  .pf-hero-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    font-size: 0.82rem;
    color: var(--pf-muted);
  }

  .pf-commit-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--pf-surface-subtle);
    border: 1px solid var(--pf-border);
    color: var(--pf-text);
    text-decoration: none;
    font-family: "SFMono-Regular", ui-monospace, Menlo, monospace;
    font-size: 0.78rem;
  }

  .pf-commit-pill:hover {
    border-color: var(--pf-accent);
    color: var(--pf-accent);
  }

  .pf-hero-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  .pf-stat-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 999px;
    font-size: 0.8rem;
    font-weight: 600;
    border: 1px solid var(--pf-border);
    background: var(--pf-surface-subtle);
    color: var(--pf-text);
  }

  .pf-stat-chip.is-add {
    background: var(--pf-add-bg);
    border-color: transparent;
    color: var(--pf-add-fg);
  }

  .pf-stat-chip.is-del {
    background: var(--pf-del-bg);
    border-color: transparent;
    color: var(--pf-del-fg);
  }

  .pf-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 8px;
    border: 1px solid var(--pf-border);
    background: var(--pf-surface);
    color: var(--pf-text);
    font-size: 0.82rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease;
    text-decoration: none;
  }

  .pf-btn:hover {
    background: var(--pf-surface-hover);
    border-color: var(--pf-accent);
    color: var(--pf-text);
  }

  .pf-layout {
    display: grid;
    grid-template-columns: 280px minmax(0, 1fr);
    gap: 20px;
    align-items: start;
  }

  .pf-sidebar {
    position: sticky;
    top: 16px;
    background: var(--pf-surface);
    border: 1px solid var(--pf-border);
    border-radius: 14px;
    padding: 14px;
    box-shadow: var(--pf-shadow);
    max-height: calc(100vh - 32px);
    overflow-y: auto;
  }

  .pf-sidebar-title {
    font-size: 0.74rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--pf-muted);
    margin: 2px 8px 10px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .pf-toc-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .pf-toc-link {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    text-align: left;
    padding: 7px 9px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--pf-text);
    font-size: 0.82rem;
    line-height: 1.35;
    cursor: pointer;
    transition: background-color 0.12s ease, border-color 0.12s ease;
  }

  .pf-toc-link:hover:not(:disabled) {
    background: var(--pf-surface-hover);
  }

  .pf-toc-link.is-active {
    background: var(--pf-accent-soft);
    border-color: rgba(37, 99, 235, 0.25);
    color: var(--pf-accent);
    font-weight: 600;
  }

  .pf-toc-link.is-dimmed,
  .pf-toc-link:disabled {
    opacity: 0.42;
    cursor: not-allowed;
  }

  .pf-toc-count {
    flex-shrink: 0;
    font-family: "SFMono-Regular", ui-monospace, Menlo, monospace;
    font-size: 0.72rem;
    color: var(--pf-muted);
    background: var(--pf-surface-subtle);
    border: 1px solid var(--pf-border-subtle);
    padding: 1px 6px;
    border-radius: 999px;
  }

  .pf-toolbar {
    position: sticky;
    top: 12px;
    z-index: 20;
    background: color-mix(in srgb, var(--pf-surface) 92%, transparent);
    backdrop-filter: blur(10px);
    border: 1px solid var(--pf-border);
    border-radius: 12px;
    padding: 12px 14px;
    margin-bottom: 16px;
    box-shadow: var(--pf-shadow);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  .pf-toolbar .pf-filter-inputs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    flex: 1 1 360px;
  }

  .pf-toolbar input.form-control {
    background: var(--pf-surface-subtle);
    border: 1px solid var(--pf-border);
    color: var(--pf-text);
    border-radius: 8px;
    font-size: 0.85rem;
    padding: 7px 12px;
  }

  .pf-toolbar input.form-control:focus {
    background: var(--pf-surface);
    border-color: var(--pf-accent);
    box-shadow: 0 0 0 3px var(--pf-accent-soft);
  }

  .pf-toolbar-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .pf-match-pill {
    font-size: 0.78rem;
    color: var(--pf-muted);
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--pf-surface-subtle);
    border: 1px solid var(--pf-border-subtle);
  }

  /* Normalize Bootstrap row gutters inside main content */
  .pf-main-content > .row {
    margin: 0;
  }

  .pf-main-content > .row > .forkdef {
    padding: 0 !important;
    margin: 0 !important;
  }

  /* Level-1 root intro box only (:first-child so Ignored changes is not affected) */
  .pf-main-content > .row > .forkdef:first-child > .row:first-child {
    background: var(--pf-surface);
    border: 1px solid var(--pf-border) !important;
    border-radius: 14px 14px 0 0;
    padding: 16px 20px;
    margin: 0;
    align-items: center;
  }

  .pf-main-content > .row > .forkdef:first-child > .row:first-child h1 {
    font-size: 1.12rem;
    font-weight: 700;
    margin: 0;
  }

  /* Overall diff stats are already promoted to the hero header; hide redundant 2-row root stat columns */
  .pf-main-content > .row > .forkdef:first-child > .row:first-child > div:nth-child(n + 2) {
    display: none;
  }

  .pf-main-content > .row > .forkdef:first-child > .forkdef-content {
    margin: 0 !important;
    padding: 0 !important;
  }

  .pf-main-content > .row > .forkdef:first-child > .forkdef-content > * {
    padding-left: 0;
    padding-right: 0;
  }

  .pf-main-content > .row > .forkdef:first-child > .forkdef-content > div:first-child {
    background: var(--pf-surface);
    border: 1px solid var(--pf-border);
    border-top: none;
    border-radius: 0 0 14px 14px;
    padding: 14px 20px 8px;
    margin-bottom: 18px;
    font-size: 0.9rem;
    line-height: 1.65;
    color: var(--pf-muted);
  }

  .pf-main-content > .row > .forkdef:first-child > .forkdef-content > div:first-child p {
    margin-bottom: 8px;
  }

  /* Module cards (Level >= 2 nested modules + Ignored changes sibling) */
  .forkdef[id] {
    scroll-margin-top: 88px;
  }

  .forkdef .forkdef,
  .pf-main-content > .row > .forkdef:nth-child(n + 2) {
    background: var(--pf-surface);
    border: 1px solid var(--pf-border);
    border-radius: 14px;
    padding: 0 !important;
    margin: 0 0 14px !important;
    box-shadow: var(--pf-shadow);
    overflow: hidden;
  }

  .forkdef .forkdef > .row:first-child,
  .pf-main-content > .row > .forkdef:nth-child(n + 2) > .row:first-child {
    margin: 0;
    padding: 14px 18px;
    border: none !important;
    border-bottom: 1px solid transparent !important;
    align-items: center;
    transition: background-color 0.14s ease;
    cursor: pointer;
  }

  .forkdef .forkdef > .row:first-child[aria-expanded="true"],
  .pf-main-content > .row > .forkdef:nth-child(n + 2) > .row:first-child[aria-expanded="true"] {
    border-bottom-color: var(--pf-border-subtle) !important;
    background: var(--pf-surface-subtle);
  }

  .forkdef .forkdef > .row:first-child:hover,
  .pf-main-content > .row > .forkdef:nth-child(n + 2) > .row:first-child:hover {
    background: var(--pf-surface-hover);
  }

  .forkdef h2,
  .forkdef h3,
  .forkdef h4 {
    font-size: 1.02rem;
    font-weight: 650;
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--pf-text);
  }

  .forkdef .row[data-bs-toggle="collapse"] h2::before,
  .forkdef .row[data-bs-toggle="collapse"] h3::before,
  .forkdef .row[data-bs-toggle="collapse"] h4::before {
    content: "▸";
    display: inline-block;
    font-size: 0.85rem;
    color: var(--pf-muted);
    transition: transform 0.16s ease;
  }

  .forkdef .row[data-bs-toggle="collapse"][aria-expanded="true"] h2::before,
  .forkdef .row[data-bs-toggle="collapse"][aria-expanded="true"] h3::before,
  .forkdef .row[data-bs-toggle="collapse"][aria-expanded="true"] h4::before {
    transform: rotate(90deg);
    color: var(--pf-accent);
  }

  .forkdef .forkdef > .forkdef-content,
  .pf-main-content > .row > .forkdef:nth-child(n + 2) > .forkdef-content {
    margin: 0 !important;
    padding: 14px 18px 16px !important;
  }

  .forkdef .forkdef > .forkdef-content.collapsing,
  .pf-main-content > .row > .forkdef:nth-child(n + 2) > .forkdef-content.collapsing {
    padding-top: 0 !important;
    padding-bottom: 0 !important;
  }

  .forkdef .forkdef > .forkdef-content > div:first-child,
  .pf-main-content > .row > .forkdef:nth-child(n + 2) > .forkdef-content > div:first-child {
    font-size: 0.88rem;
    line-height: 1.65;
    color: var(--pf-muted);
    margin-bottom: 12px;
  }

  .forkdef .forkdef > .forkdef-content > div:first-child:empty,
  .pf-main-content > .row > .forkdef:nth-child(n + 2) > .forkdef-content > div:first-child:empty {
    display: none;
    margin-bottom: 0;
  }

  .forkdef .forkdef > .forkdef-content > div:first-child p:last-child {
    margin-bottom: 0;
  }

  /* Line stat badges */
  .line-stat {
    width: auto !important;
    float: none !important;
    display: inline-flex !important;
    justify-content: flex-end;
    align-items: center;
    gap: 6px;
    margin: 0 !important;
  }

  .line-stat > div {
    width: auto !important;
    padding: 0 !important;
  }

  .line-stat .text-success,
  .line-stat .text-add-ignored {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--pf-add-bg);
    color: var(--pf-add-fg) !important;
    font-family: "SFMono-Regular", ui-monospace, Menlo, monospace;
    font-size: 0.78rem;
    font-weight: 600;
  }

  .line-stat .text-danger,
  .line-stat .text-delete-ignored {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--pf-del-bg);
    color: var(--pf-del-fg) !important;
    font-family: "SFMono-Regular", ui-monospace, Menlo, monospace;
    font-size: 0.78rem;
    font-weight: 600;
  }

  .line-stat .text-add-ignored,
  .line-stat .text-delete-ignored {
    opacity: 0.72;
  }

  /* Patch file rows */
  .patch {
    border: 1px solid var(--pf-border-subtle) !important;
    border-radius: 10px;
    margin-bottom: 8px;
    background: var(--pf-surface);
    overflow: hidden;
  }

  .patch:last-child {
    margin-bottom: 0;
  }

  .patch > .row:first-child {
    margin: 0;
    padding: 9px 12px;
    align-items: center;
    background: var(--pf-surface);
    transition: background-color 0.12s ease;
  }

  .patch > .row:first-child:hover {
    background: var(--pf-surface-hover);
  }

  .patch > .row:first-child code {
    color: var(--pf-text);
    font-size: 0.82rem;
    font-weight: 500;
    word-break: break-all;
  }

  .patch > .row:first-child a {
    font-size: 0.78rem;
    color: var(--pf-muted);
    text-decoration: none;
  }

  .patch > .row:first-child a:hover,
  .patch > .row:first-child a:hover code {
    color: var(--pf-accent);
  }

  /* Diff code blocks (note: .patch-content and .term-container are on the same element in forkdiff) */
  .patch-content.term-container {
    margin: 0 !important;
    padding: 12px 14px !important;
    border: none !important;
    border-top: 1px solid var(--pf-border-subtle) !important;
    border-radius: 0 !important;
    background: var(--pf-diff-bg) !important;
    color: var(--pf-diff-fg) !important;
    font-size: 12.5px !important;
    line-height: 1.55 !important;
    white-space: pre !important;
    word-break: normal !important;
    overflow-wrap: normal !important;
    overflow-x: auto;
  }

  .patch-content.term-container.collapsing {
    padding-top: 0 !important;
    padding-bottom: 0 !important;
  }

  /* Readable inline GitHub-style diff contrast without splitting multi-span lines or shifting alignment */
  .term-container .term-fg32 {
    color: var(--pf-add-fg) !important;
    background: var(--pf-add-bg);
    border-radius: 2px;
  }

  .term-container .term-fg31 {
    color: var(--pf-del-fg) !important;
    background: var(--pf-del-bg);
    border-radius: 2px;
  }

  .term-container .term-fg36 {
    color: var(--pf-diff-hunk) !important;
    font-weight: 600;
  }

  footer {
    width: 100% !important;
    max-width: 1440px;
    padding: 24px 24px 40px !important;
    margin: 16px auto 0 !important;
    border-top: 1px solid var(--pf-border) !important;
    font-size: 0.84rem;
    color: var(--pf-muted) !important;
  }

  footer a {
    color: var(--pf-accent);
    text-decoration: none;
  }

  @media (max-width: 1080px) {
    .pf-layout {
      grid-template-columns: 1fr;
    }

    .pf-sidebar {
      position: static;
      max-height: none;
    }

    .pf-toc-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 6px;
    }
  }

  @media (max-width: 640px) {
    body.pf-enhanced > div:first-of-type {
      padding: 0 12px 32px !important;
    }

    .pf-hero {
      padding: 16px;
    }

    .pf-toolbar .pf-filter-inputs {
      grid-template-columns: 1fr;
    }
  }
</style>`;

function buildEnhancementScript(meta) {
  const safeBaseUrl = sanitizeHttpUrl(meta.baseUrl);
  const safeForkUrl = sanitizeHttpUrl(meta.forkUrl);
  const compareUrl = buildGitHubCompareUrl({
    baseUrl: safeBaseUrl,
    baseHash: meta.baseHash,
    forkUrl: safeForkUrl,
    forkName: meta.forkName,
    forkHash: meta.forkHash,
  });

  const payload = escapeInlineJson({
    title: meta.title || "Fork Diff Overview",
    baseName: meta.baseName || "upstream",
    baseUrl: safeBaseUrl,
    baseHash: meta.baseHash || "",
    forkName: meta.forkName || "fork",
    forkUrl: safeForkUrl,
    forkHash: meta.forkHash || "",
    compareUrl,
    logo: sanitizeLogoPath(meta.logo),
  });

  return `<script id="${THEME_SCRIPT_ID}">
(function () {
  var META = ${payload};

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function resolvePreferredTheme() {
    var stored = localStorage.getItem("theme");
    if (stored === "dark" || stored === "light") return stored;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-bs-theme", theme);
    var toggle = document.getElementById("dark-mode-toggle");
    if (toggle) toggle.checked = theme === "dark";
  }

  function enhance() {
    var main = document.querySelector("main.container-fluid");
    if (!main || document.body.classList.contains("pf-enhanced")) return;

    var rows = Array.from(main.children).filter(function (child) {
      return child.classList && child.classList.contains("row");
    });
    if (rows.length < 3) return;

    var toggleRow = rows[0];
    var filterRow = rows[1];
    var contentRow = rows[2];

    toggleRow.classList.add("pf-original-toggle-row");
    document.body.classList.add("pf-enhanced");

    // Apply initial theme synchronously to avoid header flicker
    var initialTheme = resolvePreferredTheme();
    applyTheme(initialTheme);

    var rootForkdef = contentRow.querySelector(":scope > .forkdef");
    var totalAdded = "";
    var totalDeleted = "";
    if (rootForkdef) {
      var addSpan = rootForkdef.querySelector(":scope > .row:first-child .text-success");
      var delSpan = rootForkdef.querySelector(":scope > .row:first-child .text-danger");
      if (addSpan) totalAdded = addSpan.textContent.trim();
      if (delSpan) totalDeleted = delSpan.textContent.trim();
    }
    var allPatches = Array.from(contentRow.querySelectorAll(".patch"));

    // Build top Hero bar
    var hero = el("header", "pf-hero");
    var brand = el("div", "pf-hero-brand");
    if (META.logo) {
      var logoImg = el("img", "pf-hero-logo");
      logoImg.src = META.logo;
      logoImg.alt = "Logo";
      logoImg.onerror = function () { logoImg.style.display = "none"; };
      brand.appendChild(logoImg);
    }

    var brandText = el("div");
    brandText.appendChild(el("h1", "pf-hero-title", META.title));

    var metaRow = el("div", "pf-hero-meta");
    if (META.baseHash && META.baseUrl) {
      var basePill = el("a", "pf-commit-pill", META.baseName + "@" + META.baseHash.slice(0, 7));
      basePill.href = META.baseUrl + "/commit/" + META.baseHash;
      basePill.target = "_blank";
      basePill.rel = "noreferrer";
      metaRow.appendChild(basePill);
      metaRow.appendChild(el("span", "", "→"));
    }
    if (META.forkHash && META.forkUrl) {
      var forkPill = el("a", "pf-commit-pill", META.forkName + "@" + META.forkHash.slice(0, 7));
      forkPill.href = META.forkUrl + "/commit/" + META.forkHash;
      forkPill.target = "_blank";
      forkPill.rel = "noreferrer";
      metaRow.appendChild(forkPill);
    }
    if (META.compareUrl) {
      var compareLink = el("a", "pf-commit-pill", "GitHub Compare ↗");
      compareLink.href = META.compareUrl;
      compareLink.target = "_blank";
      compareLink.rel = "noreferrer";
      metaRow.appendChild(compareLink);
    }
    if (metaRow.childNodes.length > 0) {
      brandText.appendChild(metaRow);
    }
    brand.appendChild(brandText);
    hero.appendChild(brand);

    var heroActions = el("div", "pf-hero-actions");
    heroActions.appendChild(el("span", "pf-stat-chip", allPatches.length + " 个文件"));
    if (totalAdded) heroActions.appendChild(el("span", "pf-stat-chip is-add", totalAdded));
    if (totalDeleted) heroActions.appendChild(el("span", "pf-stat-chip is-del", totalDeleted));

    var themeBtn = el("button", "pf-btn");
    themeBtn.type = "button";
    function syncThemeButton() {
      var dark = document.documentElement.getAttribute("data-bs-theme") === "dark";
      themeBtn.textContent = dark ? "☀️ 浅色模式" : "🌙 深色模式";
    }
    syncThemeButton();
    themeBtn.addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-bs-theme") === "dark" ? "light" : "dark";
      localStorage.setItem("theme", next);
      applyTheme(next);
      syncThemeButton();
    });
    heroActions.appendChild(themeBtn);
    hero.appendChild(heroActions);

    // Reconcile if page.gohtml's window.onload overwrote a pre-load theme toggle
    window.addEventListener("load", function () {
      setTimeout(function () {
        applyTheme(resolvePreferredTheme());
        syncThemeButton();
      }, 0);
    });

    // Build two-column layout: sticky sidebar + right workspace
    var layout = el("div", "pf-layout");
    var sidebar = el("aside", "pf-sidebar");
    var sidebarHeader = el("div", "pf-sidebar-title");
    sidebarHeader.appendChild(el("span", "", "功能模块导航"));
    sidebar.appendChild(sidebarHeader);
    var tocList = el("ul", "pf-toc-list");
    sidebar.appendChild(tocList);

    var rightCol = el("div", "pf-main-content");

    var toolbar = el("div", "pf-toolbar");
    var filterInputs = el("div", "pf-filter-inputs");
    var fileFilter = document.getElementById("file-filter");
    var contentFilter = document.getElementById("content-filter");
    if (fileFilter) {
      fileFilter.placeholder = "按文件路径筛选（如 interactive-cards）…";
      filterInputs.appendChild(fileFilter);
    }
    if (contentFilter) {
      contentFilter.placeholder = "按 Diff 内容关键词筛选…";
      filterInputs.appendChild(contentFilter);
    }
    toolbar.appendChild(filterInputs);

    var toolbarActions = el("div", "pf-toolbar-actions");
    var matchPill = el("span", "pf-match-pill", "显示 " + allPatches.length + " / " + allPatches.length + " 文件");
    toolbarActions.appendChild(matchPill);

    var expandBtn = el("button", "pf-btn", "展开全部模块");
    expandBtn.type = "button";
    var collapseBtn = el("button", "pf-btn", "收起全部模块");
    collapseBtn.type = "button";
    toolbarActions.appendChild(expandBtn);
    toolbarActions.appendChild(collapseBtn);
    toolbar.appendChild(toolbarActions);

    filterRow.remove();
    rightCol.appendChild(toolbar);
    rightCol.appendChild(contentRow);

    layout.appendChild(sidebar);
    layout.appendChild(rightCol);

    main.insertBefore(hero, toggleRow);
    main.appendChild(layout);

    // Collect collapsible section cards (h2/h3 modules + h4 Ignored changes)
    var sections = Array.from(contentRow.querySelectorAll(".forkdef")).filter(function (node) {
      return node !== rootForkdef && node.querySelector(":scope > .row:first-child h2, :scope > .row:first-child h3, :scope > .row:first-child h4");
    });

    function setSectionOpen(section, open) {
      var collapseEl = section.querySelector(":scope > .forkdef-content");
      var headerEl = section.querySelector(":scope > .row:first-child");
      if (!collapseEl) return;
      if (window.bootstrap && window.bootstrap.Collapse) {
        var instance = window.bootstrap.Collapse.getOrCreateInstance(collapseEl, { toggle: false });
        if (open) instance.show();
        else instance.hide();
      } else {
        collapseEl.classList.toggle("show", open);
        if (headerEl) headerEl.setAttribute("aria-expanded", open ? "true" : "false");
      }
    }

    expandBtn.addEventListener("click", function () {
      sections.forEach(function (sec) {
        if (sec.style.display !== "none") setSectionOpen(sec, true);
      });
    });

    collapseBtn.addEventListener("click", function () {
      sections.forEach(function (sec) {
        setSectionOpen(sec, false);
      });
    });

    var tocItems = [];
    sections.forEach(function (section, idx) {
      var heading = section.querySelector(":scope > .row:first-child h2, :scope > .row:first-child h3, :scope > .row:first-child h4");
      if (!heading) return;
      section.id = "pf-sec-" + idx;
      var patchNodes = Array.from(section.querySelectorAll(".patch"));

      var li = el("li");
      var linkBtn = el("button", "pf-toc-link");
      linkBtn.type = "button";
      linkBtn.appendChild(el("span", "", heading.textContent.trim()));
      var countBadge = el("span", "pf-toc-count", String(patchNodes.length));
      linkBtn.appendChild(countBadge);

      linkBtn.addEventListener("click", function () {
        if (section.style.display === "none") return;
        setSectionOpen(section, true);
        section.scrollIntoView({ behavior: "smooth", block: "start" });
        tocItems.forEach(function (item) {
          item.btn.classList.toggle("is-active", item.section === section);
        });
      });

      li.appendChild(linkBtn);
      tocList.appendChild(li);
      tocItems.push({ section: section, btn: linkBtn, countBadge: countBadge, patches: patchNodes });
    });

    function updateFilterMeta() {
      var visibleTotal = allPatches.filter(function (p) { return p.style.display !== "none"; }).length;
      matchPill.textContent = "显示 " + visibleTotal + " / " + allPatches.length + " 文件";
      tocItems.forEach(function (item) {
        var visibleInSec = item.patches.filter(function (p) { return p.style.display !== "none"; }).length;
        item.countBadge.textContent = String(visibleInSec);
        item.btn.classList.toggle("is-dimmed", visibleInSec === 0);
        item.btn.disabled = visibleInSec === 0;
        if (visibleInSec === 0) {
          item.btn.classList.remove("is-active");
        }
      });
    }

    if (fileFilter) fileFilter.addEventListener("input", function () { setTimeout(updateFilterMeta, 0); });
    if (contentFilter) contentFilter.addEventListener("input", function () { setTimeout(updateFilterMeta, 0); });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", enhance);
  } else {
    enhance();
  }
})();
</script>`;
}

/**
 * Inject modern CSS theme and interactive navigation/filter enhancements
 * into the standalone HTML produced by `protolambda/forkdiff`.
 */
export function enhanceForkDiffHtml(html, meta = {}) {
  if (html.includes(`<style id="${THEME_STYLE_ID}">`)) {
    return html;
  }

  let enhanced = html;
  const headCloseIndex = enhanced.lastIndexOf("</head>");
  if (headCloseIndex !== -1) {
    enhanced =
      enhanced.slice(0, headCloseIndex) +
      `\n${MODERN_THEME_CSS}\n` +
      enhanced.slice(headCloseIndex);
  } else {
    enhanced = `${MODERN_THEME_CSS}\n${enhanced}`;
  }

  const scriptTag = buildEnhancementScript(meta);
  const bodyCloseIndex = enhanced.lastIndexOf("</body>");
  if (bodyCloseIndex !== -1) {
    enhanced =
      enhanced.slice(0, bodyCloseIndex) + `\n${scriptTag}\n` + enhanced.slice(bodyCloseIndex);
  } else {
    enhanced = `${enhanced}\n${scriptTag}`;
  }

  return enhanced;
}
