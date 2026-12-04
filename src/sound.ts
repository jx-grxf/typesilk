const ONSET_THRESHOLD = 0.1;
const TARGET_PEAK = 0.8;
const MIN_PEAK = 0.2;
const STEREO_WIDTH = 0.35;
const PAN_SLOTS = 7;
const FALLBACK_SAMPLE_RATE = 48000;
const KEY_ROWS = [
  "Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal",
  "KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight",
  "KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote",
  "KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash",
];

export const SOUND_PACKS = ["crisp", "laptop", "office", "typewriter", "thock", "silk"] as const;
export type SoundPack = (typeof SOUND_PACKS)[number];
type RecordedPack = "crisp" | "laptop" | "office" | "typewriter";

export type KeySoundOptions = {
  wrong?: boolean;
  streak?: number;
  backspace?: boolean;
};

/** Number of keystrokes per recorded pack and whether it has its own space bar. */
const RECORDED_PACKS: Record<RecordedPack, { keys: number; space: boolean }> = {
  crisp: { keys: 32, space: false },
  laptop: { keys: 23, space: false },
  office: { keys: 22, space: false },
  typewriter: { keys: 24, space: true },
};

/** Warm C-major pentatonic rosewood tones (C4..E5) and a calm melodic contour for the silk pack. */
const SILK_SCALE = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25] as const;
const SILK_PHRASE = [0, 1, 2, 4, 3, 2, 4, 5, 6, 5, 4, 2, 3, 4, 2, 1] as const;

export function isProceduralPack(pack: SoundPack): boolean {
  return pack === "thock" || pack === "silk";
}

const keyPan = new Map<string, number>();
for (const row of KEY_ROWS) {
  const keys = row.split(" ");
  keys.forEach((code, i) => keyPan.set(code, ((i / (keys.length - 1)) * 2 - 1) * STEREO_WIDTH));
}

/** Quantises a key's horizontal position into one of the pre-built stereo pan buses. */
export function panSlotIndex(code: string): number {
  const pan = keyPan.get(code) ?? 0;
  const normalized = (pan / STEREO_WIDTH + 1) * 0.5;
  return Math.max(0, Math.min(PAN_SLOTS - 1, Math.round(normalized * (PAN_SLOTS - 1))));
}

function codeHash(code: string): number {
  let hash = 0;
  for (let i = 0; i < code.length; i++) hash = (hash * 31 + code.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

type Sample = { buffer: AudioBuffer; onset: number; gain: number };
type Loaded = { keys: Sample[]; space: Sample | null };

function analyse(buffer: AudioBuffer): Sample {
  const data = buffer.getChannelData(0);
  let peak = 0;
  for (const value of data) peak = Math.max(peak, Math.abs(value));
  const first = data.findIndex((value) => Math.abs(value) > peak * ONSET_THRESHOLD);
  return {
    buffer,
    // starting at the transient rather than the file start removes the recording's lead-in from the latency
    onset: Math.max(first, 0) / buffer.sampleRate,
    gain: peak > 0 ? TARGET_PEAK / peak : 1,
  };
}

async function fetchBytes(file: string): Promise<ArrayBuffer> {
  const response = await fetch(file);
  return response.arrayBuffer();
}

function buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.04));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** Real recorded keystrokes plus two procedural packs, routed through a fixed pan bus pool. */
export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private panners: StereoPannerNode[] = [];
  private noiseBuffer: AudioBuffer | null = null;
  private loaded = new Map<RecordedPack, Promise<Loaded>>();
  private current: Loaded | null = null;
  private pack: SoundPack = "crisp";
  private lastIndex = -1;
  private volumeValue = 0.5;
  private warmedUp = false;

  enabled = true;

  /** Pre-warms the AudioContext on the first pointer or key gesture so the first letter has zero cold start. */
  warmUp(): void {
    if (this.warmedUp || typeof window === "undefined") return;
    this.warmedUp = true;
    const wake = (): void => {
      window.removeEventListener("pointerdown", wake, { capture: true });
      window.removeEventListener("keydown", wake, { capture: true });
      if (this.enabled) this.ensure();
    };
    window.addEventListener("pointerdown", wake, { capture: true, passive: true });
    window.addEventListener("keydown", wake, { capture: true, passive: true });
  }

  /** Only the chosen recorded pack is fetched; procedural packs are ready instantly with 0 KB assets. */
  async use(pack: SoundPack): Promise<void> {
    this.pack = pack;
    if (isProceduralPack(pack)) {
      this.current = null;
      return;
    }
    const recorded = pack as RecordedPack;
    let loading = this.loaded.get(recorded);
    if (!loading) {
      loading = this.fetchPack(recorded);
      this.loaded.set(recorded, loading);
    }
    const result = await loading;
    if (this.pack === pack) this.current = result;
  }

  private async fetchPack(pack: RecordedPack): Promise<Loaded> {
    const { keys, space } = RECORDED_PACKS[pack];
    const files = Array.from({ length: keys }, (_, i) => `/sounds/${pack}/key-${String(i + 1).padStart(3, "0")}.wav`);
    const [rawKeys, rawSpace] = await Promise.all([
      Promise.all(files.map(fetchBytes)),
      space ? fetchBytes(`/sounds/${pack}/space.wav`) : Promise.resolve(null),
    ]);
    // prefer the live AudioContext's native sample rate to skip real-time resampling; fall back to 48 kHz
    const decoder: BaseAudioContext = this.ctx ?? new OfflineAudioContext(1, 1, FALLBACK_SAMPLE_RATE);
    const [decoded, spaceSample] = await Promise.all([
      Promise.all(rawKeys.map(async (bytes) => analyse(await decoder.decodeAudioData(bytes)))),
      rawSpace ? decoder.decodeAudioData(rawSpace).then(analyse) : Promise.resolve(null),
    ]);
    // the quietest takes are mostly room noise once normalised
    return { keys: decoded.filter((sample) => sample.gain < TARGET_PEAK / MIN_PEAK), space: spaceSample };
  }

  /** Browsers only allow audio after a gesture, so this runs on the first gesture or keypress. */
  private ensure(): AudioContext | null {
    if (typeof AudioContext === "undefined") return null;
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      const master = ctx.createGain();
      master.gain.value = this.volumeValue;
      master.connect(ctx.destination);
      const panners: StereoPannerNode[] = [];
      if (typeof ctx.createStereoPanner === "function") {
        for (let i = 0; i < PAN_SLOTS; i++) {
          const pan = ctx.createStereoPanner();
          pan.pan.value = ((i / (PAN_SLOTS - 1)) * 2 - 1) * STEREO_WIDTH;
          pan.connect(master);
          panners.push(pan);
        }
      }
      this.ctx = ctx;
      this.master = master;
      this.panners = panners;
      this.noiseBuffer = buildNoiseBuffer(ctx);
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  private bus(code: string): AudioNode | null {
    if (this.panners.length === PAN_SLOTS) return this.panners[panSlotIndex(code)]!;
    return this.master;
  }

  setVolume(volume: number): void {
    this.volumeValue = volume;
    if (this.master) this.master.gain.value = volume;
  }

  key(code: string, options: KeySoundOptions = {}): void {
    if (!this.enabled) return;
    const procedural = isProceduralPack(this.pack);
    const pack = this.current;
    if (!procedural && (!pack || pack.keys.length === 0) && !options.wrong) return;
    const ctx = this.ensure();
    const out = this.bus(code);
    if (!ctx || !out) return;

    const now = ctx.currentTime;
    if (options.wrong) {
      this.playThud(ctx, out, now);
      return;
    }

    if (this.pack === "thock") {
      this.playThock(ctx, out, code, now, options.backspace === true);
      return;
    }
    if (this.pack === "silk") {
      this.playSilk(ctx, out, code, now, options.streak ?? 1, options.backspace === true);
      return;
    }

    if (!pack || pack.keys.length === 0) return;
    const isSpace = code === "Space";
    let sample: Sample;
    if (isSpace && pack.space) {
      sample = pack.space;
    } else {
      let index = Math.floor(Math.random() * pack.keys.length);
      if (index === this.lastIndex) index = (index + 1) % pack.keys.length;
      this.lastIndex = index;
      sample = pack.keys[index]!;
    }
    // without a recorded space bar, a slower take of a normal key stands in for the bigger key
    const spaceShift = isSpace && !pack.space;

    const source = ctx.createBufferSource();
    source.buffer = sample.buffer;
    source.playbackRate.value = (spaceShift ? 0.86 : 1) * (0.985 + Math.random() * 0.03);
    const gain = ctx.createGain();
    gain.gain.value = sample.gain * (0.85 + Math.random() * 0.15) * (spaceShift ? 1.1 : 1);
    source.connect(gain).connect(out);
    source.start(0, sample.onset);
  }

  /** Short, muted low-end thud on a mistyped character — tactile without sounding harsh or gamey. */
  private playThud(ctx: AudioContext, out: AudioNode, now: number): void {
    const jitter = 0.94 + Math.random() * 0.12;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(148 * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(56 * jitter, now + 0.055);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.072);

    if (this.noiseBuffer) {
      const tap = ctx.createBufferSource();
      tap.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 360 * jitter;
      filter.Q.value = 1.2;
      const tapGain = ctx.createGain();
      tapGain.gain.setValueAtTime(0.08, now);
      tapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.016);
      tap.connect(filter).connect(tapGain).connect(out);
      tap.start(now);
      tap.stop(now + 0.018);
    }
  }

  /** Warm, creamy custom-mechanical thock with subtle per-key resonance variation. */
  private playThock(ctx: AudioContext, out: AudioNode, code: string, now: number, backspace: boolean): void {
    const isSpace = code === "Space";
    const signature = 0.94 + (codeHash(code) % 13) * 0.01;
    const pitch = signature * (isSpace ? 0.64 : backspace ? 0.84 : 1) * (0.985 + Math.random() * 0.03);
    const level = isSpace ? 1.08 : backspace ? 0.8 : 1;

    // deep damped housing resonance
    const body = ctx.createOscillator();
    body.type = "sine";
    body.frequency.setValueAtTime(225 * pitch, now);
    body.frequency.exponentialRampToValueAtTime(80 * pitch, now + 0.034);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.0001, now);
    bodyGain.gain.linearRampToValueAtTime(0.42 * level, now + 0.0015);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.064);
    body.connect(bodyGain).connect(out);
    body.start(now);
    body.stop(now + 0.068);

    // subtle PBT keycap knock
    const knock = ctx.createOscillator();
    knock.type = "triangle";
    knock.frequency.setValueAtTime(520 * pitch, now);
    knock.frequency.exponentialRampToValueAtTime(300 * pitch, now + 0.016);
    const knockGain = ctx.createGain();
    knockGain.gain.setValueAtTime(0.0001, now);
    knockGain.gain.linearRampToValueAtTime(0.13 * level, now + 0.001);
    knockGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
    knock.connect(knockGain).connect(out);
    knock.start(now);
    knock.stop(now + 0.026);

    // creamy bottom-out transient
    if (this.noiseBuffer) {
      const click = ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = (isSpace ? 920 : 1520) * pitch;
      filter.Q.value = 1.7;
      const clickGain = ctx.createGain();
      clickGain.gain.setValueAtTime(0.17 * level, now);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
      click.connect(filter).connect(clickGain).connect(out);
      click.start(now);
      click.stop(now + 0.02);
    }
  }

  /** Ultra-subtle, velvety pentatonic wood/marimba notes that glide harmonically during clean streaks. */
  private playSilk(
    ctx: AudioContext,
    out: AudioNode,
    code: string,
    now: number,
    streak: number,
    backspace: boolean,
  ): void {
    if (backspace) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(196, now);
      osc.frequency.exponentialRampToValueAtTime(148, now + 0.036);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.046);
      osc.connect(gain).connect(out);
      osc.start(now);
      osc.stop(now + 0.05);
      return;
    }

    const isSpace = code === "Space";
    const step = Math.max(0, streak - 1);
    const noteIndex = SILK_PHRASE[step % SILK_PHRASE.length]!;
    const baseFreq = isSpace ? (step % 2 === 0 ? 130.81 : 196.0) : SILK_SCALE[noteIndex]!;
    const freq = baseFreq * (0.9975 + Math.random() * 0.005);

    // velvety fundamental
    const fundamental = ctx.createOscillator();
    fundamental.type = "sine";
    fundamental.frequency.setValueAtTime(freq, now);
    const fundGain = ctx.createGain();
    fundGain.gain.setValueAtTime(0.0001, now);
    fundGain.gain.linearRampToValueAtTime(isSpace ? 0.12 : 0.17, now + 0.0025);
    fundGain.gain.exponentialRampToValueAtTime(0.0001, now + (isSpace ? 0.13 : 0.16));
    fundamental.connect(fundGain).connect(out);
    fundamental.start(now);
    fundamental.stop(now + 0.17);

    // genuine marimba 4th-mode wood overtone, decaying rapidly for organic warmth
    if (!isSpace) {
      const overtone = ctx.createOscillator();
      overtone.type = "sine";
      overtone.frequency.setValueAtTime(freq * 4, now);
      const overGain = ctx.createGain();
      overGain.gain.setValueAtTime(0.0001, now);
      overGain.gain.linearRampToValueAtTime(0.026, now + 0.0012);
      overGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.024);
      overtone.connect(overGain).connect(out);
      overtone.start(now);
      overtone.stop(now + 0.028);
    }

    // whisper-soft felt mallet tap
    if (this.noiseBuffer) {
      const felt = ctx.createBufferSource();
      felt.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = isSpace ? 540 : 880;
      filter.Q.value = 1.4;
      const feltGain = ctx.createGain();
      feltGain.gain.setValueAtTime(0.036, now);
      feltGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.01);
      felt.connect(filter).connect(feltGain).connect(out);
      felt.start(now);
      felt.stop(now + 0.012);
    }
  }

  /** A single keystroke (or soft two-note motif for silk) to audition a pack right after choosing it. */
  preview(): void {
    if (this.pack === "silk") {
      this.key("KeyF", { streak: 1 });
      setTimeout(() => {
        if (this.pack === "silk") this.key("KeyJ", { streak: 3 });
      }, 95);
      return;
    }
    if (this.pack === "thock" || this.current) this.key("KeyG");
  }
}
