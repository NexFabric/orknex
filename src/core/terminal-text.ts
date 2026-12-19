/**
 * Peer- and agent-controlled text (message bodies, audit targets, task titles, diff lines) is printed into the
 * operator's terminal and pasted into agent panes. Terminal control bytes in it would let the author repaint the
 * screen, forge prompt chrome, set the clipboard (OSC 52) or plant links (OSC 8).
 *
 * Dropped: whole CSI/OSC/DCS-style ESC sequences, then every remaining C0 control except `\n` and `\t`, DEL, C1
 * (U+0080–U+009F, including the 8-bit CSI/OSC introducers), format characters (`\p{Cf}`: zero-width, bidi
 * overrides) and U+2028/U+2029. `\r\n` and lone `\r` become `\n` so line structure survives.
 */
const ESC_SEQUENCE_RE =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[PX^_][^\u001b]*(?:\u001b\\)?|[ -/]*[0-~])?/g;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/gu;

export function stripTerminalControls(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(ESC_SEQUENCE_RE, '').replace(CONTROL_CHAR_RE, '');
}

/** One-line variant (diff lines, single CLI rows): a newline becomes a space, tabs stay. */
export function stripTerminalControlsLine(text: string): string {
  return stripTerminalControls(text).replace(/\n/g, ' ');
}
