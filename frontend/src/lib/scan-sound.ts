/**
 * The answer to a reader scan, heard so the cashier does not have to look at
 * the screen: one short high beep for a product added, two low ones for a scan
 * that was refused.
 *
 * Fire and forget, like `lib/haptics.ts`: nothing waits on it and nothing fails
 * because of it. The tones are synthesised, so there is no file to load on a
 * till with a bad connection.
 */
export type ScanSoundKind = "added" | "refused";

/** Beeps in seconds, played one after the other. */
const TONES: Record<ScanSoundKind, { frequency: number; duration: number }[]> = {
  added: [{ frequency: 1760, duration: 0.08 }],
  refused: [
    { frequency: 220, duration: 0.14 },
    { frequency: 220, duration: 0.14 },
  ],
};
const GAP = 0.07;
const VOLUME = 0.15;

// One for the life of the page: a browser allows only a handful, and each new
// one costs a delay the cashier would hear.
let context: AudioContext | null = null;

export function scanSound(kind: ScanSoundKind): void {
  if (typeof window === "undefined" || typeof window.AudioContext !== "function") return;
  try {
    context ??= new window.AudioContext();
    // A browser suspends audio until the page is used; a scan is that use.
    if (context.state === "suspended") context.resume().catch(() => {});
    const volume = context.createGain();
    volume.gain.value = VOLUME;
    volume.connect(context.destination);
    let at = context.currentTime;
    for (const { frequency, duration } of TONES[kind]) {
      const oscillator = context.createOscillator();
      oscillator.frequency.value = frequency;
      oscillator.connect(volume);
      oscillator.start(at);
      oscillator.stop(at + duration);
      at += duration + GAP;
    }
  } catch {
    // A sound that cannot be played must never break the scan it answers.
  }
}
