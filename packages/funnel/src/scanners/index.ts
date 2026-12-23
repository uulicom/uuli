// Every scanner, by the source kind it reads. Where Windows keeps the same facts in other
// places, its own reader stands in, and the Mac's reader is left exactly as it was.
import type { SourceKind } from '@uuli/contract';
import { os } from '@uuli/platform';
import type { Scanner } from '../types.ts';
import { agentsScanner } from './agents.ts';
import { appsScanner } from './apps.ts';
import { browserScanner } from './browser.ts';
import { calendarScanner } from './calendar.ts';
import { filesScanner } from './files.ts';
import { gitScanner } from './git.ts';
import { linuxAppsScanner, linuxSystemScanner } from './linux.ts';
import { mailScanner } from './mail.ts';
import { messagesScanner } from './messages.ts';
import { musicScanner } from './music.ts';
import { screenshotsScanner } from './screenshots.ts';
import { systemScanner } from './system.ts';
import { toolsScanner } from './tools.ts';
import { windowsAppsScanner } from './windows/apps.ts';
import { linuxScreenshotsScanner, windowsScreenshotsScanner } from './windows/screenshots.ts';
import { windowsSystemScanner } from './windows/system.ts';
import { windowsToolsScanner } from './windows/tools.ts';

export const SCANNERS: Record<SourceKind, Scanner> = {
  apps: os === 'linux' ? linuxAppsScanner : os === 'win32' ? windowsAppsScanner : appsScanner,
  system:
    os === 'linux' ? linuxSystemScanner : os === 'win32' ? windowsSystemScanner : systemScanner,
  tools: os === 'win32' ? windowsToolsScanner : toolsScanner,
  git: gitScanner,
  agents: agentsScanner,
  browser: browserScanner,
  files: filesScanner,
  screenshots:
    os === 'linux'
      ? linuxScreenshotsScanner
      : os === 'win32'
        ? windowsScreenshotsScanner
        : screenshotsScanner,
  music: musicScanner,
  messages: messagesScanner,
  calendar: calendarScanner,
  mail: mailScanner
};
