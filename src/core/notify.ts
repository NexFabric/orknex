import { execFile } from 'node:child_process';

export interface Notifier {
  notify(title: string, message: string): void;
}

export class MacOsNotifier implements Notifier {
  notify(title: string, message: string): void {
    execFile(
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 1 of argv) with title (item 2 of argv)',
        '-e',
        'end run',
        '--',
        message,
        title,
      ],
      () => {
        // Ignore notification errors on headless or non-macOS hosts.
      },
    );
  }
}

export function shouldNotify(
  lastNotifiedAt: string | null,
  debounceSec: number,
  now: Date,
): boolean {
  if (lastNotifiedAt === null) {
    return true;
  }
  const lastMs = Date.parse(lastNotifiedAt);
  if (Number.isNaN(lastMs)) {
    return true;
  }
  if (debounceSec <= 0) {
    return true;
  }
  return now.getTime() - lastMs >= debounceSec * 1000;
}
