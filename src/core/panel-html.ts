import type { MenuLanguage } from './types.js';
import { taskHeading, workerSlot, approvalTarget, fitPlateLabel, groupPanelTasks, OFFICE_LABELS, officeAriaLabel } from './panel-view.js';

// Pure helpers shared with the unit tests: their compiled source runs inside the page script.
const VIEW_HELPERS = [taskHeading, workerSlot, approvalTarget, groupPanelTasks, fitPlateLabel, officeAriaLabel].map((fn) => fn.toString()).join('\n');

const CLI_COLORS = {
  claude: '#ff995c', codex: '#4be39f', gemini: '#62baff',
  grok: '#f5f3ff', muse: '#bd99ff', evren: '#f5b942',
};

export function renderPanelHtml(nonce: string, language: MenuLanguage = 'tr'): string {
  // Picks the page text at render time: the served page holds one language only.
  const p = (tr: string, en: string): string => (language === 'en' ? en : tr);
  return `<!doctype html>
<html lang="${language}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>Orknex Stage</title>
  <style>
    [hidden] {
      display: none !important;
    }

    :root {
      color-scheme: dark;
      --bg-canvas: #121016;
      --bg-panel: #1a1721;
      --bg-elevated: #24202e;
      --bg-inset: #131019;
      --border: #332d42;
      --border-bright: #7a6f96;
      --text-primary: #f5efe6;
      --text-muted: #c2b8a8;
      --amber: #f5b942;
      --amber-soft: rgba(245, 185, 66, 0.16);
      --mint: #4be39f;
      --mint-soft: rgba(75, 227, 159, 0.14);
      --cyan: #4cc9f0;
      --cyan-soft: rgba(76, 201, 240, 0.14);
      --coral: #ff6b57;
      --coral-soft: rgba(255, 107, 87, 0.18);
      --violet: #a78bfa;
      --violet-soft: rgba(167, 139, 250, 0.16);
      /* CLI badge colors: >= 7:1 on every panel background (dark theme only). */
      --silver: #dcd6e8;
      --pink: #ff8fd0;
      --lime: #c3f26b;
      --slate: #aaa2ba;
      --coral-text: #ff8a7a;
      --scrollbar-thumb: #6f6685;
      --scrollbar-track: #181520;
      --font-mono: 'JetBrains Mono', 'SF Mono', 'Fira Code', ui-monospace, Menlo, monospace;
      --font-sans: 'Avenir Next', 'Segoe UI', system-ui, -apple-system, sans-serif;
    }

    * {
      box-sizing: border-box;
    }

    html,
    body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background:
        radial-gradient(circle at 14% 6%, rgba(245, 185, 66, 0.08), transparent 34%),
        radial-gradient(circle at 86% 12%, rgba(76, 201, 240, 0.06), transparent 38%),
        var(--bg-canvas);
      color: var(--text-primary);
      font-family: var(--font-sans);
      line-height: 1.45;
    }

    .skip-link {
      position: absolute;
      left: -9999px;
      top: 8px;
      background: var(--amber);
      color: #121016;
      font-weight: 700;
      padding: 8px 14px;
      border-radius: 6px;
      text-decoration: none;
      z-index: 100;
    }

    .skip-link:focus {
      left: 12px;
    }

    :where(a, button, input, [tabindex]):focus-visible {
      outline: 3px solid var(--amber);
      outline-offset: 2px;
    }

    .scroller {
      scrollbar-width: thin;
      scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
    }

    @supports not (scrollbar-color: auto) {
      .scroller {
        scrollbar-width: auto;
      }
      .scroller::-webkit-scrollbar {
        width: 10px;
        height: 10px;
      }
      .scroller::-webkit-scrollbar-thumb {
        background: var(--scrollbar-thumb);
        border-radius: 6px;
      }
      .scroller::-webkit-scrollbar-track {
        background: var(--scrollbar-track);
      }
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    header.topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 24px;
      background: rgba(26, 23, 33, 0.94);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      border-radius: 8px;
      background: var(--amber-soft);
      border: 1px solid var(--amber);
      color: var(--amber);
      font-family: var(--font-mono);
      font-weight: 800;
      font-size: 14px;
      flex-shrink: 0;
    }

    h1 {
      margin: 0;
      font-size: 1.08rem;
      letter-spacing: 0.01em;
      font-weight: 700;
    }

    .subtitle {
      margin: 0;
      font-size: 0.78rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-left: auto;
    }

    .lang-switch {
      display: inline-flex;
      gap: 4px;
    }

    .menu-wrap {
      position: relative;
    }

    .menu {
      position: absolute;
      top: calc(100% + 6px);
      z-index: 40;
      display: flex;
      flex-direction: column;
      gap: 6px;
      width: max-content;
      max-width: calc(100vw - 32px);
      padding: 8px;
      border-radius: 10px;
      border: 1px solid var(--border-bright);
      background: var(--bg-panel);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    }

    .menu button.btn {
      text-align: left;
    }

    #app-menu {
      right: 0;
    }

    #more-menu {
      left: 0;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 11px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--bg-elevated);
      font-family: var(--font-mono);
      font-size: 0.76rem;
      color: var(--text-primary);
    }

    .pill.calm-pill {
      color: var(--text-muted);
    }

    .pill-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--mint);
    }

    .pill-dot.error {
      background: var(--coral);
    }

    @media (prefers-reduced-motion: no-preference) {
      .pill-dot.pulse {
        animation: gentle-pulse 1.8s ease-in-out infinite;
      }
      @keyframes gentle-pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.5; transform: scale(0.85); }
      }
    }

    button.btn {
      min-block-size: 32px;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-bright);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font-family: var(--font-sans);
      font-size: 0.81rem;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 0.15s ease, border-color 0.15s ease;
    }

    button.btn:hover {
      background: #2f293b;
      border-color: var(--amber);
    }

    button.btn.active {
      background: var(--amber-soft);
      border-color: var(--amber);
      color: var(--amber);
    }

    button.btn-small {
      min-block-size: 28px;
      padding: 4px 10px;
      font-size: 0.75rem;
      font-family: var(--font-mono);
    }

    button.btn-coral {
      background: var(--coral-soft);
      border-color: var(--coral);
      color: #ffe2dd;
    }

    button.btn-coral:hover {
      background: rgba(255, 107, 87, 0.28);
      border-color: #ff9282;
    }

    .banner {
      margin: 12px 24px 0;
      padding: 10px 14px;
      border-radius: 8px;
      border: 1px solid var(--coral);
      background: var(--coral-soft);
      color: var(--text-primary);
      font-size: 0.85rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    /* Collapsed (not display:none) so the live region stays in the accessibility tree. */
    .banner:not(.visible) {
      margin: 0 24px;
      padding: 0;
      border-width: 0;
      height: 0;
      overflow: hidden;
    }

    .limit-strip {
      width: calc(100% - 48px);
      margin: 14px auto 0;
      padding: 10px 14px;
      border-radius: 10px;
      border: 1px solid var(--amber);
      background: linear-gradient(90deg, rgba(245, 185, 66, 0.18), rgba(245, 185, 66, 0.06));
      color: var(--text-primary);
      font-size: 0.85rem;
      line-height: 1.5;
    }
    .limit-strip ul { margin: 4px 0 0; padding-left: 18px; }

    .approval-strip {
      width: calc(100% - 48px);
      margin: 14px auto 0;
      padding: 10px 14px;
      border-radius: 10px;
      border: 1px solid var(--coral);
      background: linear-gradient(90deg, rgba(255, 107, 87, 0.16), rgba(245, 185, 66, 0.08));
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .approval-strip-left {
      min-width: 0;
      overflow-wrap: anywhere;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 0.84rem;
    }

    .approval-strip-left p:empty {
      display: none;
    }

    .approval-explain {
      flex-basis: 100%;
      margin: 0;
      color: var(--text-primary);
      font-size: 0.9rem;
      font-weight: 600;
      line-height: 1.45;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .approval-question {
      flex-basis: 100%;
      margin: 0;
      color: #ffd7d1;
      font-size: 0.82rem;
      line-height: 1.4;
      white-space: pre-wrap;
    }

    .approval-actions {
      min-width: 0;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .approval-chip {
      min-block-size: 28px;
      padding: 3px 10px;
      border-radius: 999px;
      border: 1px solid var(--coral);
      background: rgba(26, 17, 22, 0.85);
      color: #ffd7d1;
      font-family: var(--font-mono);
      font-size: 0.76rem;
      font-weight: 700;
      cursor: pointer;
    }

    .approval-chip:hover,
    .approval-chip.selected {
      background: var(--coral);
      color: #121016;
    }

    .layout {
      display: grid;
      grid-template-columns: minmax(460px, 1fr) minmax(620px, 1.1fr);
      gap: 20px;
      padding: 16px 24px 28px;
      width: 100%;
      margin: 0 auto;
      align-items: start;
    }

    /* Wide screens use the full width (the top bar and strips share the same 24px gutters). */
    @media (min-width: 1600px) {
      .layout {
        grid-template-columns: minmax(720px, 1fr) minmax(640px, 1fr);
      }
    }

    @media (min-width: 1148px) {
      .layout { grid-template-rows: auto 1fr; }
      .layout > aside { grid-column: 2; grid-row: 1 / 3; }
    }

    @media (max-width: 1147px) {
      .layout {
        grid-template-columns: minmax(0, 1fr);
        padding: 14px 16px 24px;
      }
      .approval-strip,
      .limit-strip,
      .stale-note {
        width: calc(100% - 32px);
      }
    }

    @media (max-width: 640px) {
      header.topbar {
        padding: 6px 12px;
        gap: 6px;
      }
      .brand-badge,
      .subtitle#topbar-subtitle {
        display: none;
      }
      h1 {
        font-size: 0.95rem;
      }
      .toolbar {
        gap: 5px;
      }
      .toolbar .pill {
        padding: 3px 8px;
        font-size: 0.7rem;
      }
      .toolbar button.btn {
        min-block-size: 28px;
        padding: 3px 8px;
        font-size: 0.74rem;
      }
      .banner {
        margin: 8px 12px 0;
      }
      .banner:not(.visible) {
        margin: 0 12px;
      }
    }

    .panel {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .panel-head {
      overflow-wrap: anywhere;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 16px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
    }

    .panel-title {
      margin: 0;
      font-size: 0.96rem;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
      font-size: 0.75rem;
      font-family: var(--font-mono);
      color: var(--text-muted);
    }

    .legend-item {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .line-sample {
      width: 22px;
      height: 0;
      border-top: 3px solid;
      display: inline-block;
    }

    .line-open { border-top-color: #f5b942; border-top-style: dashed; }
    .line-answered { border-top-color: #4be39f; border-top-style: solid; }

    .stale-note {
      width: calc(100% - 48px);
      margin: 10px auto 0;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid var(--coral);
      background: var(--coral-soft);
      color: #ffd7d1;
      font-size: 0.82rem;
      font-weight: 700;
    }

    body.is-stale .agent-grid,
    body.is-stale .stage-wrap,
    body.is-stale .approval-strip {
      opacity: 0.55;
    }

    .fold {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-inset);
      padding: 4px 12px;
    }

    .fold > summary {
      cursor: pointer;
      min-block-size: 32px;
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 0.86rem;
      font-weight: 700;
    }

    .fold > summary::before {
      content: '▸';
      color: var(--text-muted);
    }

    .fold[open] > summary::before {
      content: '▾';
    }

    .fold > summary::-webkit-details-marker {
      display: none;
    }

    .fold:focus-within > summary:focus-visible {
      outline: 3px solid var(--amber);
      outline-offset: 2px;
    }

    .fold-body {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 8px 0;
    }

    .agent-now {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .agent-now p {
      margin: 0;
      font-size: 0.98rem;
      line-height: 1.5;
      flex: 1 1 280px;
      word-break: break-word;
    }

    .empty-state.visible + .stage-wrap { display: none; }

    .stage-wrap {
      position: relative;
      padding: 14px;
      background: var(--bg-inset);
      border-bottom: 1px solid var(--border);
    }

    canvas#office-canvas {
      display: block;
      width: 100%;
      height: auto;
      /* On wide, short windows the full-width canvas would push everything below the fold: cap its
         height to the viewport (width follows, so the aspect ratio stays). */
      max-width: max(480px, calc((100vh - 260px) * 384 / 224));
      margin-inline: auto;
      image-rendering: pixelated;
      image-rendering: crisp-edges;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: #14111b;
      cursor: pointer;
    }

    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 12px 14px 4px;
    }

    .filter-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .search-input {
      flex: 1 1 170px;
      min-width: 150px;
      max-width: 240px;
      padding: 6px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-bright);
      background: var(--bg-inset);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 0.76rem;
    }

    .search-input::placeholder {
      color: var(--slate);
    }

    .empty-state {
      padding: 16px;
      margin: 14px;
      border-radius: 10px;
      border: 1px dashed var(--border-bright);
      background: var(--bg-inset);
      color: var(--text-muted);
      font-size: 0.85rem;
      display: none;
      flex-direction: column;
      gap: 10px;
    }

    .empty-state.visible {
      display: flex;
    }

    .code-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      background: #0d0b11;
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 0.78rem;
      color: var(--amber);
    }

    .agent-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
      gap: 10px;
      padding: 12px 14px 14px;
    }

    .agent-card {
      min-width: 0;
      text-align: left;
      width: 100%;
      padding: 11px 12px;
      border-radius: 10px;
      border: 1px solid var(--border-bright);
      background: var(--bg-elevated);
      color: var(--text-primary);
      cursor: pointer;
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 8px;
      transition: border-color 0.15s ease, background-color 0.15s ease;
    }

    .agent-card:hover {
      border-color: var(--text-muted);
      background: #2b2638;
    }

    .agent-card.selected {
      border-color: var(--amber);
      box-shadow: 0 0 0 1px var(--amber);
      background: #282233;
    }

    .agent-card.approval {
      border-color: var(--coral);
    }

    .card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .agent-title-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .agent-name {
      font-family: var(--font-mono);
      font-weight: 700;
      font-size: 0.92rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mini-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 5px;
      border: 1px solid var(--border-bright);
      background: var(--bg-inset);
      font-family: var(--font-mono);
      font-size: 0.68rem;
      color: var(--text-muted);
      white-space: nowrap;
    }

    ${Object.entries(CLI_COLORS).map(([cli, color]) =>
      `.mini-pill.cli-${cli} { color: ${color}; border-color: ${color}70; }`
    ).join('\n    ')}

    .mini-pill.run-live {
      border-color: rgba(76, 201, 240, 0.5);
      background: var(--cyan-soft);
      color: var(--cyan);
      font-weight: 700;
    }

    .mini-pill.run-wait {
      border-color: rgba(255, 107, 87, 0.5);
      background: var(--coral-soft);
      color: var(--coral-text);
      font-weight: 700;
    }

    .mini-pill.unread-hot {
      border-color: var(--amber);
      background: var(--amber-soft);
      color: var(--amber);
      font-weight: 700;
    }

    .mini-pill.runtime-warn {
      border-color: rgba(245, 185, 66, 0.5);
      color: var(--amber);
    }

    .status-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 9px;
      border-radius: 999px;
      font-family: var(--font-mono);
      font-size: 0.7rem;
      font-weight: 700;
      text-transform: uppercase;
      white-space: nowrap;
    }

    .status-idle { background: var(--mint-soft); color: var(--mint); }
    .status-busy { background: var(--cyan-soft); color: var(--cyan); }
    .status-starting { background: var(--amber-soft); color: var(--amber); }
    .status-waiting_approval { background: var(--coral-soft); color: var(--coral-text); }
    .status-stopped, .status-dead { background: rgba(170, 162, 186, 0.18); color: var(--slate); }

    .card-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }

    .usage-summary {
      overflow-wrap: anywhere;
    }

    .usage-line {
      display: block;
      font-size: 0.73rem;
      color: var(--text-muted);
    }

    .usage-bar {
      display: block;
      height: 4px;
      margin-top: 3px;
      border-radius: 2px;
      background: rgba(170, 162, 186, 0.18);
      overflow: hidden;
    }

    .usage-bar > span {
      display: block;
      height: 100%;
      background: var(--amber);
    }

    .inspector-body {
      padding: 14px 16px 16px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .attach-box {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      border-radius: 8px;
      background: var(--amber-soft);
      border: 1px solid var(--amber);
      font-family: var(--font-mono);
      font-size: 0.8rem;
    }

    .attach-box.visible {
      display: flex;
    }

    .attach-box.urgent {
      background: var(--coral-soft);
      border-color: var(--coral);
    }

    .cmd-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .inspector-meta {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
      font-family: var(--font-mono);
      font-size: 0.74rem;
      color: var(--text-muted);
      background: var(--bg-inset);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
    }

    .meta-line {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 18px;
    }

    .meta-line > span {
      display: flex;
      align-items: baseline;
      gap: 6px;
      min-width: 0;
      max-width: 100%;
    }

    .inspector-meta strong {
      color: var(--text-primary);
      min-width: 0;
      font-size: 0.8rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .screen-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
    }

    .screen-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
    }

    .screen-actions [role='group'] {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }

    .screen-box {
      background: #0c0a10;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px 14px;
      margin: 0;
      height: 360px;
      min-height: 220px;
      max-height: 680px;
      resize: vertical;
      overflow: auto;
      font-family: var(--font-mono);
      font-size: 0.83rem;
      line-height: 1.5;
      color: #ede7dc;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .tab-header-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 8px;
    }

    .tab-group {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .tablist {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .tab-btn[aria-selected="true"] {
      background: var(--amber-soft);
      border-color: var(--amber);
      color: var(--amber);
    }

    .feed-list {
      list-style: none;
      margin: 8px 0 0;
      padding: 0;
      max-height: 520px;
      overflow: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .feed-item.task-item {
      padding: 0;
      flex-shrink: 0;
    }

    .task-toggle {
      width: 100%;
      min-block-size: 44px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 9px 11px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--text-primary);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }

    .task-toggle:hover {
      background: #2b2638;
    }

    .task-toggle:focus-visible {
      outline-offset: -3px;
    }

    .task-preview {
      font-size: 0.96rem;
      line-height: 1.45;
      overflow-wrap: anywhere;
      max-width: 100%;
    }

    .task-line {
      width: 100%;
      overflow-wrap: anywhere;
      color: var(--text-muted);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 0.76rem;
    }

    .task-line::before {
      content: '▸';
      color: var(--text-muted);
    }

    .task-toggle[aria-expanded="true"] .task-line::before {
      content: '▾';
    }

    .task-duration {
      margin-left: auto;
      color: var(--text-muted);
    }

    .task-divider {
      list-style: none;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 4px;
      color: var(--text-muted);
      font-family: var(--font-mono);
      font-size: 0.74rem;
      font-weight: 700;
    }

    .task-divider::after {
      content: '';
      flex: 1;
      border-top: 1px solid var(--border);
    }

    .task-more {
      list-style: none;
      flex-shrink: 0;
    }

    .task-detail {
      padding: 8px 11px 10px;
      border-top: 1px solid var(--border);
    }

    .feed-item {
      background: var(--bg-inset);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 11px;
      font-size: 0.8rem;
    }

    .diff-view {
      margin-top: 8px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-size: 0.82rem;
    }

    .diff-view p {
      margin: 0;
    }

    .diff-note {
      color: var(--text-muted);
    }

    .diff-files {
      list-style: none;
      margin: 0;
      padding: 0;
      max-height: 180px;
      overflow: auto;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .diff-files li {
      display: flex;
      justify-content: space-between;
      gap: 10px;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg-inset);
      font-family: var(--font-mono);
      font-size: 0.76rem;
    }

    .diff-path {
      min-width: 0;
      word-break: break-all;
    }

    .diff-count {
      flex-shrink: 0;
      color: var(--text-muted);
    }

    .diff-patch {
      margin: 0;
      padding: 10px 0;
      max-height: 460px;
      overflow: auto;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: #0c0a10;
      font-family: var(--font-mono);
      font-size: 0.76rem;
      line-height: 1.5;
    }

    .diff-patch span {
      display: block;
      padding: 0 12px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .diff-add { background: var(--mint-soft); color: var(--mint); }
    .diff-del { background: var(--coral-soft); color: var(--coral-text); }
    .diff-hunk { color: var(--cyan); }
    .diff-file { color: var(--amber); font-weight: 700; margin-top: 8px; }

    .feed-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 0.72rem;
      color: var(--text-muted);
      margin-bottom: 5px;
    }

    .feed-head-left,
    .feed-head-right {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .outcome-pill {
      padding: 1px 6px;
      border-radius: 4px;
      font-size: 0.68rem;
      font-weight: 700;
    }

    .outcome-ok { background: var(--mint-soft); color: var(--mint); }
    .outcome-denied, .outcome-error { background: var(--coral-soft); color: var(--coral-text); }
    .outcome-warn { background: var(--amber-soft); color: var(--amber); }

    .task-steps {
      font-family: var(--font-mono);
      font-size: 0.7rem;
      color: var(--text-secondary, #b8aecb);
      margin: 2px 0 4px;
    }

    .task-reply {
      border-left: 2px solid var(--mint);
      padding-left: 8px;
      margin-top: 4px !important;
    }

    .task-reply-wait {
      border-left: 2px dashed var(--amber);
      padding-left: 8px;
      margin-top: 4px !important;
      color: var(--amber) !important;
    }

    .feed-body {
      font-family: var(--font-mono);
      font-size: 0.78rem;
      line-height: 1.45;
      color: var(--text-primary);
      white-space: pre-wrap;
      word-break: break-word;
      margin: 0;
    }

    .toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 60;
      padding: 9px 14px;
      border-radius: 8px;
      border: 1px solid var(--mint);
      background: #14221d;
      color: var(--mint);
      font-family: var(--font-mono);
      font-size: 0.8rem;
      font-weight: 700;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    }

    .toast.toast-error {
      border-color: var(--coral);
      background: #2a1519;
      color: #ffd7d1;
    }

    .key-badge {
      position: absolute;
      top: -8px;
      right: 8px;
      min-width: 18px;
      padding: 0 5px;
      border-radius: 5px;
      border: 1px solid var(--border-bright);
      background: var(--bg-inset);
      color: var(--text-muted);
      font-family: var(--font-mono);
      font-size: 0.68rem;
      font-weight: 700;
      line-height: 16px;
      text-align: center;
    }

    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation: none !important;
        transition: none !important;
        scroll-behavior: auto !important;
      }
    }

    .shortcut-hint {
      font-family: var(--font-mono);
      font-size: 0.72rem;
      color: var(--slate);
    }
  </style>
</head>
<body>
  <a href="#main-content" class="skip-link">${p('İçeriğe geç', 'Skip to content')}</a>

  <header class="topbar">
    <div class="brand">
      <div class="brand-badge" aria-hidden="true">OX</div>
      <div>
        <h1>Orknex Stage</h1>
        <p class="subtitle" id="topbar-subtitle">${p('Yalnızca izleme ekranı', 'View-only screen')}</p>
      </div>
    </div>

    <div class="toolbar">
      <span class="pill" id="conn-pill">
        <span class="pill-dot pulse" id="conn-dot"></span>
        <span id="conn-text">${p('Bağlanıyor...', 'Connecting...')}</span>
      </span>
      <span class="pill" id="count-pill">${p('0 aktif', '0 active')}</span>
      <span class="pill calm-pill" id="approval-pill">${p('Onay bekleyen yok', 'No approvals waiting')}</span>
      <span class="lang-switch" role="group" aria-label="${p('Dil', 'Language')}">
        <button type="button" class="btn btn-small${language === 'tr' ? ' active' : ''}" data-lang="tr" aria-pressed="${language === 'tr'}">TR</button>
        <button type="button" class="btn btn-small${language === 'en' ? ' active' : ''}" data-lang="en" aria-pressed="${language === 'en'}">EN</button>
      </span>
      <div class="menu-wrap">
        <button type="button" class="btn" id="menu-btn" aria-expanded="false" aria-controls="app-menu">${p('Menü ▾', 'Menu ▾')}</button>
        <div class="menu" id="app-menu" hidden>
          <button type="button" class="btn" id="toggle-stopped" aria-pressed="false">${p('Durdurulmuş ajanları göster', 'Show stopped agents')}</button>
          <button type="button" class="btn" id="toggle-motion" aria-pressed="false">${p('Animasyonu duraklat', 'Pause animation')}</button>
          <button type="button" class="btn" id="copy-stop-all-btn" title="${p('Panel salt okunurdur: komutu kopyalar, terminale yapıştırıp çalıştırırsın', 'The panel is read-only: it copies the command, you paste it into a terminal and run it')}">${p('Tümünü durdurma komutunu kopyala', 'Copy stop-all command')}</button>
          <span class="subtitle">${p('Son güncelleme', 'Last update')}: <span id="clock-pill">--:--:--</span></span>
        </div>
      </div>
    </div>
  </header>

  <div id="error-banner" class="banner" role="alert" aria-live="assertive" aria-atomic="true">
    <span id="error-text"></span>
  </div>

  <section id="limit-strip" class="limit-strip" role="status" aria-label="${p('Kotası dolan ajanlar', 'Agents that hit their usage limit')}" hidden>
    <strong id="limit-strip-title">${p('Kota doldu', 'Limit reached')}</strong>
    <ul id="limit-list"></ul>
  </section>
  <div id="stale-note" class="stale-note" hidden></div>

  <section id="approval-strip" class="approval-strip" aria-label="${p('Onay bekleyen ajanlar', 'Agents waiting for approval')}" hidden>
    <div class="approval-strip-left">
      <strong id="approval-strip-title" style="color:#ffd7d1">${p('Onay bekleniyor:', 'Waiting for approval:')}</strong>
      <p id="approval-explain" class="approval-explain"></p>
      <p id="approval-question" class="approval-question"></p>
      <div id="approval-chips" style="display:inline-flex;flex-wrap:wrap;gap:6px"></div>
    </div>
    <div class="approval-actions">
      <button type="button" class="btn btn-small btn-coral" id="approval-copy-btn">${p('Onay komutunu kopyala', 'Copy approve command')}</button>
      <button type="button" class="btn btn-small" id="approval-attach-btn">${p('Bağlan komutunu kopyala', 'Copy attach command')}</button>
    </div>
  </section>

  <div id="sr-status" class="sr-only" aria-live="polite"></div>

  <main id="main-content" tabindex="-1" class="layout">
    <section class="panel" aria-label="${p('Canlı sahne', 'Live stage')}">
      <div class="panel-head">
        <h2 class="panel-title">${p('Canlı sahne', 'Live stage')}</h2>
        <div class="legend" aria-label="${p('Durum renkleri', 'Status colors')}">
          <span class="legend-item"><span class="line-sample line-open" aria-hidden="true"></span>${p('açık görev', 'open task')}</span>
          <span class="legend-item"><span class="line-sample line-answered" aria-hidden="true"></span>${p('cevap geldi', 'answered')}</span>
        </div>
      </div>

      <div id="empty-state" class="empty-state">
        <strong>${p('Ajan yok. Toplantı da yok.', 'No agents. No meetings.')}</strong>
        <span>${p('Yeni bir pencerede orkestratörü başlat:', 'Start the orchestrator in a new window:')}</span>
        <div class="code-row">
          <code id="empty-cmd">ork claude orchestrator --model opus</code>
          <button type="button" class="btn btn-small" id="copy-empty-cmd">${p('Kopyala', 'Copy')}</button>
        </div>
        <span>${p('Pencereyi kapatma; arka plana almak için Ctrl+b sonra d.', 'Do not close the window; to send it to the background press Ctrl+b, then d.')}</span>
      </div>

      <div class="stage-wrap">
        <canvas id="office-canvas" width="384" height="224" role="img" aria-label="${p('Çalışan Orknex ajanlarını gösteren canlı sahne', 'Live stage showing the running Orknex agents')}"></canvas>
      </div>

    </section>

    <aside class="panel" aria-label="${p('Seçili ajan ve olay akışı', 'Selected agent and event feed')}">
      <div class="panel-head">
        <h2 class="panel-title" id="inspector-title">${p('Ajan detayı', 'Agent details')}</h2>
        <span class="status-badge status-stopped" id="inspector-badge">${p('Seçilmedi', 'Not selected')}</span>
      </div>

      <div class="inspector-body">
        <div class="agent-now" id="agent-now">
          <p id="agent-now-text">${p('Yükleniyor…', 'Loading…')}</p>
        </div>

        <div>
          <div class="tab-header-row">
            <div class="tab-group">
              <div class="tablist" role="tablist" aria-label="${p('Olay akışı sekmeleri', 'Event feed tabs')}">
                <button type="button" class="btn btn-small tab-btn" role="tab" id="tab-tasks" aria-selected="true" aria-controls="wrap-tasks" title="${p('Kim kime hangi görevi verdi, cevap geldi mi', 'Who gave which task to whom, and whether a reply came')}">${p('Görevler', 'Tasks')}</button>
                <button type="button" class="btn btn-small tab-btn" role="tab" id="tab-changes" aria-selected="false" aria-controls="wrap-changes" title="${p('Seçili ajanın değiştirdiği dosyalar', 'Files the selected agent changed')}">${p('Değişiklikler', 'Changes')}</button>
                <button type="button" class="btn btn-small tab-btn" role="tab" id="tab-messages" aria-selected="false" aria-controls="wrap-messages">${p('Mesajlar', 'Messages')}</button>
              </div>
              <div class="menu-wrap">
                <button type="button" class="btn btn-small" id="tab-more" aria-expanded="false" aria-controls="more-menu">${p('Diğer ▾', 'More ▾')}</button>
                <div class="menu" id="more-menu" hidden>
                  <button type="button" class="btn btn-small" id="tab-runs" aria-pressed="false" aria-controls="wrap-runs">${p('Çalışmalar', 'Runs')}</button>
                  <button type="button" class="btn btn-small" id="tab-audit" aria-pressed="false" aria-controls="wrap-audit">${p('Denetim kaydı', 'Audit log')}</button>
                </div>
              </div>
            </div>
            <button type="button" class="btn btn-small" id="toggle-scope-filter" aria-pressed="false">${p('Sadece seçili ajan', 'Selected agent only')}</button>
          </div>

          <div id="wrap-tasks" role="tabpanel" aria-labelledby="tab-tasks"><ul id="panel-tasks" class="feed-list scroller"><li class="feed-item">${p('Yükleniyor…', 'Loading…')}</li></ul></div>
          <div id="wrap-changes" role="tabpanel" aria-labelledby="tab-changes" hidden><div id="panel-changes" class="diff-view"><p class="diff-note">${p('Yükleniyor…', 'Loading…')}</p></div></div>
          <div id="wrap-messages" role="tabpanel" aria-labelledby="tab-messages" hidden><ul id="panel-messages" class="feed-list scroller"><li class="feed-item">${p('Yükleniyor…', 'Loading…')}</li></ul></div>
          <div id="wrap-runs" role="region" aria-label="${p('Çalışmalar', 'Runs')}" hidden><ul id="panel-runs" class="feed-list scroller"><li class="feed-item">${p('Yükleniyor…', 'Loading…')}</li></ul></div>
          <div id="wrap-audit" role="region" aria-label="${p('Denetim kaydı', 'Audit log')}" hidden><ul id="panel-audit" class="feed-list scroller"><li class="feed-item">${p('Yükleniyor…', 'Loading…')}</li></ul></div>
        </div>

        <details class="fold" id="terminal-details">
          <summary>${p('Canlı terminal', 'Live terminal')}</summary>
          <div class="fold-body">
            <div class="screen-header">
              <span class="subtitle">${p('Gizli veriler maskelendi', 'Secrets are masked')} · <span id="screen-meta">—</span></span>
              <div class="screen-actions">
                <div role="group" aria-label="${p('Terminal satır sayısı', 'Terminal line count')}">
                  <button type="button" class="btn btn-small" aria-pressed="false" data-lines="30" aria-label="30${p(' satır', ' lines')}">30</button>
                  <button type="button" class="btn btn-small active" aria-pressed="true" data-lines="60" aria-label="60${p(' satır', ' lines')}">60</button>
                  <button type="button" class="btn btn-small" aria-pressed="false" data-lines="100" aria-label="100${p(' satır', ' lines')}">100</button>
                </div>
                <button type="button" class="btn btn-small" id="scroll-bottom-btn">${p('En alta in', 'Scroll to bottom')}</button>
                <button type="button" class="btn btn-small" id="copy-screen-btn">${p('Ekranı kopyala', 'Copy screen')}</button>
              </div>
            </div>
            <pre id="screen-output" class="screen-box scroller" tabindex="0">${p('Ajan seçildiğinde gizli verileri maskelenmiş terminal çıktısı burada görünür.', 'When an agent is selected, its terminal output (with secrets masked) appears here.')}</pre>
          </div>
        </details>

        <details class="fold" id="agent-details">
          <summary>${p('Ayrıntılar', 'Details')}</summary>
          <div class="fold-body">
            <p id="usage-summary" class="subtitle usage-summary" hidden></p>
            <div id="agent-usage"></div>
            <div class="inspector-meta" id="inspector-meta">
              <div class="meta-line">
                <span>${p('Proje', 'Project')}<strong id="meta-project">—</strong></span>
                <span>${p('Rol', 'Role')}<strong id="meta-role">—</strong></span>
              </div>
              <div class="meta-line">
                <span>${p('Ajan ID', 'Agent ID')}<strong id="meta-id">—</strong></span>
                <span>CLI<strong id="meta-depth">—</strong></span>
              </div>
              <div class="meta-line">
                <span>${p('Dal', 'Branch')}<strong id="meta-branch">—</strong></span>
                <span>${p('Klasör', 'Folder')}<strong id="meta-cwd">—</strong></span>
              </div>
              <div class="meta-line">
                <span>${p('Okunmamış mesaj', 'Unread messages')}<strong id="meta-unread">—</strong></span>
                <span>${p('Son güncelleme', 'Last update')}<strong id="meta-updated">—</strong></span>
              </div>
            </div>
            <div class="attach-box" id="attach-box">
              <span id="attach-cmd">orknex attach main</span>
              <button type="button" class="btn btn-small" id="copy-attach-btn">${p('Bağlan komutunu kopyala', 'Copy attach command')}</button>
            </div>
            <div class="cmd-toolbar" id="cmd-toolbar">
              <button type="button" class="btn btn-small" id="copy-send-btn" disabled>${p('Mesaj komutunu kopyala', 'Copy send command')}</button>
              <button type="button" class="btn btn-small" id="copy-stop-btn" disabled>${p('Durdurma komutunu kopyala', 'Copy stop command')}</button>
              <button type="button" class="btn btn-small" id="copy-watch-btn" disabled>${p('İzleme komutunu kopyala', 'Copy watch command')}</button>
              <button type="button" class="btn btn-small" id="copy-cwd-btn" disabled>${p('Klasör yolunu kopyala', 'Copy folder path')}</button>
            </div>
            <span class="shortcut-hint">${p('Kısayollar: 0-6 ajan seç · C bağlan komutunu kopyala', 'Shortcuts: 0-6 select agent · C copy attach command')}</span>
          </div>
        </details>
      </div>
    </aside>

    <section class="panel" id="team" aria-label="${p('Ekip', 'Team')}">
      <div class="filter-bar">
        <div class="filter-pills" role="group" aria-label="${p('Durum filtresi', 'Status filter')}">
          <button type="button" class="btn btn-small active" aria-pressed="true" data-status-filter="all">${p('Tümü', 'All')}</button>
          <button type="button" class="btn btn-small" aria-pressed="false" data-status-filter="waiting_approval">${p('Onay', 'Approval')}</button>
          <button type="button" class="btn btn-small" aria-pressed="false" data-status-filter="busy">${p('Çalışıyor', 'Working')}</button>
          <button type="button" class="btn btn-small" aria-pressed="false" data-status-filter="idle">${p('Boşta', 'Idle')}</button>
        </div>
        <input
          type="search"
          id="agent-search"
          class="search-input"
          placeholder="${p('Ajan, CLI veya dal ara', 'Search agent, CLI or branch')}..."
          aria-label="${p('Ajan, CLI veya dal ara', 'Search agent, CLI or branch')}"
        >
      </div>

      <div id="agent-grid" class="agent-grid" aria-label="${p('Ajan listesi', 'Agent list')}"></div>
    </section>
  </main>

  <div id="copy-toast" class="toast" role="status" aria-live="polite" hidden></div>

  <script nonce="${nonce}">
    (function () {
      ${VIEW_HELPERS}
      const CLI_COLORS = ${JSON.stringify(CLI_COLORS)};
      function cliMarker(cli) {
        const key = Object.prototype.hasOwnProperty.call(CLI_COLORS, cli) ? cli : 'claude';
        return { className: 'cli-' + key, color: CLI_COLORS[key] };
      }
      const canvas = document.getElementById('office-canvas');
      const ctx = canvas.getContext('2d');
      // Browser-only choice: a cookie the server reads on the next load; nothing is saved by Orknex.
      document.querySelectorAll('[data-lang]').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.cookie = 'orknex_lang=' + btn.dataset.lang + '; Path=/; SameSite=Strict; Max-Age=31536000';
          location.reload();
        });
      });
      const menuBtn = document.getElementById('menu-btn');
      const appMenu = document.getElementById('app-menu');
      const tabMore = document.getElementById('tab-more');
      const moreMenu = document.getElementById('more-menu');
      const agentNow = document.getElementById('agent-now');
      const agentNowText = document.getElementById('agent-now-text');
      const terminalDetails = document.getElementById('terminal-details');
      const connDot = document.getElementById('conn-dot');
      const connText = document.getElementById('conn-text');
      const countPill = document.getElementById('count-pill');
      const approvalPill = document.getElementById('approval-pill');
      const clockPill = document.getElementById('clock-pill');
      const errorBanner = document.getElementById('error-banner');
      const errorText = document.getElementById('error-text');
      const approvalStrip = document.getElementById('approval-strip');
      const approvalStripTitle = document.getElementById('approval-strip-title');
      const approvalChips = document.getElementById('approval-chips');
      const limitStrip = document.getElementById('limit-strip');
      const limitStripTitle = document.getElementById('limit-strip-title');
      const limitList = document.getElementById('limit-list');
      const approvalCopyBtn = document.getElementById('approval-copy-btn');
      const approvalAttachBtn = document.getElementById('approval-attach-btn');
      const approvalQuestionEl = document.getElementById('approval-question');
      const approvalExplainEl = document.getElementById('approval-explain');
      const srStatus = document.getElementById('sr-status');
      const emptyState = document.getElementById('empty-state');
      const agentGrid = document.getElementById('agent-grid');
      const agentSearch = document.getElementById('agent-search');
      const filterButtons = Array.from(document.querySelectorAll('[data-status-filter]'));
      const lineButtons = Array.from(document.querySelectorAll('[data-lines]'));
      const toggleStoppedBtn = document.getElementById('toggle-stopped');
      const toggleMotionBtn = document.getElementById('toggle-motion');
      const toggleScopeBtn = document.getElementById('toggle-scope-filter');
      const copyEmptyBtn = document.getElementById('copy-empty-cmd');
      const emptyCmdEl = document.getElementById('empty-cmd');
      const inspectorTitle = document.getElementById('inspector-title');
      const inspectorBadge = document.getElementById('inspector-badge');
      const attachBox = document.getElementById('attach-box');
      const attachCmdEl = document.getElementById('attach-cmd');
      const copyAttachBtn = document.getElementById('copy-attach-btn');
      const copySendBtn = document.getElementById('copy-send-btn');
      const copyStopBtn = document.getElementById('copy-stop-btn');
      const copyStopAllBtn = document.getElementById('copy-stop-all-btn');
      const copyWatchBtn = document.getElementById('copy-watch-btn');
      const copyCwdBtn = document.getElementById('copy-cwd-btn');
      const scrollBottomBtn = document.getElementById('scroll-bottom-btn');
      const copyScreenBtn = document.getElementById('copy-screen-btn');
      const metaId = document.getElementById('meta-id');
      const metaDepth = document.getElementById('meta-depth');
      const metaBranch = document.getElementById('meta-branch');
      const metaUnread = document.getElementById('meta-unread');
      const metaUpdated = document.getElementById('meta-updated');
      const metaCwd = document.getElementById('meta-cwd');
      const screenMeta = document.getElementById('screen-meta');
      const screenOutput = document.getElementById('screen-output');
      const tabTasks = document.getElementById('tab-tasks');
      const panelTasks = document.getElementById('panel-tasks');
      const wrapTasks = document.getElementById('wrap-tasks');
      const tabRuns = document.getElementById('tab-runs');
      const tabMessages = document.getElementById('tab-messages');
      const tabAudit = document.getElementById('tab-audit');
      const panelRuns = document.getElementById('panel-runs');
      const panelMessages = document.getElementById('panel-messages');
      const panelAudit = document.getElementById('panel-audit');
      const wrapRuns = document.getElementById('wrap-runs');
      const wrapMessages = document.getElementById('wrap-messages');
      const wrapAudit = document.getElementById('wrap-audit');
      const tabChanges = document.getElementById('tab-changes');
      const wrapChanges = document.getElementById('wrap-changes');
      const panelChanges = document.getElementById('panel-changes');
      const copyToast = document.getElementById('copy-toast');
      const staleNote = document.getElementById('stale-note');

      const ANSWERED_TASKS_SHOWN = 5;
      const WORKER_CAPACITY = 6;
      const OP_SLOT = { x: 192, y: 111 };
      const OP_SCALE = 1.4;
      const DESK_PLATE_MAX_W = 122;
      const OP_PLATE_MAX_W = 124;
      const DOOR_POS = OP_SLOT;
      // All drawing math and click mapping use the logical 384x224 space; the backing store is
      // scaled so text and edges stay crisp on HiDPI screens.
      const LOGICAL_W = 384;
      const LOGICAL_H = 224;
      const CANVAS_SCALE = Math.min(3, Math.max(2, Math.ceil(window.devicePixelRatio || 1)));
      canvas.width = LOGICAL_W * CANVAS_SCALE;
      canvas.height = LOGICAL_H * CANVAS_SCALE;

      // Crop the unused top and bottom margins only for a single row of desks.
      let stageInset = 0;
      function deskScale(big) {
        return (big ? OP_SCALE : 1) * (stageInset ? 1.16 : 1);
      }

      const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

      const state = {
        snapshot: null,
        approvalTarget: null,
        selectedAgentId: null,
        prevRenderedAgentId: null,
        includeStopped: false,
        statusFilter: 'all',
        searchQuery: '',
        onlySelectedFeed: false,
        screenLines: 60,
        paused: reduceMotionQuery.matches,
        source: null,
        seenMessageIds: new Set(),
        firstLoad: true,
        flyingPackets: [],
        lastAlertKey: '',
        lastSnapshotAt: 0,
        pollMs: 1500,
        stale: false,
        staleAnnounced: false,
        screenRequestedFor: null,
        feedSig: { tasks: '', runs: '', messages: '', audit: '' },
        screenSig: '',
        diffAgentId: null,
        diffSig: '',
        diffLoading: null,
        expandedTasks: new Set(),
        // Local view toggle only: answered tasks beyond the newest few stay folded until asked.
        showOlderTasks: false,
        sse503Streak: 0,
        toastTimer: null,
        frame: 0,
        lastTick: 0
      };

      function announce(msg) {
        srStatus.textContent = msg;
      }

      function showToast(msg, isError) {
        if (state.toastTimer) {
          clearTimeout(state.toastTimer);
        }
        copyToast.textContent = msg;
        copyToast.classList.toggle('toast-error', Boolean(isError));
        copyToast.hidden = false;
        state.toastTimer = setTimeout(() => {
          copyToast.hidden = true;
        }, 2000);
      }

      function copyText(value, label) {
        if (!value) return;
        const finish = () => {
          announce(label + '${p(' panoya kopyalandı', ' copied to clipboard')}');
          showToast(label + '${p(' kopyalandı ✓', ' copied ✓')}');
        };
        const fail = () => {
          announce('${p('Kopyalanamadı', 'Copy failed')}');
          showToast('${p('Kopyalanamadı', 'Copy failed')}', true);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(value).then(finish).catch(fail);
        } else {
          fail();
        }
      }

      function formatClock(isoString) {
        if (!isoString) return '--:--:--';
        const d = new Date(isoString);
        if (Number.isNaN(d.getTime())) return '--:--:--';
        return d.toLocaleTimeString('${p('tr-TR', 'en-GB')}', { hour12: false });
      }

      // Feed timestamps: time only for today, otherwise day.month + time.
      function formatFeedTime(isoString) {
        if (!isoString) return '--:--:--';
        const d = new Date(isoString);
        if (Number.isNaN(d.getTime())) return '--:--:--';
        const time = d.toLocaleTimeString('${p('tr-TR', 'en-GB')}', { hour12: false });
        if (d.toDateString() === new Date().toDateString()) return time;
        return d.toLocaleDateString('${p('tr-TR', 'en-GB')}', { day: '2-digit', month: '2-digit' }) + ' ' + time;
      }

      function formatRelative(isoString) {
        if (!isoString) return '—';
        const ts = Date.parse(isoString);
        if (Number.isNaN(ts)) return '—';
        const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
        if (diffSec < 15) return '${p('şimdi', 'now')}';
        if (diffSec < 60) return String(diffSec) + '${p(' sn önce', ' s ago')}';
        const diffMin = Math.floor(diffSec / 60);
        if (diffMin < 60) return String(diffMin) + '${p(' dk önce', ' min ago')}';
        const diffHr = Math.floor(diffMin / 60);
        return String(diffHr) + '${p(' sa önce', ' h ago')}';
      }

      function isAlive(agent) {
        return agent.status !== 'stopped' && agent.status !== 'dead';
      }

      // A real approval wait; a usage-limit notice also reports waiting_approval but is not one.
      function isApprovalWaiter(agent) {
        return agent.status === 'waiting_approval' && !agent.limitNotice;
      }

      function waitedMs(agent) {
        const since = Date.parse(agent.lastStateAt);
        return Number.isNaN(since) ? 0 : Math.max(0, Date.now() - since);
      }

      function longestWaiter(agents) {
        const waiters = agents.filter(isApprovalWaiter);
        waiters.sort((x, y) => waitedMs(y) - waitedMs(x));
        return waiters[0] || null;
      }

      function formatWait(ms) {
        const sec = Math.floor(ms / 1000);
        if (sec < 60) return String(sec) + '${p(' sn', ' s')}';
        const min = Math.floor(sec / 60);
        if (min < 60) return String(min) + '${p(' dk', ' min')}';
        return String(Math.floor(min / 60)) + '${p(' sa', ' h')}';
      }

      /** The orchestrator: a live root agent (any AI) that is named like one or has started helpers. */
      function operatorAgentOf(list) {
        return (
          list.find(
            (a) =>
              !a.parentId &&
              (a.status === 'idle' || a.status === 'busy' || a.status === 'waiting_approval' || a.status === 'starting') &&
              (/orchestr/i.test(a.name) || list.some((c) => c.parentId === a.id))
          ) || null
        );
      }

      // The one shared order: the orchestrator first (it has the operator desk), then approval waiters
      // (stable). Desks, cards and the number keys follow it.
      function orderAgents(list) {
        const ordered = list
          .map((a, i) => ({ a, i }))
          .sort((x, y) => {
            const xw = isApprovalWaiter(x.a) ? 0 : 1;
            const yw = isApprovalWaiter(y.a) ? 0 : 1;
            return xw - yw || x.i - y.i;
          })
          .map((e) => e.a);
        const op = operatorAgentOf(list);
        return op ? [op, ...ordered.filter((a) => a.id !== op.id)] : ordered;
      }

      /** Seats on the canvas: the operator desk (only when an orchestrator exists) plus six desks. */
      function seatCount(list) {
        return operatorAgentOf(list) ? WORKER_CAPACITY + 1 : WORKER_CAPACITY;
      }

      function seatSlot(list, idx) {
        const hasHub = Boolean(operatorAgentOf(list));
        if (hasHub && idx === 0) return OP_SLOT;
        const offset = hasHub ? 1 : 0;
        return workerSlot(idx - offset, Math.min(WORKER_CAPACITY, list.length - offset), hasHub);
      }

      /**
       * Desk number (the same on the canvas, the cards and the number keys): 0 is the operator desk
       * (the orchestrator), 1-6 are the other desks. -1 when the agent has no desk.
       */
      function deskNumber(agentId) {
        if (!state.snapshot) return -1;
        const list = state.snapshot.agents;
        const idx = orderAgents(list).findIndex((a) => a.id === agentId);
        if (idx < 0 || idx >= seatCount(list)) return -1;
        return operatorAgentOf(list) ? idx : idx + 1;
      }

      // Nothing selected, or the selection stopped: the longest-waiting approval, else the first live agent.
      function resolveSelected(agents) {
        const current = agents.find((a) => a.id === state.selectedAgentId);
        if (current && (isAlive(current) || state.includeStopped)) return current;
        return longestWaiter(agents) || agents.find(isAlive) || agents[0] || null;
      }

      function getSelectedAgent() {
        if (!state.snapshot || !state.snapshot.agents.length) return null;
        return resolveSelected(state.snapshot.agents);
      }

      function getFilteredAgents() {
        if (!state.snapshot) return [];
        const q = state.searchQuery.trim().toLowerCase();
        const filtered = state.snapshot.agents.filter((a) => {
          if (state.statusFilter === 'waiting_approval') {
            if (!isApprovalWaiter(a)) return false; // a usage limit is not an approval
          } else if (state.statusFilter !== 'all' && a.status !== state.statusFilter) {
            return false;
          }
          if (!q) return true;
          const haystack = (
            a.name + ' ' + a.cli + ' ' + (a.worktreeBranch || '') + ' ' + (a.project || '') + ' ' + a.id
          ).toLowerCase();
          return haystack.includes(q);
        });
        return orderAgents(filtered);
      }

      function setPressed(btn, pressed) {
        btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      }

      // Dim the data and say how old it is; recomputed every second while stale.
      function syncStale() {
        document.body.classList.toggle('is-stale', state.stale);
        if (!state.stale) {
          staleNote.hidden = true;
          state.staleAnnounced = false;
          return;
        }
        const ageSec = state.lastSnapshotAt
          ? Math.max(0, Math.floor((Date.now() - state.lastSnapshotAt) / 1000))
          : 0;
        staleNote.textContent = '${p('Veri eski — son güncelleme ', 'Data is stale — last update ')}' + String(ageSec) + '${p(' sn önce', ' s ago')}';
        staleNote.hidden = false;
        if (!state.staleAnnounced) {
          state.staleAnnounced = true;
          announce('${p('Veri eski, bağlantı yenileniyor', 'Data is stale, reconnecting')}');
        }
      }

      function setStale(message) {
        state.stale = true;
        connDot.classList.add('error');
        connText.textContent = '${p('Veri eski', 'Stale data')}';
        errorText.textContent = message;
        errorBanner.classList.add('visible');
        syncStale();
      }

      function updateTitle(waitingCount) {
        document.title = waitingCount > 0
          ? '(' + String(waitingCount) + '${p(') Onay bekliyor — Orknex Stage', ') Approval needed — Orknex Stage')}'
          : 'Orknex Stage';
      }

      function updateMotionButton() {
        toggleMotionBtn.textContent = state.paused ? '${p('Animasyonu başlat', 'Start animation')}' : '${p('Animasyonu duraklat', 'Pause animation')}';
        setPressed(toggleMotionBtn, state.paused);
        if (state.paused) {
          connDot.classList.remove('pulse');
        } else {
          connDot.classList.add('pulse');
        }
      }

      reduceMotionQuery.addEventListener('change', (event) => {
        state.paused = event.matches;
        updateMotionButton();
        drawScene(performance.now());
      });

      toggleMotionBtn.addEventListener('click', () => {
        state.paused = !state.paused;
        updateMotionButton();
        announce(state.paused ? '${p('Sahne animasyonu duraklatıldı', 'Stage animation paused')}' : '${p('Sahne animasyonu başlatıldı', 'Stage animation started')}');
        drawScene(performance.now());
      });

      toggleStoppedBtn.addEventListener('click', () => {
        state.includeStopped = !state.includeStopped;
        toggleStoppedBtn.classList.toggle('active', state.includeStopped);
        setPressed(toggleStoppedBtn, state.includeStopped);
        toggleStoppedBtn.textContent = state.includeStopped
          ? '${p('Durdurulmuş ajanları gizle', 'Hide stopped agents')}'
          : '${p('Durdurulmuş ajanları göster', 'Show stopped agents')}';
        connectEvents();
      });

      toggleScopeBtn.addEventListener('click', () => {
        state.onlySelectedFeed = !state.onlySelectedFeed;
        toggleScopeBtn.classList.toggle('active', state.onlySelectedFeed);
        setPressed(toggleScopeBtn, state.onlySelectedFeed);
        if (state.snapshot) {
          renderFeeds(state.snapshot);
        }
      });

      filterButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
          state.statusFilter = btn.getAttribute('data-status-filter') || 'all';
          filterButtons.forEach((b) => {
            b.classList.toggle('active', b === btn);
            setPressed(b, b === btn);
          });
          if (state.snapshot) {
            renderAgentGrid(getFilteredAgents());
          }
        });
      });

      agentSearch.addEventListener('input', () => {
        state.searchQuery = agentSearch.value;
        if (state.snapshot) {
          renderAgentGrid(getFilteredAgents());
        }
      });

      lineButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = Number(btn.getAttribute('data-lines') || '60');
          if (!Number.isFinite(val) || val === state.screenLines) return;
          state.screenLines = val;
          lineButtons.forEach((b) => {
            b.classList.toggle('active', b === btn);
            setPressed(b, b === btn);
          });
          connectEvents();
        });
      });

      copyEmptyBtn.addEventListener('click', () => {
        copyText(emptyCmdEl.textContent || '', '${p('Başlatma komutu', 'Start command')}');
      });

      copyAttachBtn.addEventListener('click', () => {
        copyText(attachCmdEl.textContent || '', '${p('Bağlan komutu', 'Attach command')}');
      });

      approvalCopyBtn.addEventListener('click', () => {
        const target = state.approvalTarget;
        if (target) {
          copyText(approveCommandFor(target), '${p('Onay komutu', 'Approve command')}');
        }
      });

      approvalAttachBtn.addEventListener('click', () => {
        const target = state.approvalTarget;
        if (target) {
          copyText('orknex attach ' + target.name, '${p('Bağlan komutu', 'Attach command')}');
        }
      });

      copySendBtn.addEventListener('click', () => {
        const selected = getSelectedAgent();
        if (!selected) return;
        const cmd =
          'orknex send --to ' +
          selected.name +
          ' --body "${p('durum raporu ver', 'give a status report')}" --idempotency-key msg-' +
          String(Date.now());
        copyText(cmd, '${p('Mesaj komutu', 'Send command')}');
      });

      copyStopBtn.addEventListener('click', () => {
        const selected = getSelectedAgent();
        if (!selected) return;
        copyText('orknex stop ' + selected.name, '${p('Durdurma komutu', 'Stop command')}');
      });

      copyStopAllBtn.addEventListener('click', () => {
        copyText('orknex stop --all', '${p('Tümünü durdurma komutu', 'Stop-all command')}');
      });

      copyWatchBtn.addEventListener('click', () => {
        copyText('orknex status --watch --interval 2', '${p('Canlı izle komutu', 'Live watch command')}');
      });

      copyCwdBtn.addEventListener('click', () => {
        const selected = getSelectedAgent();
        if (!selected) return;
        copyText(selected.cwd, '${p('Klasör yolu', 'Folder path')}');
      });

      scrollBottomBtn.addEventListener('click', () => {
        screenOutput.scrollTop = screenOutput.scrollHeight;
      });

      copyScreenBtn.addEventListener('click', () => {
        copyText(screenOutput.textContent || '', '${p('Ekran çıktısı', 'Screen output')}');
      });

      // A button that shows a small list of buttons; Escape or a click elsewhere closes it.
      function setupMenu(button, menu) {
        const setOpen = (open) => {
          menu.hidden = !open;
          button.setAttribute('aria-expanded', open ? 'true' : 'false');
        };
        button.addEventListener('click', () => setOpen(menu.hidden));
        document.addEventListener('click', (event) => {
          if (!button.contains(event.target) && !menu.contains(event.target)) setOpen(false);
        });
        const wrap = button.parentElement;
        wrap.addEventListener('keydown', (event) => {
          if (event.key === 'Escape' && !menu.hidden) {
            setOpen(false);
            button.focus();
          }
        });
        wrap.addEventListener('focusout', (event) => {
          if (event.relatedTarget && !wrap.contains(event.relatedTarget)) setOpen(false);
        });
        return setOpen;
      }

      setupMenu(menuBtn, appMenu);
      const setMoreOpen = setupMenu(tabMore, moreMenu);

      // The terminal starts closed; the user's choice is remembered in this browser.
      const TERMINAL_OPEN_KEY = 'orknex.ui.terminalOpen';
      try {
        terminalDetails.open = window.localStorage.getItem(TERMINAL_OPEN_KEY) === '1';
      } catch {
        // Storage can be blocked; the terminal then just starts closed.
      }
      terminalDetails.addEventListener('toggle', () => {
        try {
          window.localStorage.setItem(TERMINAL_OPEN_KEY, terminalDetails.open ? '1' : '0');
        } catch {
          // Not remembered, still works.
        }
        if (terminalDetails.open) screenOutput.scrollTop = screenOutput.scrollHeight;
      });

      function switchTab(targetTab) {
        const tabs = [
          { btn: tabTasks, panel: wrapTasks },
          { btn: tabChanges, panel: wrapChanges },
          { btn: tabRuns, panel: wrapRuns },
          { btn: tabMessages, panel: wrapMessages },
          { btn: tabAudit, panel: wrapAudit }
        ];
        tabs.forEach((item) => {
          const active = item.btn === targetTab;
          const isTab = item.btn.getAttribute('role') === 'tab';
          item.btn.setAttribute(isTab ? 'aria-selected' : 'aria-pressed', active ? 'true' : 'false');
          item.btn.classList.toggle('active', active);
          item.panel.hidden = !active;
        });
        const inMore = targetTab === tabRuns || targetTab === tabAudit;
        tabMore.classList.toggle('active', inMore);
        tabMore.textContent = inMore
          ? '${p('Diğer: ', 'More: ')}' + (targetTab === tabRuns ? '${p('Çalışmalar', 'Runs')}' : '${p('Denetim kaydı', 'Audit log')}') + ' ▾'
          : '${p('Diğer ▾', 'More ▾')}';
        // The changes tab is always about the selected agent, so the filter means nothing there.
        toggleScopeBtn.hidden = targetTab === tabChanges;
        if (inMore) {
          setMoreOpen(false);
          tabMore.focus();
        }
      }

      tabTasks.addEventListener('click', () => switchTab(tabTasks));
      tabChanges.addEventListener('click', () => {
        switchTab(tabChanges);
        loadDiff();
      });
      tabRuns.addEventListener('click', () => switchTab(tabRuns));
      tabMessages.addEventListener('click', () => switchTab(tabMessages));
      tabAudit.addEventListener('click', () => switchTab(tabAudit));

      const allTabs = [tabTasks, tabChanges, tabMessages];
      allTabs.forEach((tab, idx) => {
        tab.addEventListener('keydown', (event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault();
            const delta = event.key === 'ArrowRight' ? 1 : -1;
            const next = allTabs[(idx + delta + allTabs.length) % allTabs.length];
            next.focus();
            next.click();
          }
        });
      });

      document.addEventListener('keydown', (event) => {
        const activeTag = document.activeElement ? document.activeElement.tagName : '';
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;

        if (event.key >= '0' && event.key <= '6' && state.snapshot) {
          // Same numbering as the desks and the card badges: 0 = operator desk, 1-6 = the other desks.
          const list = state.snapshot.agents;
          const idx = operatorAgentOf(list) ? Number(event.key) : Number(event.key) - 1;
          const agent = idx >= 0 ? orderAgents(list)[idx] : undefined;
          if (agent) {
            selectAgent(agent.id);
          }
        } else if (event.key === 'c' || event.key === 'C') {
          const selected = getSelectedAgent();
          if (selected && selected.status !== 'stopped' && selected.status !== 'dead') {
            copyText('orknex attach ' + selected.name, '${p('Bağlan komutu', 'Attach command')}');
          }
        }
      });

      function statusColor(status) {
        if (status === 'idle') return '#4be39f';
        if (status === 'busy') return '#4cc9f0';
        if (status === 'waiting_approval') return '#ff6b57';
        if (status === 'starting') return '#f5b942';
        return '#6d667a';
      }

      function statusLabelTr(status) {
        if (status === 'idle') return '${p('Boşta', 'Idle')}';
        if (status === 'busy') return '${p('Çalışıyor', 'Working')}';
        if (status === 'waiting_approval') return '${p('Onay Bekliyor', 'Needs approval')}';
        if (status === 'starting') return '${p('Başlıyor', 'Starting')}';
        if (status === 'stopped') return '${p('Durdu', 'Stopped')}';
        if (status === 'dead') return '${p('Koptu', 'Disconnected')}';
        return status;
      }

      function pendingApprovalFor(agent) {
        const list = state.snapshot && Array.isArray(state.snapshot.pendingApprovals)
          ? state.snapshot.pendingApprovals
          : [];
        return list.find((p) => p.agentId === agent.id) || null;
      }

      // Advice computed by the server; the raw question stays visible next to it.
      function explanationText(pending, separator) {
        const e = pending ? pending.explanation : null;
        return e ? e.summary + separator + e.risk : '';
      }

      // Same code listPendingApprovals already computed. No code: point at the approvals list.
      function approveCommandFor(agent) {
        const pending = pendingApprovalFor(agent);
        if (pending && pending.code) {
          return 'orknex approve ' + agent.name + ' --code ' + pending.code;
        }
        return 'orknex approvals';
      }

      function wakeLabelTr(message, snapshot) {
        const wakeStatus = message.wakeStatus;
        if (wakeStatus === 'sent') return '${p('uyandırıldı', 'woken up')}';
        if (wakeStatus === 'deferred_busy') return '${p('çalışıyor, sonra iletilecek', 'working, will be delivered later')}';
        if (wakeStatus === 'blocked_approval') return '${p('onay beklediği için iletilmedi', 'not delivered because it is waiting for approval')}';
        if (wakeStatus === 'target_dead') return '${p('hedef kapalı', 'target is closed')}';
        if (wakeStatus === 'not_attempted') {
          if (message.toAgentId === 'operator') return '${p('operatör kutusunda', 'in the operator inbox')}';
          const agent = findAgentById(snapshot, message.toAgentId);
          if (agent && agent.cli === 'grok') return '${p('uyandırılmadı — orknex setup-grok', 'not woken up — orknex setup-grok')}';
          if (agent && agent.cli === 'gemini') return '${p('uyandırılmadı — orknex setup-agy', 'not woken up — orknex setup-agy')}';
          return '${p('uyandırılmadı', 'not woken up')}';
        }
        return wakeStatus;
      }

      function deliveryLabelTr(delivery) {
        if (delivery === 'cancelled') return '${p('iptal edildi', 'cancelled')}';
        if (delivery === 'read') return '${p('okundu', 'read')}';
        if (delivery === 'delivered') return '${p('iletildi, okunmadı', 'delivered, unread')}';
        if (delivery === 'waiting_busy') return '${p('ajan meşgul, bekliyor', 'agent is busy, waiting')}';
        if (delivery === 'held_approval') return '${p('onay bekliyor, iletilmedi', 'waiting for approval, not delivered')}';
        if (delivery === 'target_gone') return '${p('ajan kapalı', 'agent is closed')}';
        if (delivery === 'stuck') return '${p('takıldı, uzun süredir okunmadı', 'stuck, unread for a long time')}';
        return '';
      }

      const AUDIT_ACTION_TR = {
        agent_limit: '${p('Ajan sınıra takıldı', 'Agent hit a usage limit')}',
        agent_limit_cleared: '${p('Ajan sınırı kalktı', 'Agent usage limit cleared')}',
        agent_resume: '${p('Ajan devam ettirildi', 'Agent resumed')}',
        agent_wake: '${p('Ajan uyandırıldı', 'Agent woken')}',
        approval_wait_alert: '${p('Onay bekleme uyarısı', 'Approval waiting alert')}',
        issue_start: '${p('Issue işi başlatıldı', 'Issue job started')}',
        mode_change: '${p('Mod değişti', 'Mode changed')}',
        note_add: '${p('Not eklendi', 'Note added')}',
        note_remove: '${p('Not silindi', 'Note removed')}',
        operator_approve: '${p('Operatör onayı', 'Operator approval')}',
        resume_verified: '${p('Devam doğrulandı', 'Resume verified')}',
        retention_change: '${p('Saklama süresi değişti', 'Retention changed')}',
        retention_prune: '${p('Eski kayıtlar temizlendi', 'Old records pruned')}',
        review_feedback: '${p('İnceleme yorumu', 'Review comments')}',
        role_add: '${p('Rol eklendi', 'Role added')}',
        role_edit: '${p('Rol düzenlendi', 'Role edited')}',
        role_remove: '${p('Rol silindi', 'Role removed')}',
        survey_skip: '${p('Anket atlandı', 'Survey skipped')}',
        task_add: '${p('Görev eklendi', 'Task added')}',
        task_cancel: '${p('Görev iptal edildi', 'Task cancelled')}',
        task_done: '${p('Görev bitti', 'Task done')}',
        task_sent: '${p('Görev gönderildi', 'Task sent')}',
        tasks_cancelled: '${p('Görevler iptal edildi', 'Tasks cancelled')}',
        telegram_off: '${p('Telegram kapatıldı', 'Telegram turned off')}',
        telegram_setup: '${p('Telegram kuruldu', 'Telegram set up')}',
        worktree_cleanup: '${p('Kopya (worktree) temizlendi', 'Worktree copy cleaned up')}',
        worktree_setup: '${p('Kopya (worktree) hazırlandı', 'Worktree copy set up')}',
        agent_dead: '${p('Ajan koptu', 'Agent disconnected')}',
        agent_list: '${p('Ajan listesi', 'Agent list')}',
        agent_screen: '${p('Ekran okundu', 'Screen read')}',
        agent_send: '${p('Mesaj gönderildi', 'Message sent')}',
        agent_start: '${p('Ajan başlatıldı', 'Agent started')}',
        agent_stop: '${p('Ajan durdu', 'Agent stopped')}',
        agent_stop_all: '${p('Tüm ajanlar durdu', 'All agents stopped')}',
        auth_failed: '${p('Kimlik doğrulama başarısız', 'Authentication failed')}',
        auto_allow_dir: '${p('Klasör izni', 'Folder permission')}',
        inbox_ack: '${p('Mesaj okundu işareti', 'Message marked read')}',
        inbox_read: '${p('Gelen kutusu okundu', 'Inbox read')}',
        init: '${p('Kurulum', 'Setup')}',
        mcp_tool_denied: '${p('MCP aracı reddedildi', 'MCP tool denied')}',
        reconcile_wake: '${p('Uyandırma denetimi', 'Wake check')}',
        runtime_exceeded_notified: '${p('Süre aşımı bildirimi', 'Time limit notice')}',
        setup_agy: '${p('Gemini (agy) MCP kurulumu', 'Gemini (agy) MCP setup')}',
        setup_grok: '${p('Grok MCP kurulumu', 'Grok MCP setup')}',
        ui_panel_start: '${p('Panel başlatıldı', 'Panel started')}'
      };
      const AUDIT_OUTCOME_TR = { ok: '${p('başarılı', 'ok')}', denied: '${p('reddedildi', 'denied')}', error: '${p('hata', 'error')}' };

      function msgStatusLabelTr(status) {
        if (status === 'pending') return '${p('bekliyor', 'pending')}';
        if (status === 'acked') return '${p('okundu', 'read')}';
        return status;
      }

      function formatDurationSec(totalSec) {
        const s = Math.max(0, Math.round(totalSec));
        if (s < 60) return String(s) + '${p(' sn', ' s')}';
        const m = Math.floor(s / 60);
        const rem = s % 60;
        if (m < 60) return String(m) + '${p(' dk ', ' min ')}' + String(rem) + '${p(' sn', ' s')}';
        const h = Math.floor(m / 60);
        return String(h) + '${p(' sa ', ' h ')}' + String(m % 60) + '${p(' dk', ' min')}';
      }

      function computeLiveElapsedSec(run) {
        if (run.durationSec !== null && run.durationSec !== undefined) {
          return run.durationSec;
        }
        const startMs = Date.parse(run.startedAt);
        if (Number.isNaN(startMs)) return 0;
        return Math.max(0, Math.round((Date.now() - startMs) / 1000));
      }

      function runStatusLabelTr(status) {
        if (status === 'running') return '${p('ÇALIŞIYOR', 'RUNNING')}';
        if (status === 'waiting_approval') return '${p('ONAY BEKLİYOR', 'WAITING FOR APPROVAL')}';
        if (status === 'completed') return '${p('TAMAMLANDI', 'COMPLETED')}';
        if (status === 'stopped') return '${p('DURDU', 'STOPPED')}';
        if (status === 'dead') return '${p('KOPTU', 'DISCONNECTED')}';
        return status;
      }

      function runOutcomeClass(status) {
        if (status === 'completed') return 'outcome-ok';
        if (status === 'running') return 'outcome-warn';
        if (status === 'waiting_approval' || status === 'dead') return 'outcome-denied';
        return 'mini-pill';
      }

      // Open = no reply yet and not older than this; answered lines stay green briefly.
      const TASK_LINE_OPEN_MS = 15 * 60 * 1000;
      const TASK_LINE_ANSWERED_MS = 12 * 1000;

      function findAgentById(snapshot, id) {
        if (!snapshot || !id) return null;
        return snapshot.agents.find((a) => a.id === id) || null;
      }

      // One plain-Turkish state per task: what the orchestrator is waiting on right now.
      function taskState(task, snapshot) {
        if (task.cancelledAt) {
          const why = task.cancelReason || '';
          const label = /usage limit/.test(why) ? '${p('İPTAL · KOTA DOLDU', 'CANCELLED · LIMIT REACHED')}' : /agent (stopped|dead)/.test(why) ? '${p('İPTAL · AJAN KAPANDI', 'CANCELLED · AGENT CLOSED')}' : '${p('İPTAL', 'CANCELLED')}';
          return { label: label, cls: 'outcome-denied' };
        }
        if (task.reply) {
          return {
            label: '${p('CEVAPLANDI', 'ANSWERED')}' + (task.answeredInSec !== null ? ' · ' + formatDurationSec(task.answeredInSec) : '') +
              (task.replyUncertain ? '${p(' · TAHMİNİ', ' · ESTIMATED')}' : ''),
            cls: 'outcome-ok'
          };
        }
        const target = findAgentById(snapshot, task.toAgentId);
        // The agent list holds every active agent, so a missing target has been stopped.
        if (!target || task.wakeStatus === 'target_dead' || target.status === 'stopped' || target.status === 'dead') {
          return { label: '${p('AJAN KAPALI', 'AGENT CLOSED')}', cls: 'outcome-denied' };
        }
        if (target.limitNotice) {
          return { label: '${p('KOTA DOLDU', 'LIMIT REACHED')}', cls: 'outcome-denied' };
        }
        if (target.status === 'waiting_approval') {
          return { label: '${p('ONAY BEKLİYOR', 'WAITING FOR APPROVAL')}', cls: 'outcome-denied' };
        }
        if (task.status === 'acked') {
          return target.status === 'busy'
            ? { label: '${p('OKUNDU · ÇALIŞIYOR', 'READ · WORKING')}', cls: 'outcome-warn' }
            : { label: '${p('OKUNDU · CEVAP YOK', 'READ · NO REPLY')}', cls: 'outcome-warn' };
        }
        if (task.wakeStatus === 'blocked_approval') {
          return { label: '${p('SIRADA (onaydan sonra iletilecek)', 'QUEUED (will be delivered after approval)')}', cls: 'outcome-warn' };
        }
        if (task.wakeStatus === 'deferred_busy') {
          return { label: '${p('SIRADA (ajan çalışıyor)', 'QUEUED (agent is working)')}', cls: 'outcome-warn' };
        }
        if (target.status === 'busy') {
          return { label: '${p('ÜZERİNDE ÇALIŞIYOR', 'WORKING ON IT')}', cls: 'outcome-warn' };
        }
        return { label: '${p('İLETİLDİ', 'DELIVERED')}', cls: 'outcome-warn' };
      }

      // "Open" = still expected to move: not answered and the worker is still running. A note the
      // worker read and finished without answering (it is idle again) is not open work.
      function isOpenTask(task, snapshot) {
        if (task.reply || task.cancelledAt) return false;
        const label = taskState(task, snapshot).label;
        return label !== '${p('AJAN KAPALI', 'AGENT CLOSED')}' && label !== '${p('OKUNDU · CEVAP YOK', 'READ · NO REPLY')}';
      }

      function taskSteps(task) {
        const parts = ['${p('Verildi ', 'Given ')}' + formatFeedTime(task.createdAt)];
        if (task.ackedAt) parts.push('${p('Okundu ', 'Read ')}' + formatFeedTime(task.ackedAt));
        if (task.reply) parts.push('${p('Cevap ', 'Reply ')}' + formatFeedTime(task.reply.createdAt));
        return parts.join(' → ');
      }

      function assignDeskPositions(agents) {
        const map = new Map();
        orderAgents(agents).slice(0, seatCount(agents)).forEach((agent, idx) => {
          map.set(agent.id, { agent, slot: seatSlot(agents, idx), index: idx });
        });
        return map;
      }

      function rect(x, y, w, h, color) {
        ctx.fillStyle = color;
        ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
      }

      function drawStudioBackdrop() {
        ctx.imageSmoothingEnabled = false;
        rect(0, 0, LOGICAL_W, LOGICAL_H, '#12111b');
        for (let x = 8; x < LOGICAL_W; x += 16) {
          for (let y = 8; y < LOGICAL_H; y += 16) rect(x, y, 1, 1, '#393246');
        }
        // Mirrored circuit traces frame the central station. Only live links cross the stage.
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.translate(OP_SLOT.x, OP_SLOT.y);
          ctx.scale(side, 1);
          for (const edge of [-1, 1]) {
            ctx.strokeStyle = '#393046';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(8, edge * 65);
            ctx.lineTo(39, edge * 65);
            ctx.lineTo(69, edge * 35);
            ctx.lineTo(69, edge * 16);
            ctx.stroke();
            rect(7, edge * 65 - 1, 3, 3, '#ac804a');
            rect(68, edge * 16 - 1, 3, 3, '#ac804a');
            for (let i = 0; i < 4; i++) rect(155 + i * 5, edge * (99 - stageInset), 3, 2, '#594734');
          }
          ctx.restore();
        }
        ctx.fillStyle = '#f5b942';
        ctx.font = 'bold 12px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('OX', OP_SLOT.x, stageInset + 21);
        ctx.textAlign = 'left';
      }

      function drawParentCables(agents, deskMap) {
        agents.forEach((agent) => {
          if (!agent.parentId) return;
          const child = deskMap.get(agent.id);
          const parent = deskMap.get(agent.parentId);
          if (!child || !parent) return;
          ctx.strokeStyle = 'rgba(245, 185, 66, 0.35)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(parent.slot.x, parent.slot.y + 18);
          ctx.lineTo((parent.slot.x + child.slot.x) / 2, child.slot.y + 18);
          ctx.lineTo(child.slot.x, child.slot.y + 18);
          ctx.stroke();
        });
      }

      function drawTaskLines(deskMap, tick) {
        const snapshot = state.snapshot;
        if (!snapshot || !Array.isArray(snapshot.tasks)) return;
        const nowMs = Date.now();
        const drawn = new Set();
        snapshot.tasks.forEach((task) => {
          if (!task.reply && !isOpenTask(task, snapshot)) return;
          const toDesk = deskMap.get(task.toAgentId);
          if (!toDesk) return;
          const fromPos = task.fromAgentId
            ? (deskMap.get(task.fromAgentId) || {}).slot
            : DOOR_POS;
          if (!fromPos) return;
          const key = String(task.fromAgentId) + '>' + task.toAgentId;
          if (drawn.has(key)) return; // newest task per pair only
          let color = null;
          if (task.reply) {
            const age = nowMs - Date.parse(task.reply.createdAt);
            if (age >= 0 && age < TASK_LINE_ANSWERED_MS) color = 'rgba(75, 227, 159, 0.85)';
          } else {
            const age = nowMs - Date.parse(task.createdAt);
            if (age >= 0 && age < TASK_LINE_OPEN_MS) color = 'rgba(245, 185, 66, 0.9)';
          }
          if (!color) return; // an older task of the same pair may still draw the line
          drawn.add(key);
          const fx = fromPos.x;
          const fy = fromPos.y - 4;
          const tx = toDesk.slot.x;
          const ty = toDesk.slot.y - 4;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          // Not color alone: answered = solid line, open = dashed line.
          if (task.reply) {
            ctx.setLineDash([]);
          } else {
            ctx.setLineDash([4, 3]);
            ctx.lineDashOffset = state.paused ? 0 : -((tick || 0) % 14);
          }
          ctx.beginPath();
          ctx.moveTo(fx, fy);
          ctx.quadraticCurveTo((fx + tx) / 2, Math.min(fy, ty) - 22, tx, ty);
          ctx.stroke();
          ctx.restore();
        });
      }

      function drawDesk(slot, agent, selected, tick, deskNo) {
        const scale = deskScale(deskNo === 0);
        ctx.save();
        ctx.translate(slot.x, slot.y);
        ctx.scale(scale, scale);
        drawStation(agent, selected, tick);
        ctx.restore();
        drawNameplate(slot.x, slot.y + Math.round(24 * scale), agent, selected, deskNo,
          deskNo === 0 ? OP_PLATE_MAX_W : DESK_PLATE_MAX_W);
      }

      function drawStation(agent, selected, tick) {
        const x = 0;
        const y = 0;
        const glow = agent.limitNotice ? '#f5b942' : statusColor(agent.status);
        const isActive = isAlive(agent);

        if (selected) {
          rect(x - 31, y - 24, 62, 46, 'rgba(245, 185, 66, 0.14)');
          ctx.strokeStyle = '#f5b942';
          ctx.lineWidth = 1;
          ctx.strokeRect(x - 30.5, y - 23.5, 61, 45);
        }

        // Desk top & legs
        rect(x - 24, y - 4, 48, 14, '#47362e');
        rect(x - 24, y - 6, 48, 3, '#634c40');
        rect(x - 22, y + 10, 4, 8, '#2d221d');
        rect(x + 18, y + 10, 4, 8, '#2d221d');

        // Dual monitors
        rect(x - 16, y - 18, 18, 11, '#1d1b26');
        rect(x + 4, y - 16, 13, 9, '#1d1b26');
        rect(x - 14, y - 16, 14, 7, isActive ? '#0d1921' : '#131118');
        rect(x + 6, y - 14, 9, 5, isActive ? '#0d1921' : '#131118');

        if (isActive) {
          if (agent.status === 'busy') {
            const barOffset = Math.floor(tick / 8) % 3;
            rect(x - 13, y - 15 + barOffset, 8, 1, '#4cc9f0');
            rect(x - 13, y - 12, 11, 1, '#8be9fd');
            rect(x + 7, y - 13, 6, 2, '#4cc9f0');
          } else if (agent.status === 'starting') {
            // Three dots: booting. Differs from idle's steady bars and "z".
            rect(x - 13, y - 13, 2, 2, glow);
            rect(x - 9, y - 13, 2, 2, glow);
            rect(x - 5, y - 13, 2, 2, glow);
          } else {
            rect(x - 13, y - 14, 10, 2, glow);
            rect(x + 7, y - 12, 5, 1, glow);
          }
        }

        // Chair
        rect(x - 8, y + 13, 16, 8, '#2a2436');
        rect(x - 7, y + 11, 14, 3, '#383047');

        const shirt = cliMarker(agent.cli).color;
        const bob = !state.paused && agent.status === 'busy' ? (Math.floor(tick / 10) % 2) : 0;
        const cx = x;
        const cy = y + 4 - bob;

        // Character
        rect(cx - 5, cy, 10, 8, shirt);
        if (isApprovalWaiter(agent)) {
          rect(cx - 8, cy - 5, 3, 7, '#f2c9a0');
          rect(cx + 5, cy + 2, 3, 5, '#f2c9a0');
        } else if (agent.status === 'busy' && !state.paused) {
          const typing = Math.floor(tick / 6) % 2;
          rect(cx - 8, cy + (typing ? 0 : 2), 3, 4, '#f2c9a0');
          rect(cx + 5, cy + (typing ? 2 : 0), 3, 4, '#f2c9a0');
        } else {
          rect(cx - 8, cy + 2, 3, 5, '#f2c9a0');
          rect(cx + 5, cy + 2, 3, 5, '#f2c9a0');
        }

        rect(cx - 4, cy - 7, 8, 7, '#f2c9a0');
        // Distinct silhouettes keep the providers recognizable without relying on hue.
        rect(cx - 4, cy - 9, 8, 3, '#362538');
        if (agent.cli === 'claude') {
          rect(cx - 4, cy - 10, 8, 4, '#a64a29');
          rect(cx - 3, cy - 12, 3, 2, shirt);
          rect(cx + 1, cy - 11, 2, 2, shirt);
        } else if (agent.cli === 'codex') {
          rect(cx - 5, cy - 11, 10, 4, '#238868');
          rect(cx - 5, cy - 8, 12, 2, shirt);
        } else if (agent.cli === 'gemini') {
          rect(cx - 5, cy - 11, 10, 2, shirt);
          for (const side of [-1, 1]) rect(cx + side * 5 - 1, cy - 9, 2, 6, shirt);
        } else if (agent.cli === 'grok') {
          rect(cx - 4, cy - 10, 8, 3, shirt);
          rect(cx - 2, cy - 12, 5, 2, shirt);
        } else if (agent.cli === 'muse') {
          rect(cx - 6, cy - 10, 12, 3, shirt);
          rect(cx - 3, cy - 12, 7, 2, shirt);
          rect(cx - 6, cy - 7, 2, 7, '#9062ce');
        } else if (agent.cli === 'evren') {
          rect(cx - 5, cy - 8, 10, 2, shirt);
          rect(cx - 1, cy - 13, 2, 5, shirt);
          rect(cx - 2, cy - 14, 4, 2, '#ffedb4');
        }
        rect(cx - 2, cy - 4, 1, 1, '#1a1721');
        rect(cx + 2, cy - 4, 1, 1, '#1a1721');

        if (agent.limitNotice) {
          // Usage limit: amber, not the approval red (nothing for the operator to approve).
          rect(x - 20, y - 36, 40, 13, '#f5b942');
          rect(x - 19, y - 35, 38, 11, '#1a1610');
          ctx.fillStyle = '#ffd98a';
          ctx.font = 'bold 9px monospace';
          ctx.textAlign = 'center';
          ctx.fillText('${p('KOTA', 'LIMIT')}', x, y - 26);
          ctx.textAlign = 'left';
        } else if (agent.status === 'waiting_approval') {
          const floatY = !state.paused && (Math.floor(tick / 22) % 2 === 0) ? -1 : 0;
          rect(x + 23, y - 19 + floatY, 11, 13, '#ff6b57');
          ctx.fillStyle = '#1a1116';
          ctx.font = 'bold 10px monospace';
          ctx.textAlign = 'center';
          ctx.fillText('!', x + 28, y - 9 + floatY);
          ctx.textAlign = 'left';
        } else if (agent.status === 'starting') {
          rect(cx - 25, cy - 24, 50, 12, '#f5b942');
          ctx.fillStyle = '#121016';
          ctx.font = 'bold 9px monospace';
          ctx.textAlign = 'center';
          ctx.fillText('${p('AÇILIYOR', 'STARTING')}', cx, cy - 15);
          ctx.textAlign = 'left';
        } else if (agent.status === 'idle') {
          // Small "z": resting, distinct from the starting bubble and the busy typing hands.
          ctx.fillStyle = '#4be39f';
          ctx.font = 'bold 9px monospace';
          ctx.fillText('z', x + 12, y - 20);
        }

      }

      function plateX(x, pillW) {
        return Math.round(Math.min(LOGICAL_W - 2 - pillW, Math.max(2, x - pillW / 2)));
      }

      // Crisp dark nameplate pill: key number, name, optional worktree dot (text >= 9px). The CLI shows
      // on the shirt colour and the card, so the plate keeps its width for the name; the name is cut
      // with "…" only when it does not fit between the neighbouring desks.
      function drawNameplate(x, pillY, agent, selected, deskNo, maxW) {
        ctx.font = 'bold 9px monospace';
        const dotW = agent.worktreeBranch ? 6 : 0;
        const label = fitPlateLabel(agent.name, maxW - (2 + 11 + 4 + 4 + dotW), (t) => ctx.measureText(t).width);
        const labelW = ctx.measureText(label).width;
        const pillW = Math.ceil(2 + 11 + 4 + labelW + 4 + dotW);
        const pillX = plateX(x, pillW);
        rect(pillX, pillY, pillW, 13, selected ? '#2f2518' : '#120f19');
        rect(pillX + 2, pillY + 1, 11, 11, '#e8dcc8');
        ctx.fillStyle = '#120f19';
        ctx.fillText(String(deskNo), pillX + 5, pillY + 10);
        ctx.fillStyle = selected ? '#f5b942' : '#f5efe6';
        ctx.fillText(label, pillX + 17, pillY + 10);
        if (agent.worktreeBranch) {
          rect(pillX + pillW - 7, pillY + 5, 4, 4, '#4be39f');
        }
      }

      function drawPackets(now) {
        state.flyingPackets = state.flyingPackets.filter((pkt) => now - pkt.startedAt < pkt.durationMs);
        state.flyingPackets.forEach((pkt) => {
          const t = Math.min(1, (now - pkt.startedAt) / pkt.durationMs);
          const px = pkt.from.x + (pkt.to.x - pkt.from.x) * t;
          const arc = Math.sin(t * Math.PI) * 16;
          const py = pkt.from.y + (pkt.to.y - pkt.from.y) * t - arc;
          const color = pkt.wakeStatus === 'blocked_approval' ? '#ff6b57' : '#f5b942';
          rect(px - 5, py - 4, 10, 7, color);
          rect(px - 4, py - 3, 8, 5, '#fff4d4');
          rect(px - 3, py - 2, 6, 1, color);
        });
      }

      function drawScene(now) {
        if (!ctx) return;
        const tick = state.paused ? 0 : state.frame;
        ctx.setTransform(CANVAS_SCALE, 0, 0, CANVAS_SCALE, 0, -stageInset * CANVAS_SCALE);
        ctx.textAlign = 'left';
        drawStudioBackdrop();

        const agents = state.snapshot ? orderAgents(state.snapshot.agents) : [];
        const deskMap = assignDeskPositions(agents);
        drawParentCables(agents, deskMap);
        drawTaskLines(deskMap, tick);

        const hasOp = Boolean(operatorAgentOf(agents));
        deskMap.forEach(({ agent, slot, index }) => {
          drawDesk(slot, agent, agent.id === state.selectedAgentId, tick, hasOp ? index : index + 1);
        });

        if (agents.length > seatCount(agents)) {
          const extra = '+' + String(agents.length - seatCount(agents));
          rect(176, 201, 32, 14, '#120f19');
          ctx.fillStyle = '#f5b942';
          ctx.font = 'bold 9px monospace';
          ctx.fillText(extra, 181, 211);
        }

        if (!state.paused) {
          drawPackets(now);
        }
      }

      function animationLoop(now) {
        if (!state.paused && !state.stale && now - state.lastTick > 45) {
          state.frame += 1;
          state.lastTick = now;
          drawScene(now);
        }
        requestAnimationFrame(animationLoop);
      }

      canvas.addEventListener('click', (event) => {
        if (!state.snapshot || !state.snapshot.agents.length) return;
        const bounds = canvas.getBoundingClientRect();
        const cx = ((event.clientX - bounds.left) / bounds.width) * LOGICAL_W;
        const cy = stageInset + ((event.clientY - bounds.top) / bounds.height) * (LOGICAL_H - 2 * stageInset);
        const agents = orderAgents(state.snapshot.agents);
        for (let i = 0; i < Math.min(agents.length, seatCount(agents)); i += 1) {
          const slot = seatSlot(agents, i);
          const big = i === 0 && slot === OP_SLOT;
          const scale = deskScale(big);
          const halfW = (big ? OP_PLATE_MAX_W : DESK_PLATE_MAX_W) / 2;
          if (Math.abs(cx - slot.x) <= halfW && cy >= slot.y - 30 * scale && cy <= slot.y + 24 * scale + 13) {
            selectAgent(agents[i].id);
            break;
          }
        }
      });

      function selectAgent(agentId) {
        if (state.selectedAgentId === agentId) return;
        state.selectedAgentId = agentId;
        state.screenRequestedFor = agentId;
        connectEvents();
      }

      // Rebuilding a list drops keyboard focus; remember the focused agent and restore it.
      function focusedAgentIdIn(container) {
        const el = document.activeElement;
        if (el && container.contains(el)) {
          return el.getAttribute('data-agent-id');
        }
        return null;
      }

      function restoreFocus(container, agentId) {
        if (!agentId) return;
        const next = Array.from(container.querySelectorAll('[data-agent-id]')).find(
          (el) => el.getAttribute('data-agent-id') === agentId
        );
        if (next) {
          next.focus({ preventScroll: true });
        }
      }

      function limitLabel(agent) {
        return '${p('KOTA DOLDU', 'LIMIT REACHED')}';
      }

      function renderLimitStrip(agents) {
        const limited = agents.filter((a) => a.limitNotice);
        if (limited.length === 0) {
          limitStrip.hidden = true;
          return;
        }
        limitStrip.hidden = false;
        limitStripTitle.textContent = String(limited.length) + '${p(' ajanın kotası doldu — kota açılana kadar yeni görev verilmez:', ' agent(s) hit their usage limit — no new tasks are given until it clears:')}';
        limitList.replaceChildren();
        limited.forEach((agent) => {
          const li = document.createElement('li');
          li.textContent = agent.name + ' (' + agent.cli + '): ' + agent.limitNotice;
          limitList.appendChild(li);
        });
      }

      function renderApprovalStrip(waiting) {
        waiting.sort((x, y) => waitedMs(y) - waitedMs(x));
        // Both copy actions must use the same snapshot and agent as the visible question.
        const first = approvalTarget(waiting, state.selectedAgentId);
        state.approvalTarget = first;
        approvalStrip.hidden = !first;
        approvalPill.hidden = Boolean(first);
        if (!first) return;
        const focusedId = focusedAgentIdIn(approvalChips);
        approvalStripTitle.textContent = first.name + '${p(' onay bekliyor', ' needs approval')}' + ' · ' + formatWait(waitedMs(first));
        approvalChips.hidden = waiting.length === 1;
        const pending = pendingApprovalFor(first);
        const question = pending && pending.question ? pending.question : (pending && pending.prompt ? pending.prompt : '');
        approvalQuestionEl.textContent = question;
        approvalExplainEl.textContent = explanationText(pending, '\\n');
        const cmd = approveCommandFor(first);
        approvalCopyBtn.textContent = '${p('Onay komutunu kopyala', 'Copy approve command')} (' + first.name + ')';
        approvalCopyBtn.title = cmd;
        approvalAttachBtn.textContent = '${p('Bağlan komutunu kopyala', 'Copy attach command')} (' + first.name + ')';
        approvalAttachBtn.title = 'orknex attach ' + first.name;
        approvalChips.replaceChildren();

        if (waiting.length === 1) return;
        waiting.forEach((agent) => {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'approval-chip' + (agent.id === first.id ? ' selected' : '');
          chip.textContent = agent.name + ' · ' + formatWait(waitedMs(agent));
          chip.title = agent.name + ' (' + agent.cli + ') ' + formatWait(waitedMs(agent)) + '${p(' onay bekliyor', ' waiting for approval')}';
          chip.setAttribute('data-agent-id', agent.id);
          chip.addEventListener('click', () => selectAgent(agent.id));
          approvalChips.appendChild(chip);
        });
        restoreFocus(approvalChips, focusedId);
      }

      function renderAgentGrid(agents) {
        const focusedId = focusedAgentIdIn(agentGrid);
        agentGrid.replaceChildren();
        if (agents.length === 0 && state.snapshot && state.snapshot.agents.length > 0) {
          const msg = document.createElement('p');
          msg.className = 'subtitle';
          msg.style.padding = '8px 4px';
          msg.textContent = '${p('Filtreyle eşleşen ajan bulunamadı.', 'No agent matches the filter.')}';
          agentGrid.appendChild(msg);
          return;
        }

        agents.forEach((agent, cardIndex) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('data-agent-id', agent.id);
          if (agent.id === state.selectedAgentId) {
            btn.setAttribute('aria-current', 'true');
          }
          btn.className = 'agent-card'
            + (agent.id === state.selectedAgentId ? ' selected' : '')
            + (isApprovalWaiter(agent) ? ' approval' : '');
          btn.addEventListener('click', () => selectAgent(agent.id));

          const top = document.createElement('div');
          top.className = 'card-top';

          const nameSpan = document.createElement('span');
          nameSpan.className = 'agent-name';
          nameSpan.textContent = agent.name;
          nameSpan.title = agent.name;

          const badge = document.createElement('span');
          badge.className = 'status-badge status-' + (agent.limitNotice ? 'waiting_approval' : agent.status);
          badge.textContent = agent.limitNotice ? limitLabel(agent) : statusLabelTr(agent.status);
          if (agent.limitNotice) badge.title = agent.limitNotice;

          top.appendChild(nameSpan);
          top.appendChild(badge);
          btn.appendChild(top);

          const deskNo = deskNumber(agent.id);
          if (deskNo >= 0) {
            const key = document.createElement('span');
            key.className = 'key-badge';
            key.setAttribute('aria-hidden', 'true');
            key.title = '${p('Kısayol ve masa: ', 'Shortcut and desk: ')}' + String(deskNo);
            key.textContent = String(deskNo);
            btn.appendChild(key);
          } else {
            const offDesk = document.createElement('span');
            offDesk.className = 'mini-pill';
            offDesk.textContent = '${p('listede', 'in list')}';
            btn.appendChild(offDesk);
          }

          const tags = document.createElement('div');
          tags.className = 'card-tags';

          const cliPill = document.createElement('span');
          cliPill.className = 'mini-pill ' + cliMarker(agent.cli).className;
          cliPill.textContent = agent.cli;
          tags.appendChild(cliPill);

          if (agent.unreadCount > 0) {
            const un = document.createElement('span');
            un.className = 'mini-pill unread-hot';
            un.textContent = String(agent.unreadCount) + (agent.unreadCount === 1 ? '${p(' mesaj', ' message')}' : '${p(' mesaj', ' messages')}');
            tags.appendChild(un);
          }
          if (agent.runtimeExceeded) {
            const rt = document.createElement('span');
            rt.className = 'mini-pill runtime-warn';
            rt.textContent = '${p('Oturum beklenenden uzun sürüyor', 'Session running longer than expected')}';
            rt.title = '${p('Bu, son işin süresi değil: ajan açıldığından beri geçen süre ayarlı sınırı geçti. Ajan çalışmaya devam ediyor.', 'This is not the length of the last job: the time since the agent started has passed the configured limit. The agent keeps working.')}';
            tags.appendChild(rt);
          }
          btn.appendChild(tags);

          agentGrid.appendChild(btn);
        });
        restoreFocus(agentGrid, focusedId);
      }

      // One plain sentence: what the agent is doing, or what it needs from the user.
      function agentNowSentence(agent) {
        if (!isAlive(agent)) {
          return agent.status === 'stopped'
            ? '${p('Durdu. Senden bir şey beklenmiyor.', 'Stopped. Nothing is expected from you.')}'
            : '${p('Oturumu kapandı, artık çalışmıyor.', 'Its session closed; it is no longer running.')}';
        }
        if (agent.limitNotice || isApprovalWaiter(agent) || agent.status === 'busy') return '';
        if (agent.status === 'starting') {
          return '${p('Başlatılıyor, birazdan hazır olacak.', 'Starting, it will be ready shortly.')}';
        }
        return '${p('Boşta, yeni iş bekliyor.', 'Idle, waiting for new work.')}';
      }

      function renderAgentNow(agent) {
        const text = agent ? agentNowSentence(agent) : '';
        agentNow.hidden = !text;
        if (agentNowText.textContent !== text) agentNowText.textContent = text;
      }

      function renderInspector(snapshot) {
        const agents = snapshot.agents;
        const selected = resolveSelected(agents);
        renderAgentNow(selected);
        const usageDetails = document.getElementById('agent-usage');
        usageDetails.replaceChildren();
        const usage = selected && snapshot.usage ? snapshot.usage.agents[selected.id] : null;
        if (usage) {
          const usageBox = document.createElement('span');
          usageBox.className = 'usage-line';
          usageBox.textContent = usage.line;
          if (typeof usage.share === 'number') {
            const track = document.createElement('span');
            track.className = 'usage-bar';
            track.setAttribute('aria-hidden', 'true');
            const fill = document.createElement('span');
            fill.style.width = String(Math.round(usage.share * 100)) + '%';
            track.appendChild(fill);
            usageBox.appendChild(track);
          }
          usageDetails.appendChild(usageBox);
        }


        for (const b of [copySendBtn, copyStopBtn, copyWatchBtn, copyCwdBtn]) b.disabled = !selected;
        if (!selected) {
          inspectorTitle.textContent = '${p('Ajan detayı', 'Agent details')}';
          inspectorBadge.className = 'status-badge status-stopped';
          inspectorBadge.textContent = '${p('Aktif yok', 'None active')}';
          attachBox.classList.remove('visible');
          attachBox.classList.remove('urgent');
          document.getElementById('meta-project').textContent = '—';
          document.getElementById('meta-project').title = '';
          document.getElementById('meta-role').textContent = '—';
          metaId.textContent = '—';
          metaDepth.textContent = '—';
          metaBranch.textContent = '—';
          metaUnread.textContent = '—';
          metaUpdated.textContent = '—';
          metaCwd.textContent = '—';
          screenMeta.textContent = '—';
          screenOutput.textContent = '${p('Aktif ajan bulunamadı.', 'No active agent found.')}';
          state.screenSig = '';
          return;
        }

        const allRuns = (state.snapshot && Array.isArray(state.snapshot.runs)) ? state.snapshot.runs : [];
        const latestRun = allRuns.find((r) => r.agentId === selected.id) || null;
        if (latestRun) {
          const elapsed = formatDurationSec(computeLiveElapsedSec(latestRun));
          const runPill = document.createElement('span');
          if (latestRun.status === 'running') {
            runPill.className = 'mini-pill run-live';
            runPill.textContent = '⏱ ' + elapsed;
          } else if (latestRun.status === 'waiting_approval') {
            runPill.className = 'mini-pill run-wait';
            runPill.textContent = '⏱ ' + elapsed + (selected.limitNotice ? '${p(' · kota', ' · limit')}' : '${p(' · onay', ' · approval')}');
          } else {
            runPill.className = 'mini-pill';
            runPill.textContent = '${p('son çalışma: ', 'last run: ')}' + elapsed + ' · ' + formatClock(latestRun.endedAt || latestRun.startedAt).slice(0, 5);
          }
          usageDetails.appendChild(runPill);
        }
        document.getElementById('meta-project').textContent = selected.project || '—';
        document.getElementById('meta-project').title = selected.projectRoot || '';
        document.getElementById('meta-role').textContent = selected.role || '—';
        const switchedAgent = state.prevRenderedAgentId !== selected.id;
        state.selectedAgentId = selected.id;
        state.prevRenderedAgentId = selected.id;

        inspectorTitle.textContent = selected.name;
        inspectorBadge.className = 'status-badge status-' + (selected.limitNotice ? 'waiting_approval' : selected.status);
        inspectorBadge.textContent = selected.limitNotice ? limitLabel(selected) : statusLabelTr(selected.status);
        metaId.textContent = selected.id;
        metaDepth.textContent = selected.cli;
        metaBranch.textContent = selected.worktreeBranch || '${p('ana klasör', 'main folder')}';
        metaBranch.title = selected.worktreePath || selected.cwd;
        metaUnread.textContent = String(selected.unreadCount);
        metaUpdated.textContent = formatRelative(selected.lastStateAt);
        metaCwd.textContent = selected.cwd;
        metaCwd.title = selected.cwd;

        if (selected.status !== 'stopped' && selected.status !== 'dead') {
          attachCmdEl.textContent = 'orknex attach ' + selected.name;
          attachBox.classList.add('visible');
          attachBox.classList.toggle('urgent', isApprovalWaiter(selected));
        } else {
          attachBox.classList.remove('visible');
          attachBox.classList.remove('urgent');
        }

        const prevScreenSig = state.screenSig;
        const wasNearBottom =
          screenOutput.scrollHeight - screenOutput.scrollTop - screenOutput.clientHeight < 48;

        let metaText;
        let outText;
        if (snapshot.selectedScreen && snapshot.selectedScreen.agentId !== selected.id) {
          // Another agent's screen (the server's default): never show it under this name.
          metaText = '${p('yükleniyor', 'loading')}';
          outText = '${p('Ekran yükleniyor…', 'Loading screen…')}';
        } else if (snapshot.selectedScreen) {
          const sc = snapshot.selectedScreen;
          metaText =
            String(sc.lines) + ' / ' + String(state.screenLines) + '${p(' satır', ' lines')}';
          outText = sc.text || '${p('(ekran boş)', '(screen is empty)')}';
        } else if (snapshot.selectedScreenError) {
          metaText = '${p('okunamadı', 'unreadable')}';
          outText = '${p('Ekran okunamadı. orknex attach ', 'Could not read the screen. orknex attach ')}' + selected.name;
        } else {
          metaText = '${p('oturum kapalı', 'session closed')}';
          outText = '${p('Bu ajan şu an canlı terminal oturumuna sahip değil.', 'This agent has no live terminal session right now.')}';
        }
        // Skip DOM writes when unchanged so text selection and scroll position survive polling.
        const screenSig = selected.id + '|' + metaText + '|' + outText;
        if (screenSig !== state.screenSig) {
          state.screenSig = screenSig;
          screenMeta.textContent = metaText;
          screenOutput.textContent = outText;
        }

        if (switchedAgent || (wasNearBottom && screenSig !== prevScreenSig)) {
          screenOutput.scrollTop = screenOutput.scrollHeight;
        }

        // The server sent the screen of another agent than the one chosen by default: ask once for the right one.
        if (
          snapshot.selectedScreen &&
          snapshot.selectedScreen.agentId !== selected.id &&
          state.screenRequestedFor !== selected.id
        ) {
          state.screenRequestedFor = selected.id;
          connectEvents();
        }
      }

      function summarizeAuditMeta(metaJson) {
        if (!metaJson) return '';
        try {
          const obj = JSON.parse(metaJson);
          if (!obj || typeof obj !== 'object') return String(metaJson);
          const pairs = Object.entries(obj).slice(0, 6).map(([k, v]) => {
            const valStr = typeof v === 'string' ? v : JSON.stringify(v);
            return k + ': ' + valStr;
          });
          return pairs.join(' · ');
        } catch {
          return String(metaJson);
        }
      }

      function taskRow(t, snapshot, index) {
        const li = document.createElement('li');
        li.className = 'feed-item task-item';
        const st = taskState(t, snapshot);
        const expanded = state.expandedTasks.has(t.id);

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'task-toggle';
        toggle.setAttribute('data-task-id', t.id);
        toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        toggle.setAttribute('aria-controls', 'task-detail-' + String(index));

        const line = document.createElement('span');
        line.className = 'task-line';
        const route = document.createElement('strong');
        route.textContent = t.from + ' → ' + t.toName;
        const pill = document.createElement('span');
        pill.className = 'outcome-pill ' + st.cls;
        // The duration has its own column, so an answered task needs only the word.
        pill.textContent = t.reply ? '${p('CEVAPLANDI', 'ANSWERED')}' + (t.replyUncertain ? '${p(' · TAHMİNİ', ' · ESTIMATED')}' : '') : st.label;
        const duration = document.createElement('span');
        duration.className = 'task-duration';
        const closed = st.label === '${p('AJAN KAPALI', 'AGENT CLOSED')}' || st.label === '${p('OKUNDU · CEVAP YOK', 'READ · NO REPLY')}';
        if (t.reply) {
          if (t.answeredInSec !== null) duration.textContent = formatDurationSec(t.answeredInSec);
        } else if (t.cancelledAt) {
          duration.textContent = formatDurationSec((Date.parse(t.cancelledAt) - Date.parse(t.createdAt)) / 1000);
        } else if (!closed) {
          duration.setAttribute('data-since', t.createdAt);
        }
        line.appendChild(route);
        line.appendChild(pill);
        if (t.redacted || (t.reply && t.reply.redacted)) {
          const red = document.createElement('span');
          red.className = 'mini-pill runtime-warn';
          red.textContent = '${p('maskelendi', 'masked')}';
          line.appendChild(red);
        }
        line.appendChild(duration);
        if (!expanded && !t.redacted) {
          const preview = document.createElement('strong');
          preview.className = 'task-preview';
          preview.textContent = taskHeading(t.body);
          toggle.appendChild(preview);
        }
        toggle.appendChild(line);

        const detail = document.createElement('div');
        detail.className = 'task-detail';
        detail.id = 'task-detail-' + String(index);
        detail.hidden = !expanded;
        const steps = document.createElement('p');
        steps.className = 'task-steps';
        steps.textContent = taskSteps(t);
        const body = document.createElement('p');
        body.className = 'feed-body';
        body.textContent = '${p('Görev: ', 'Task: ')}' + t.body;
        const reply = document.createElement('p');
        if (t.reply) {
          reply.className = 'feed-body task-reply';
          reply.textContent = (t.replyUncertain ? '${p('Cevap (hangi göreve olduğu kesin değil): ', 'Reply (not certain which task it answers): ')}' : '${p('Cevap: ', 'Reply: ')}') + t.reply.body;
        } else if (t.cancelledAt) {
          reply.className = 'feed-body task-reply-wait';
          reply.textContent = '${p('İptal edildi: ', 'Cancelled: ')}' + (t.cancelReason || '');
        } else {
          reply.className = 'feed-body task-reply-wait';
          reply.textContent = '${p('Cevap bekleniyor…', 'Waiting for a reply…')}';
        }
        detail.appendChild(steps);
        detail.appendChild(body);
        detail.appendChild(reply);

        toggle.addEventListener('click', () => {
          const open = !state.expandedTasks.has(t.id);
          if (open) {
            state.expandedTasks.add(t.id);
          } else {
            state.expandedTasks.delete(t.id);
          }
          toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
          detail.hidden = !open;
        });

        li.appendChild(toggle);
        li.appendChild(detail);
        return li;
      }

      function restoreTaskFocus(taskId) {
        if (!taskId) return;
        const next = Array.from(panelTasks.querySelectorAll('[data-task-id]')).find(
          (el) => el.getAttribute('data-task-id') === taskId
        );
        if (next) next.focus({ preventScroll: true });
      }

      // Updated in place so a running clock never rebuilds the list under the reader.
      function updateTaskDurations() {
        panelTasks.querySelectorAll('[data-since]').forEach((el) => {
          const since = Date.parse(el.getAttribute('data-since'));
          if (!Number.isNaN(since)) el.textContent = formatDurationSec((Date.now() - since) / 1000);
        });
      }

      function renderFeeds(snapshot) {
        const selected = getSelectedAgent();
        const allTasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
        const tasks = state.onlySelectedFeed && selected
          ? allTasks.filter((t) => t.toAgentId === selected.id || t.fromAgentId === selected.id)
          : allTasks;
        const allRuns = Array.isArray(snapshot.runs) ? snapshot.runs : [];
        const runs = state.onlySelectedFeed && selected
          ? allRuns.filter((r) => r.agentId === selected.id)
          : allRuns;
        const messages = state.onlySelectedFeed && selected
          ? snapshot.messages.filter(
              (m) => m.toAgentId === selected.id || m.fromAgentId === selected.id
            )
          : snapshot.messages;
        const audits = state.onlySelectedFeed && selected
          ? snapshot.auditEntries.filter(
              (a) => a.caller_id === selected.id || a.target_id === selected.id
            )
          : snapshot.auditEntries;

        const taskGroups = groupPanelTasks(tasks, (t) => isOpenTask(t, snapshot), ANSWERED_TASKS_SHOWN, state.showOlderTasks);
        const openTaskCount = taskGroups.open.length;
        tabTasks.textContent = openTaskCount
          ? '${p('Görevler (', 'Tasks (')}' + String(openTaskCount) + '${p(' açık)', ' open)')}'
          : '${p('Görevler', 'Tasks')}';
        const scopedAgents = state.onlySelectedFeed && selected ? [selected] : snapshot.agents;
        const working = scopedAgents.filter((a) => a.status === 'busy').length;
        const activity = working === 1
          ? '${p('1 ajan çalışıyor.', '1 agent is working.')}'
          : String(working) + '${p(' ajan çalışıyor.', ' agents are working.')}';
        const noOpenTasks = (working ? activity + ' ' : '') +
          '${p('Dağıtılan görevler arasında açık iş yok.', 'No delegated tasks are open.')}';
        tabTasks.title = '${p('Kim kime hangi görevi verdi, cevap geldi mi · toplam ', 'Who gave which task to whom, and whether a reply came · total ')}' + String(tasks.length);
        tabRuns.textContent = '${p('Çalışmalar', 'Runs')} (' + String(runs.length) + ')';
        tabMessages.textContent = '${p('Mesajlar', 'Messages')} (' + String(messages.length) + ')';
        tabAudit.textContent = '${p('Denetim kaydı', 'Audit log')} (' + String(audits.length) + ')';

        const scopeKey = (state.onlySelectedFeed && selected ? selected.id : '*') + '|' + new Date().toDateString();
        const runsSig = scopeKey + '|' + runs
          .map((r) => r.id + r.status + (r.endedAt || '') + (r.endedAt ? '' : String(computeLiveElapsedSec(r))))
          .join(',');
        const messagesSig = scopeKey + '|' + messages
          .map((m) => m.id + m.status + m.wakeStatus + (m.delivery || ''))
          .join(',');
        const auditSig = scopeKey + '|' + audits.map((a) => String(a.id) + a.outcome).join(',');
        const tasksSig = scopeKey + '|' + (openTaskCount ? '' : working) + '|' + (state.showOlderTasks ? 'all' : 'recent') + '|' + tasks
          .map((t) => t.id + t.status + t.wakeStatus + (t.reply ? t.reply.id : '') + taskState(t, snapshot).label)
          .join(',');

        if (tasksSig !== state.feedSig.tasks) {
        state.feedSig.tasks = tasksSig;
        const tasksScroll = panelTasks.scrollTop;
        const focused = document.activeElement;
        const focusedTaskId = focused && panelTasks.contains(focused) ? focused.getAttribute('data-task-id') : null;
        panelTasks.replaceChildren();
        if (tasks.length === 0) {
          const li = document.createElement('li');
          li.className = 'feed-item';
          li.textContent = working ? noOpenTasks : state.onlySelectedFeed
            ? '${p('Bu ajanın verdiği ya da aldığı görev yok.', 'This agent has given or received no tasks.')}'
            : '${p('Henüz görev yok — orkestratör bir ajana iş verdiğinde görev, durumu ve cevabı burada görünür.', 'No tasks yet — when the orchestrator gives an agent work, the task, its state and the reply appear here.')}';
          panelTasks.appendChild(li);
        } else {
          let index = 0;
          if (taskGroups.open.length === 0) {
            const none = document.createElement('li');
            none.className = 'feed-item';
            none.textContent = noOpenTasks;
            panelTasks.appendChild(none);
          }
          taskGroups.open.forEach((t) => {
            panelTasks.appendChild(taskRow(t, snapshot, index));
            index += 1;
          });
          if (taskGroups.done.length > 0 || taskGroups.hiddenCount > 0) {
            const divider = document.createElement('li');
            divider.className = 'task-divider';
            const allAnswered = taskGroups.done.every((t) => Boolean(t.reply));
            divider.textContent = allAnswered ? '${p('Cevaplananlar', 'Answered')}' : '${p('Cevaplanan ve kapananlar', 'Answered and closed')}';
            panelTasks.appendChild(divider);
          }
          taskGroups.done.forEach((t) => {
            panelTasks.appendChild(taskRow(t, snapshot, index));
            index += 1;
          });
          if (taskGroups.hiddenCount > 0 || state.showOlderTasks) {
            const more = document.createElement('li');
            more.className = 'task-more';
            const moreBtn = document.createElement('button');
            moreBtn.type = 'button';
            moreBtn.className = 'btn btn-small';
            moreBtn.id = 'tasks-older-btn';
            moreBtn.setAttribute('aria-expanded', state.showOlderTasks ? 'true' : 'false');
            moreBtn.textContent = state.showOlderTasks
              ? '${p('eskileri gizle', 'hide older')}'
              : '${p('eskileri göster (', 'show older (')}' + String(taskGroups.hiddenCount) + ')';
            moreBtn.addEventListener('click', () => {
              // A view toggle only: no request, nothing written.
              state.showOlderTasks = !state.showOlderTasks;
              state.feedSig.tasks = '';
              renderFeeds(state.snapshot);
              const again = document.getElementById('tasks-older-btn');
              if (again) again.focus({ preventScroll: true });
            });
            more.appendChild(moreBtn);
            panelTasks.appendChild(more);
          }
        }
        restoreTaskFocus(focusedTaskId);
        panelTasks.scrollTop = tasksScroll;
        }
        updateTaskDurations();

        if (runsSig !== state.feedSig.runs) {
        state.feedSig.runs = runsSig;
        const runsScroll = panelRuns.scrollTop;
        panelRuns.replaceChildren();
        if (runs.length === 0) {
          const li = document.createElement('li');
          li.className = 'feed-item';
          li.textContent = state.onlySelectedFeed
            ? '${p('Bu ajan için henüz çalışma kaydı yok.', 'No run records for this agent yet.')}'
            : '${p('Henüz çalışma kaydı yok — ajanlar bir işe başladığında başlangıç, bitiş ve süre burada görünür.', 'No run records yet — when agents start a job, the start, end and duration appear here.')}';
          panelRuns.appendChild(li);
        } else {
          runs.forEach((r) => {
            const li = document.createElement('li');
            li.className = 'feed-item';

            const head = document.createElement('div');
            head.className = 'feed-head';

            const left = document.createElement('span');
            left.className = 'feed-head-left';
            const who = document.createElement('strong');
            who.style.color = 'var(--text-primary)';
            who.textContent = r.agentName;
            const cliBadge = document.createElement('span');
            cliBadge.className = 'mini-pill ' + cliMarker(r.cli).className;
            cliBadge.textContent = r.cli;
            const statusPill = document.createElement('span');
            statusPill.className = r.status === 'running' || r.status === 'waiting_approval' || r.status === 'completed' || r.status === 'dead'
              ? 'outcome-pill ' + runOutcomeClass(r.status)
              : 'mini-pill';
            statusPill.textContent = runStatusLabelTr(r.status);
            left.appendChild(who);
            left.appendChild(cliBadge);
            left.appendChild(statusPill);

            const right = document.createElement('span');
            right.className = 'feed-head-right';
            const timing = document.createElement('span');
            const endStr = r.endedAt ? formatFeedTime(r.endedAt) : '${p('devam ediyor...', 'in progress...')}';
            timing.textContent =
              '${p('Başlangıç: ', 'Start: ')}' + formatFeedTime(r.startedAt) +
              '${p(' · Bitiş: ', ' · End: ')}' + endStr +
              '${p(' · Süre: ', ' · Duration: ')}' + formatDurationSec(computeLiveElapsedSec(r));
            right.appendChild(timing);

            head.appendChild(left);
            head.appendChild(right);
            li.appendChild(head);

            if (r.promptPreview) {
              const promptEl = document.createElement('p');
              promptEl.className = 'feed-body';
              promptEl.textContent = '${p('İstek: ', 'Prompt: ')}' + r.promptPreview;
              li.appendChild(promptEl);
            }

            panelRuns.appendChild(li);
          });
        }
        panelRuns.scrollTop = runsScroll;
        }

        if (messagesSig !== state.feedSig.messages) {
        state.feedSig.messages = messagesSig;
        const messagesScroll = panelMessages.scrollTop;
        panelMessages.replaceChildren();
        if (messages.length === 0) {
          const li = document.createElement('li');
          li.className = 'feed-item';
          li.textContent = state.onlySelectedFeed
            ? '${p('Bu ajan için mesaj kaydı yok.', 'No messages for this agent.')}'
            : '${p('Henüz mesaj yok.', 'No messages yet.')}';
          panelMessages.appendChild(li);
        } else {
          messages.forEach((m) => {
            const li = document.createElement('li');
            li.className = 'feed-item';

            const head = document.createElement('div');
            head.className = 'feed-head';

            const left = document.createElement('span');
            left.className = 'feed-head-left';
            const route = document.createElement('strong');
            route.style.color = 'var(--text-primary)';
            route.textContent = m.from + ' → ' + m.toName;
            const timeSpan = document.createElement('span');
            timeSpan.textContent = formatFeedTime(m.createdAt);
            left.appendChild(route);
            left.appendChild(timeSpan);

            const right = document.createElement('span');
            right.className = 'feed-head-right';
            const statusPill = document.createElement('span');
            // A withdrawn message is stored as acked but was never read: say so in the main badge.
            const cancelled = m.delivery === 'cancelled';
            statusPill.className = 'outcome-pill ' + (m.status === 'acked' && !cancelled ? 'outcome-ok' : 'outcome-warn');
            statusPill.textContent = cancelled ? deliveryLabelTr('cancelled') : msgStatusLabelTr(m.status);
            const wakePill = document.createElement('span');
            wakePill.className = 'mini-pill';
            wakePill.textContent = wakeLabelTr(m, snapshot);
            right.appendChild(statusPill);
            right.appendChild(wakePill);
            if (m.delivery && m.delivery !== 'read' && m.delivery !== 'cancelled') {
              const deliveryPill = document.createElement('span');
              deliveryPill.className = 'mini-pill' + (m.delivery === 'stuck' || m.delivery === 'target_gone' ? ' runtime-warn' : '');
              deliveryPill.textContent = deliveryLabelTr(m.delivery);
              right.appendChild(deliveryPill);
            }
            if (m.redacted) {
              const redPill = document.createElement('span');
              redPill.className = 'mini-pill runtime-warn';
              redPill.textContent = '${p('maskelendi', 'masked')}';
              right.appendChild(redPill);
            }

            head.appendChild(left);
            head.appendChild(right);

            const body = document.createElement('p');
            body.className = 'feed-body';
            body.textContent = m.body;

            li.appendChild(head);
            li.appendChild(body);
            panelMessages.appendChild(li);
          });
        }
        panelMessages.scrollTop = messagesScroll;
        }

        if (auditSig !== state.feedSig.audit) {
        state.feedSig.audit = auditSig;
        const auditScroll = panelAudit.scrollTop;
        panelAudit.replaceChildren();
        if (audits.length === 0) {
          const li = document.createElement('li');
          li.className = 'feed-item';
          li.textContent = state.onlySelectedFeed
            ? '${p('Bu ajan için denetim kaydı yok.', 'No audit records for this agent.')}'
            : '${p('Denetim kaydı yok.', 'No audit records.')}';
          panelAudit.appendChild(li);
        } else {
          audits.forEach((a) => {
            const li = document.createElement('li');
            li.className = 'feed-item';

            const head = document.createElement('div');
            head.className = 'feed-head';

            const left = document.createElement('span');
            left.className = 'feed-head-left';
            const idAct = document.createElement('strong');
            idAct.style.color = 'var(--text-primary)';
            idAct.textContent = '#' + String(a.id) + ' ' + (AUDIT_ACTION_TR[a.action] || a.action);
            idAct.title = a.action;
            const outPill = document.createElement('span');
            outPill.className =
              'outcome-pill ' + (a.outcome === 'ok' ? 'outcome-ok' : 'outcome-denied');
            outPill.textContent = AUDIT_OUTCOME_TR[a.outcome] || a.outcome;
            outPill.title = a.outcome;
            left.appendChild(idAct);
            left.appendChild(outPill);

            const right = document.createElement('span');
            right.className = 'feed-head-right';
            const who = document.createElement('span');
            who.textContent = a.caller_id + (a.target_id ? ' → ' + a.target_id : '');
            const ts = document.createElement('span');
            ts.textContent = formatFeedTime(a.timestamp);
            right.appendChild(who);
            right.appendChild(ts);

            head.appendChild(left);
            head.appendChild(right);

            const meta = document.createElement('p');
            meta.className = 'feed-body';
            meta.textContent = summarizeAuditMeta(a.meta_json);

            li.appendChild(head);
            li.appendChild(meta);
            panelAudit.appendChild(li);
          });
        }
        panelAudit.scrollTop = auditScroll;
        }
      }

      function diffNote(text) {
        const p = document.createElement('p');
        p.className = 'diff-note';
        p.textContent = text;
        return p;
      }

      function diffLineClass(line, inHeader) {
        if (line.startsWith('diff --git')) return 'diff-file';
        if (line.startsWith('@@')) return 'diff-hunk';
        if (inHeader) return 'diff-note';
        if (line.startsWith('+')) return 'diff-add';
        if (line.startsWith('-')) return 'diff-del';
        return '';
      }

      const DIFF_SCOPE_TR = {
        since_start: '${p('Bu ajanın başladığından beri yaptığı tüm değişiklikler.', 'All changes this agent has made since it started.')}',
        own_uncommitted: '${p('Bu ajanın klasöründeki henüz kaydedilmemiş değişiklikler.', 'Uncommitted changes in this agent folder.')}',
        shared_uncommitted: '${p('Bu klasördeki kaydedilmemiş değişiklikler; ajanlar ortak kullanıyor olabilir.', 'Uncommitted changes in this folder; agents may share it.')}'
      };

      function renderDiff(diff) {
        const nodes = [];
        if (!diff.available) {
          nodes.push(diffNote(diff.reason || '${p('Değişiklikler gösterilemiyor.', 'Changes cannot be shown.')}'));
          panelChanges.replaceChildren(...nodes);
          return;
        }
        nodes.push(diffNote(DIFF_SCOPE_TR[diff.scope] || ''));
        const total = diff.files.length + diff.untracked.length;
        if (total === 0) {
          nodes.push(diffNote('${p('Henüz değişen dosya yok.', 'No changed files yet.')}'));
          panelChanges.replaceChildren(...nodes);
          return;
        }
        const list = document.createElement('ul');
        list.className = 'diff-files scroller';
        list.setAttribute('aria-label', '${p('Değişen dosyalar', 'Changed files')}');
        const addRow = (filePath, detail) => {
          const li = document.createElement('li');
          const name = document.createElement('span');
          name.className = 'diff-path';
          name.textContent = filePath;
          const count = document.createElement('span');
          count.className = 'diff-count';
          count.textContent = detail;
          li.appendChild(name);
          li.appendChild(count);
          list.appendChild(li);
        };
        diff.files.forEach((f) => {
          addRow(f.path, f.hidden
            ? '${p('gizli dosya, içeriği gizlendi', 'secret file, content hidden')}'
            : (f.binary ? '${p('ikili dosya', 'binary file')}' : '+' + String(f.additions) + ' −' + String(f.deletions)));
        });
        diff.untracked.forEach((filePath) => addRow(filePath, '${p('yeni dosya (içeriği gösterilmez)', 'new file (content not shown)')}'));
        nodes.push(diffNote(String(total) + '${p(' dosya değişti', ' file(s) changed')}'));
        nodes.push(list);
        if (diff.patch) {
          const pre = document.createElement('pre');
          pre.className = 'diff-patch scroller';
          pre.tabIndex = 0;
          pre.setAttribute('aria-label', '${p('Satır satır değişiklikler', 'Line-by-line changes')}');
          let inHeader = false;
          diff.patch.split('\\n').forEach((line) => {
            if (line.startsWith('diff --git')) inHeader = true;
            if (line.startsWith('@@')) inHeader = false;
            const span = document.createElement('span');
            span.className = diffLineClass(line, inHeader);
            span.textContent = line || ' ';
            pre.appendChild(span);
          });
          nodes.push(pre);
        }
        if (diff.truncated) {
          nodes.push(diffNote('${p('Liste çok uzun olduğu için yalnızca bir kısmı gösteriliyor.', 'The list is long, so only part of it is shown.')}'));
        }
        panelChanges.replaceChildren(...nodes);
      }

      // Fetched only while the tab is open, for the selected agent; never part of the live stream.
      function loadDiff() {
        if (wrapChanges.hidden) return;
        const selected = getSelectedAgent();
        if (!selected) {
          state.diffAgentId = null;
          state.diffSig = '';
          panelChanges.replaceChildren(diffNote('${p('Değişiklikleri görmek için bir ajan seç.', 'Select an agent to see its changes.')}'));
          return;
        }
        const agentId = selected.id;
        if (state.diffAgentId !== agentId) {
          state.diffAgentId = agentId;
          state.diffSig = '';
          panelChanges.replaceChildren(diffNote('${p('Yükleniyor…', 'Loading…')}'));
        }
        if (state.diffLoading === agentId) return;
        state.diffLoading = agentId;
        fetch('/api/diff?agent=' + encodeURIComponent(agentId))
          .then((res) => {
            if (!res.ok) throw new Error('diff');
            return res.text();
          })
          .then((body) => {
            // A late answer for an agent no longer selected is dropped; unchanged data keeps the scroll.
            if (state.diffAgentId !== agentId || body === state.diffSig) return;
            renderDiff(JSON.parse(body));
            state.diffSig = body;
          })
          .catch(() => {
            if (state.diffAgentId !== agentId) return;
            state.diffSig = '';
            panelChanges.replaceChildren(diffNote('${p('Değişiklikler alınamadı. Birazdan yeniden denenecek.', 'Could not load the changes. Will retry shortly.')}'));
          })
          .finally(() => {
            if (state.diffLoading === agentId) state.diffLoading = null;
          });
      }

      function enqueuePacketAnimations(snapshot) {
        const deskMap = assignDeskPositions(snapshot.agents);
        if (state.firstLoad) {
          snapshot.messages.forEach((m) => state.seenMessageIds.add(m.id));
          state.firstLoad = false;
          return;
        }
        if (state.seenMessageIds.size > 500) {
          // Snapshots only carry the latest messages; older ids can never reappear.
          state.seenMessageIds = new Set(snapshot.messages.map((m) => m.id));
        }
        const now = performance.now();
        snapshot.messages.forEach((m) => {
          if (state.seenMessageIds.has(m.id)) return;
          state.seenMessageIds.add(m.id);
          const fromDesk = m.fromAgentId ? deskMap.get(m.fromAgentId) : null;
          if (m.toAgentId === 'operator') {
            if (!fromDesk) return;
            state.flyingPackets.push({
              from: fromDesk.slot,
              to: DOOR_POS,
              wakeStatus: m.wakeStatus,
              startedAt: now,
              durationMs: 1100
            });
            return;
          }
          const toDesk = deskMap.get(m.toAgentId);
          if (!toDesk) return;
          state.flyingPackets.push({
            from: fromDesk ? fromDesk.slot : DOOR_POS,
            to: toDesk.slot,
            wakeStatus: m.wakeStatus,
            startedAt: now,
            durationMs: 1100
          });
        });
      }

      function applySnapshot(snapshot) {
        state.snapshot = snapshot;
        state.lastSnapshotAt = Date.now();
        state.stale = false;
        state.sse503Streak = 0;
        if (typeof snapshot.pollMs === 'number' && snapshot.pollMs > 0) {
          state.pollMs = snapshot.pollMs;
        }
        errorBanner.classList.remove('visible');
        errorText.textContent = '';
        connDot.classList.remove('error');
        connText.textContent = '${p('Canlı', 'Live')}';
        syncStale();
        clockPill.textContent = formatClock(snapshot.generatedAt);
        if (snapshot.trackerStalledSince) {
          // Snapshots still arrive, but wakes, limits and dead-agent checks are not running.
          setStale('${p('Arka plan takibi durdu (', 'Background tracking stopped (')}' + formatClock(snapshot.trackerStalledSince) +
            '${p(' itibarıyla): uyandırma ve kota takibi çalışmıyor. Paneli (ork ui) yeniden başlat.', '): wake-ups and limit tracking are not running. Restart the panel (ork ui).')}');
        }

        const activeAgents = snapshot.agents.filter(
          (a) => a.status !== 'stopped' && a.status !== 'dead'
        );
        const approvalAgents = activeAgents.filter(isApprovalWaiter);
        countPill.textContent = String(activeAgents.length) + '${p(' aktif', ' active')}';
        updateTitle(approvalAgents.length);
        const seated = orderAgents(snapshot.agents);
        const seatTotal = seatCount(snapshot.agents);
        const workers = seated.length - (operatorAgentOf(seated) ? 1 : 0);
        stageInset = workers <= 2 ? 20 : 0;
        const height = (LOGICAL_H - 2 * stageInset) * CANVAS_SCALE;
        if (canvas.height !== height) canvas.height = height;
        const firstDeskNo = operatorAgentOf(snapshot.agents) ? 0 : 1;
        canvas.setAttribute(
          'aria-label',
          officeAriaLabel(
            seated.slice(0, seatTotal).map((a, i) => ({
              deskNo: i + firstDeskNo,
              name: a.name,
              status: a.status,
              limited: Boolean(a.limitNotice)
            })),
            approvalAgents.map((a) => a.name),
            Math.max(0, seated.length - seatTotal),
            ${JSON.stringify(OFFICE_LABELS[language])}
          )
        );

        renderApprovalStrip(approvalAgents);
        const alertKey = approvalAgents.map((a) => a.id).sort().join(',');
        if (alertKey && alertKey !== state.lastAlertKey) {
          const firstWaiter = state.approvalTarget;
          const pending = pendingApprovalFor(firstWaiter);
          const question = pending && pending.question ? '${p(' Soru: ', ' Question: ')}' + pending.question + '.' : '';
          announce(
            approvalAgents.map((a) => a.name).join(', ') +
              '${p(' onay bekliyor.', ' waiting for approval.')}' + question + '${p(' Komut: ', ' Command: ')}' + approveCommandFor(firstWaiter)
          );
        }
        state.lastAlertKey = alertKey;

        emptyState.classList.toggle('visible', snapshot.agents.length === 0);
        document.getElementById('team').hidden = snapshot.agents.length === 0;

        enqueuePacketAnimations(snapshot);
        renderInspector(snapshot);
        renderLimitStrip(activeAgents);
        const usageSummary = document.getElementById('usage-summary');
        usageSummary.hidden = !snapshot.usage;
        usageSummary.textContent = snapshot.usage ? snapshot.usage.summary : '';
        renderAgentGrid(getFilteredAgents());
        renderFeeds(snapshot);
        if (state.diffAgentId !== state.selectedAgentId) loadDiff();
        drawScene(performance.now());
      }

      function connectEvents() {
        if (state.source) {
          state.source.close();
          state.source = null;
        }

        const params = new URLSearchParams();
        if (state.selectedAgentId) {
          params.set('agent', state.selectedAgentId);
        }
        if (state.includeStopped) {
          params.set('includeStopped', '1');
        }
        params.set('lines', String(state.screenLines));

        const es = new EventSource('/api/events?' + params.toString());
        state.source = es;

        es.addEventListener('snapshot', (event) => {
          try {
            const payload = JSON.parse(event.data);
            applySnapshot(payload);
          } catch {
            errorText.textContent = '${p('Anlık veri ayrıştırılamadı.', 'The live data could not be parsed.')}';
            errorBanner.classList.add('visible');
          }
        });

        es.addEventListener('snapshot_error', () => {
          setStale('${p('Veri eski: sunucu anlık veri üretemiyor.', 'Data is stale: the server cannot produce a live snapshot.')}');
        });

        es.onerror = () => {
          state.stale = true;
          connDot.classList.add('error');
          connText.textContent = '${p('Bağlantı kesildi', 'Disconnected')}';
          if (state.sse503Streak >= 2) {
            errorText.textContent = '${p('Çok fazla sekme açık olabilir (en fazla 8)', 'Too many tabs may be open (at most 8)')}';
          } else {
            errorText.textContent = '${p('Bağlantı kesildi, yeniden bağlanılıyor...', 'Disconnected, reconnecting...')}';
            const probe = new AbortController();
            const probeTimer = setTimeout(() => probe.abort(), 1500);
            fetch('/api/events?check=1', { signal: probe.signal })
              .then((res) => {
                clearTimeout(probeTimer);
                if (res.status === 503) {
                  state.sse503Streak += 1;
                  if (state.sse503Streak >= 2) {
                    errorText.textContent = '${p('Çok fazla sekme açık olabilir (en fazla 8)', 'Too many tabs may be open (at most 8)')}';
                    errorBanner.classList.add('visible');
                  }
                } else {
                  state.sse503Streak = 0;
                }
              })
              .catch(() => {
                clearTimeout(probeTimer);
              });
          }
          errorBanner.classList.add('visible');
          syncStale();
        };
      }

      // Data that stops arriving must not keep a green "live" pill.
      setInterval(() => {
        if (
          state.snapshot &&
          !state.stale &&
          Date.now() - state.lastSnapshotAt > 3 * state.pollMs
        ) {
          setStale('${p('Veri eski: güncelleme gelmiyor.', 'Data is stale: no updates are arriving.')}');
        }
        syncStale();
      }, 1000);

      setInterval(loadDiff, 5000);

      updateMotionButton();
      drawScene(performance.now());
      connectEvents();
      requestAnimationFrame(animationLoop);
    })();
  </script>
</body>
</html>
`;
}
