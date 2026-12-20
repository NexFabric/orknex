/**
 * Pure view helpers for the read-only panel page.
 *
 * Each function is self-contained (no imports, no outer references) because `renderPanelHtml`
 * embeds its source into the page script with `Function.prototype.toString`; the same code is
 * unit-tested here and runs in the browser.
 */

// Waiters arrive oldest first. Never target a selected agent that has already resumed.
export function approvalTarget<T extends { id: string }>(waiters: readonly T[], selectedId: string | null): T | undefined {
  return waiters.find((agent) => agent.id === selectedId) ?? waiters[0];
}

export interface TaskGroups<T> {
  /** Unanswered tasks that are still expected to move, in input order (newest first). */
  open: T[];
  /** Answered or closed tasks shown under the divider, newest first. */
  done: T[];
  /** Answered or closed tasks kept behind "show older". */
  hiddenCount: number;
}

/** Open tasks first; then at most `doneCap` answered/closed ones unless `showAll`. Keeps input order. */
export function groupPanelTasks<T>(
  tasks: readonly T[],
  isOpen: (task: T) => boolean,
  doneCap: number,
  showAll: boolean,
): TaskGroups<T> {
  const open: T[] = [];
  const closed: T[] = [];
  for (const task of tasks) {
    if (isOpen(task)) {
      open.push(task);
    } else {
      closed.push(task);
    }
  }
  const cap = Math.max(0, Math.floor(doneCap));
  const done = showAll ? closed : closed.slice(0, cap);
  return { open, done, hiddenCount: closed.length - done.length };
}

/** The full name when it fits `maxWidth`, else the longest prefix that fits with a trailing "…". */
export function fitPlateLabel(name: string, maxWidth: number, measure: (text: string) => number): string {
  const chars = Array.from(name);
  if (measure(name) <= maxWidth) return name;
  let keep = chars.length - 1;
  while (keep > 0 && measure(chars.slice(0, keep).join('') + '…') > maxWidth) {
    keep -= 1;
  }
  return keep > 0 ? chars.slice(0, keep).join('') + '…' : '…';
}

export interface OfficeSeat {
  deskNo: number;
  name: string;
  status: string;
  limited?: boolean;
}

export interface OfficeLabels {
  desk: string;
  limitReached: string;
  noAgents: string;
  moreInList: string;
  approvalsWaiting: string;
  noApprovals: string;
  words: Record<string, string>;
}

/** Texts of the canvas aria-label per UI language; the page receives the chosen one as JSON. */
export const OFFICE_LABELS: Record<'tr' | 'en', OfficeLabels> = {
  tr: {
    desk: 'Masa ',
    limitReached: 'kota doldu',
    noAgents: 'Sahnede ajan yok',
    moreInList: ' ajan daha listede',
    approvalsWaiting: 'onay bekleyen: ',
    noApprovals: 'onay bekleyen yok',
    words: {
      idle: 'boşta',
      busy: 'çalışıyor',
      waiting_approval: 'onay bekliyor',
      starting: 'açılıyor',
      stopped: 'durdu',
      dead: 'koptu',
    },
  },
  en: {
    desk: 'Desk ',
    limitReached: 'limit reached',
    noAgents: 'No agents on stage',
    moreInList: ' more agent(s) in the list',
    approvalsWaiting: 'waiting for approval: ',
    noApprovals: 'no approvals waiting',
    words: {
      idle: 'idle',
      busy: 'working',
      waiting_approval: 'waiting for approval',
      starting: 'starting',
      stopped: 'stopped',
      dead: 'disconnected',
    },
  },
};

/**
 * One sentence for the canvas aria-label: who sits where, what they do, and whether anyone needs the operator.
 * Its compiled source runs inside the page, so it may only use its own arguments (the page passes `labels`).
 */
export function officeAriaLabel(
  seats: readonly OfficeSeat[],
  approvalNames: readonly string[],
  unseated: number,
  labels: OfficeLabels = OFFICE_LABELS.tr,
): string {
  const parts = seats.map(
    (s) =>
      labels.desk + String(s.deskNo) + ' ' + s.name + ' ' + (s.limited ? labels.limitReached : labels.words[s.status] || s.status),
  );
  const head = parts.length > 0 ? parts.join(', ') : labels.noAgents;
  const extra = unseated > 0 ? '; ' + String(unseated) + labels.moreInList : '';
  const approvals =
    approvalNames.length > 0 ? labels.approvalsWaiting + approvalNames.join(', ') : labels.noApprovals;
  return head + extra + '; ' + approvals;
}

/** Keep short headings intact, dropping trailing execution notes only in the collapsed view. */
export function taskHeading(body: string): string {
  const first = body.trim().split(/\r?\n/, 1)[0] ?? '';
  const line = first.replace(/\s+/g, ' ');
  const heading = line.split(/\s+\((?:read[- ]only|do not edit|repo\b|write your report|salt okunur)|[.,;]\s+(?:repo\b|write your report|do not edit)/i, 1)[0] || line;
  const short = heading.replace(/(?:^|\s)\/(?:[^/\s]+\/)+([^/\s]+)/g, ' $1').trim();
  const chars = Array.from(short);
  if (chars.length <= 52) return short;
  const prefix = chars.slice(0, 51).join('');
  const space = prefix.lastIndexOf(' ');
  return (space >= 32 ? prefix.slice(0, space) : prefix) + '…';
}

/** Balance occupied seats on either side of the hub. Index excludes the orchestrator. */
export function workerSlot(index: number, count: number, hasHub: boolean): { x: number; y: number } {
  if (!hasHub && count === 1) return { x: 192, y: 111 };
  const right = index % 2 === 1;
  const rows = right ? Math.floor(count / 2) : Math.ceil(count / 2);
  const row = Math.floor(index / 2);
  const offset = hasHub ? 126 : 88;
  const y = rows === 1 ? 111 : rows === 2 ? 63 + row * 96 : 41 + row * 70;
  return { x: 192 + (right ? offset : -offset), y };
}
