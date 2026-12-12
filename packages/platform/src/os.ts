// Which operating system Uuli runs on, decided once at start. Every per-OS
// branch in this package keys on `Os`; adding an OS means adding it here and
// filling each table the type checker then flags.

export type Os = 'darwin' | 'win32' | 'linux';

/** The word the app uses for the computer: "on this Mac", "on this PC", "on this computer". */
export type Machine = 'Mac' | 'PC' | 'computer';

/** Node's `process.platform` as one of the systems Uuli knows; other Unixes count as Linux. */
export function osOf(platform: NodeJS.Platform = process.platform): Os {
  if (platform === 'darwin' || platform === 'win32') return platform;
  return 'linux';
}

export const os: Os = osOf();

export function machineOf(o: Os): Machine {
  return ({ darwin: 'Mac', win32: 'PC', linux: 'computer' } as const)[o];
}

export const machine: Machine = machineOf(os);

/** The system's name in a sentence: "Windows", "Linux", "macOS". */
export function osName(o: Os): string {
  return { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[o];
}
