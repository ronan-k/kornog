/** Start signals the crew can hear and feel. Browsers only allow sound after a touch: `unlock` runs in one. */
import type { SignalKind } from './timer';

/** Pitch (Hz), length (s) and loudness of each signal, and the vibration that goes with it (ms). */
const SHAPES: Record<SignalKind, { hz: number; s: number; gain: number; buzz: number[] }> = {
  signal: { hz: 880, s: 0.5, gain: 0.5, buzz: [300] },
  long: { hz: 880, s: 1.4, gain: 0.5, buzz: [900] },
  gun: { hz: 660, s: 1.6, gain: 0.6, buzz: [300, 80, 300, 80, 600] },
  tick: { hz: 1320, s: 0.09, gain: 0.35, buzz: [60] }
};

/** Woken later than this, the output stays silent: a late signal misleads. */
const WAKE_MS = 500;

export class SignalSound {
  private audio: AudioContext | null = null;

  /** Must run inside a touch or click. */
  unlock(): void {
    try {
      // iPhone: heard even with the silent switch on, where the browser offers it
      const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      this.audio ??= new AudioContext();
      void this.audio.resume().catch(() => undefined);
    } catch {
      this.audio = null;
    }
  }

  get ready(): boolean {
    return this.audio?.state === 'running';
  }

  play(kind: SignalKind, o: { sound: boolean; vibrate: boolean }): void {
    const f = SHAPES[kind];
    if (o.vibrate) navigator.vibrate?.(f.buzz);
    const a = this.audio;
    if (!o.sound || !a) return;
    if (a.state === 'running') {
      this.beep(a, f);
      return;
    }
    // A call or a locked screen suspends the sound: ask it back every time. Beeps made meanwhile would all sound at once on its return
    const asked = performance.now();
    void a.resume().then(
      () => {
        if (performance.now() - asked <= WAKE_MS) this.beep(a, f);
      },
      () => undefined
    );
  }

  private beep(a: AudioContext, f: (typeof SHAPES)[SignalKind]): void {
    try {
      const osc = a.createOscillator();
      const gain = a.createGain();
      osc.type = 'square';
      osc.frequency.value = f.hz;
      gain.gain.setValueAtTime(f.gain, a.currentTime);
      gain.gain.setTargetAtTime(0, a.currentTime + f.s, 0.02);
      osc.connect(gain).connect(a.destination);
      osc.start();
      osc.stop(a.currentTime + f.s + 0.15);
    } catch {
      // No audio: the vibration and the screen remain
    }
  }
}

export const canVibrate = (): boolean => typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
