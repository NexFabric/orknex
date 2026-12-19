/**
 * Reading the permission mode a resumed agent's CLI shows. Its own module so reconcile (`agents.ts`)
 * can re-verify a resume without importing `resume.ts` (which imports agents).
 */

/**
 * The footer under the CLI's input box. Only this part is read: a resumed conversation shows old
 * text above the box, which may quote any mode name.
 */
function screenFooter(cli: string, paneText: string): string {
  const lines = paneText.split('\n').filter((line) => line.trim().length > 0);
  const border = cli === 'grok' ? /╰─.*─╯/ : /─{10,}/;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (border.test(lines[i] ?? '')) {
      // grok writes its mode into the box's bottom border itself.
      return lines.slice(cli === 'grok' ? i : i + 1).join('\n');
    }
  }
  return lines.slice(-2).join('\n');
}

/** The permission mode shown on screen that is looser than what this launch asked for, or null. */
export function forbiddenModeOnScreen(
  cli: string,
  expected: 'manual' | 'auto' | 'default',
  paneText: string,
): string | null {
  const footer = screenFooter(cli, paneText);
  const forbidden =
    cli === 'grok'
      ? /always-approve|accept[ -]edits|bypass permissions|\byolo\b/i
      : cli === 'codex'
        ? /danger-full-access|full access|\byolo\b|approval(?: policy)?:? never/i
        : cli === 'gemini'
          ? /accept[ -]edits|auto mode|always[ -]proceed|\byolo\b/i
          : expected === 'auto'
        ? /accept edits on|bypass permissions on/i
        : /accept edits on|bypass permissions on|auto mode on/i;
  return forbidden.exec(footer)?.[0] ?? null;
}
