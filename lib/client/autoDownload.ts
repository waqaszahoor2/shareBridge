/**
 * Sequential auto-download queue for received files.
 *
 * Browsers block or drop simultaneous programmatic downloads, so verified
 * files are triggered one at a time with a small gap (the browser may still
 * ask once for multiple-download permission). Each file id is auto-downloaded
 * at most once per session — a resume/reload that re-finalizes a file does
 * not download it again — while the manual Download button stays available
 * for re-downloads and as a fallback if a trigger fails.
 */
export type AutoDownloadTrigger = (blob: Blob, name: string) => void;

export class AutoDownloadQueue {
  private readonly downloadedIds = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private readonly trigger: AutoDownloadTrigger;
  private readonly delayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    trigger: AutoDownloadTrigger,
    delayMs = 700,
    sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms))
  ) {
    this.trigger = trigger;
    this.delayMs = delayMs;
    this.sleep = sleep;
  }

  hasDownloaded(id: string): boolean {
    return this.downloadedIds.has(id);
  }

  /**
   * Queue `blob` for automatic download. Resolves true when the download
   * was triggered, false when this file was already auto-downloaded.
   * Rejects if the trigger throws, so the caller can point the user at the
   * manual Download button; the id is then un-marked so a retry can run.
   */
  enqueue(id: string, blob: Blob, name: string): Promise<boolean> {
    if (this.downloadedIds.has(id)) return Promise.resolve(false);
    this.downloadedIds.add(id);
    const run = this.chain.then(async () => {
      try {
        this.trigger(blob, name);
      } catch (err) {
        this.downloadedIds.delete(id);
        throw err;
      }
      await this.sleep(this.delayMs);
      return true;
    });
    // Keep the chain alive for later files even if this trigger fails.
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /** New transfer: files from the next session may auto-download again. */
  reset(): void {
    this.downloadedIds.clear();
    this.chain = Promise.resolve();
  }
}

/**
 * Files that can run code on the receiving device are never downloaded
 * automatically: the receiver must tap Download themselves, after a plain
 * warning. Everything else keeps auto-downloading as before.
 */
export const RISKY_DOWNLOAD_EXTENSIONS: ReadonlySet<string> = new Set([
  // Windows programs, installers and scripts
  'exe', 'msi', 'msix', 'appx', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl',
  'dll', 'sys', 'drv', 'ocx', 'msc', 'reg', 'inf', 'lnk', 'url', 'hta',
  'vbs', 'vbe', 'js', 'jse', 'mjs', 'cjs', 'wsf', 'wsh', 'ps1', 'psm1',
  'psc1', 'gadget',
  // macOS / Linux programs, installers and scripts
  'dmg', 'pkg', 'app', 'command', 'workflow', 'action', 'deb', 'rpm',
  'run', 'sh', 'bash', 'zsh', 'fish',
  // Mobile packages and cross-platform runnable archives
  'apk', 'xapk', 'ipa', 'jar'
]);

export function isRiskyDownloadName(name: string): boolean {
  // Windows ignores trailing dots/spaces, so "setup.exe." still runs.
  const cleaned = name.trim().replace(/[. ]+$/, '');
  const dot = cleaned.lastIndexOf('.');
  if (dot <= 0 || dot === cleaned.length - 1) return false;
  return RISKY_DOWNLOAD_EXTENSIONS.has(cleaned.slice(dot + 1).toLowerCase());
}

export function shouldAutoDownload(name: string): boolean {
  return !isRiskyDownloadName(name);
}
