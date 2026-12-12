// The shape every scanner shares. Kept out of the contract because only the
// funnel and its tests construct scanners.
import type { DeepChoice, MissedWhy, RawItem, SourceKind } from '@uuli/contract';
import type { Msg } from './messages/read.ts';

export interface ScanContext {
  home: string;
  /** Absolute folders the user picked for the files and git scanners. */
  folders: string[];
  /** Absolute folders set to "Titles and dates only": their files are listed, never opened. */
  titlesOnly?: string[];
  now: Date;
  /** The deeper reads the user allowed. All false unless the access screen turned them on. */
  deep: DeepChoice;
  /**
   * Messages already read by the caller (the app passes what its log holds). When given, the
   * messages scanner builds its items from these and opens no chat database. A promise lets the
   * other scanners start while the caller is still reading.
   */
  messages?: Msg[] | Promise<Msg[]>;
  log: (msg: string) => void;
  /**
   * Names a part the scanner could not read (a repo, a browser profile, documents past the cap).
   * runScan then reports the scan 'partial', so the caller can tell it from a whole read.
   */
  missed(part: string, why: MissedWhy): void;
}

export interface Scanner {
  kind: SourceKind;
  /** Short name for the access screen: "Apps you use". */
  label: string;
  /** One plain sentence on what it reads, for the access screen. */
  reads: string;
  run(ctx: ScanContext): Promise<RawItem[]>;
  /** One short line for the progress UI once it is done: "Read 79 apps". */
  summarize?(items: RawItem[]): string;
}

/** The time a read covers: after `since`, and nothing after `until` (the scan's `now`). */
export interface ScanWindow {
  since: Date;
  until: Date;
}

/** Thrown by a scanner that had nothing it was allowed to read. runScan reports 'skipped'. */
export class ScanSkipped extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScanSkipped';
  }
}
