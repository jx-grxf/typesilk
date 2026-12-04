import { afterEach, describe, expect, it, vi } from "vitest";
import { isProceduralPack, panSlotIndex, Sound } from "./sound";

function createFakeAudioContext(sampleRate = 48000) {
  let pannersCreated = 0;
  let oscillatorsCreated = 0;
  let bufferSourcesCreated = 0;
  const decodeCalls: number[] = [];

  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const node = () => {
    const n = {
      connect: vi.fn().mockImplementation((dest: unknown) => dest),
    };
    return n;
  };

  class FakeAudioContext {
    sampleRate = sampleRate;
    currentTime = 1.0;
    state = "running";
    destination = {};
    resume = vi.fn().mockResolvedValue(undefined);
    createGain = vi.fn(() => Object.assign(node(), { gain: param() }));
    createStereoPanner = vi.fn(() => {
      pannersCreated++;
      return Object.assign(node(), { pan: param() });
    });
    createOscillator = vi.fn(() => {
      oscillatorsCreated++;
      return Object.assign(node(), {
        type: "sine",
        frequency: param(),
        start: vi.fn(),
        stop: vi.fn(),
      });
    });
    createBiquadFilter = vi.fn(() =>
      Object.assign(node(), {
        type: "bandpass",
        frequency: param(),
        Q: param(),
      }),
    );
    createBuffer = vi.fn((_channels: number, length: number, rate: number) => ({
      sampleRate: rate,
      getChannelData: () => new Float32Array(length),
    }));
    createBufferSource = vi.fn(() => {
      bufferSourcesCreated++;
      return Object.assign(node(), {
        buffer: null,
        playbackRate: param(),
        start: vi.fn(),
        stop: vi.fn(),
      });
    });
    decodeAudioData = vi.fn(async () => {
      decodeCalls.push(this.sampleRate);
      const samples = new Float32Array(128);
      samples[4] = 0.7;
      return {
        sampleRate: this.sampleRate,
        getChannelData: () => samples,
      };
    });
  }

  return {
    FakeAudioContext,
    stats: () => ({ pannersCreated, oscillatorsCreated, bufferSourcesCreated, decodeCalls }),
  };
}

describe("Sound", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("identifies procedural packs and quantises keys into 7 stereo pan slots", () => {
    expect(isProceduralPack("thock")).toBe(true);
    expect(isProceduralPack("silk")).toBe(true);
    expect(isProceduralPack("crisp")).toBe(false);
    expect(panSlotIndex("KeyQ")).toBe(0);
    expect(panSlotIndex("KeyG")).toBe(2);
    expect(panSlotIndex("KeyH")).toBe(3);
    expect(panSlotIndex("BracketRight")).toBe(6);
    expect(panSlotIndex("Space")).toBe(3);
  });

  it("reuses a fixed 7-panner bus pool across many keystrokes and fetches nothing for procedural packs", async () => {
    const fetchMock = vi.fn();
    const { FakeAudioContext, stats } = createFakeAudioContext(48000);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("AudioContext", FakeAudioContext);

    const sound = new Sound();
    await sound.use("thock");
    expect(fetchMock).not.toHaveBeenCalled();

    for (let i = 0; i < 20; i++) {
      sound.key(i % 5 === 0 ? "Space" : "KeyF");
    }
    // 7 pre-built panner buses total, regardless of keystroke count
    expect(stats().pannersCreated).toBe(7);
    expect(stats().oscillatorsCreated).toBeGreaterThan(20);

    await sound.use("silk");
    expect(fetchMock).not.toHaveBeenCalled();
    sound.key("KeyJ", { streak: 4 });
    sound.key("Space", { streak: 5 });
    sound.key("Backspace", { backspace: true });
    sound.key("KeyK", { wrong: true });
    expect(stats().pannersCreated).toBe(7);
  });

  it("decodes recorded packs on the live AudioContext at native sample rate when already warmed up", async () => {
    const { FakeAudioContext, stats } = createFakeAudioContext(48000);
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(16) })),
    );

    const sound = new Sound();
    // play a wrong thud first so the AudioContext is open before loading a recorded pack
    sound.key("KeyA", { wrong: true });
    await sound.use("crisp");
    expect(stats().decodeCalls.length).toBe(32);
    expect(stats().decodeCalls.every((rate) => rate === 48000)).toBe(true);
  });
});
