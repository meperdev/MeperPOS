import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * jsdom has no Web Audio, so each case installs a fake that records what would
 * have been heard. The module keeps one context for its whole life, hence a
 * fresh import per case.
 */
interface Beep {
  frequency: number;
  start: number;
  stop: number;
}

function stubAudio({ state = "running" as AudioContextState, resume = () => Promise.resolve() } = {}) {
  const beeps: Beep[] = [];
  const resumed = vi.fn(resume);
  const created = vi.fn();
  class FakeAudioContext {
    state = state;
    currentTime = 10;
    destination = {};
    resume = resumed;
    constructor() {
      created();
    }
    createOscillator() {
      const beep: Beep = { frequency: 0, start: 0, stop: 0 };
      return {
        frequency: {
          set value(value: number) {
            beep.frequency = value;
          },
        },
        connect: () => undefined,
        start: (at: number) => {
          beep.start = at;
          beeps.push(beep);
        },
        stop: (at: number) => {
          beep.stop = at;
        },
      };
    }
    createGain() {
      return { gain: { value: 1 }, connect: () => undefined };
    }
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  return { beeps, resumed, created };
}

const load = async () => {
  vi.resetModules();
  return (await import("./scan-sound")).scanSound;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("scanSound", () => {
  it("answers an added scan with one short high beep", async () => {
    const { beeps } = stubAudio();
    const scanSound = await load();

    scanSound("added");

    expect(beeps).toHaveLength(1);
    expect(beeps[0].frequency).toBeGreaterThan(1000);
    expect(beeps[0].start).toBe(10);
    expect(beeps[0].stop - beeps[0].start).toBeLessThanOrEqual(0.15);
  });

  it("answers a refused scan with two low beeps, one after the other", async () => {
    const { beeps } = stubAudio();
    const scanSound = await load();

    scanSound("refused");

    expect(beeps).toHaveLength(2);
    expect(beeps.every((beep) => beep.frequency < 500)).toBe(true);
    expect(beeps[1].start).toBeGreaterThan(beeps[0].stop);
  });

  it("creates one context, and only when the first sound is asked for", async () => {
    const { created, resumed } = stubAudio();
    const scanSound = await load();
    expect(created).not.toHaveBeenCalled();

    scanSound("added");
    scanSound("refused");

    expect(created).toHaveBeenCalledTimes(1);
    expect(resumed).not.toHaveBeenCalled();
  });

  it("resumes a context the browser suspended", async () => {
    const { resumed, beeps } = stubAudio({ state: "suspended" });
    const scanSound = await load();

    scanSound("added");

    expect(resumed).toHaveBeenCalledTimes(1);
    expect(beeps).toHaveLength(1);
  });

  it("does nothing where there is no Web Audio", async () => {
    vi.stubGlobal("AudioContext", undefined);
    const scanSound = await load();

    expect(() => scanSound("added")).not.toThrow();
  });

  it("survives a browser that refuses the context or the resume", async () => {
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("not allowed");
        }
      },
    );
    let scanSound = await load();
    expect(() => scanSound("refused")).not.toThrow();

    // An unhandled rejection would fail the run.
    stubAudio({ state: "suspended", resume: () => Promise.reject(new Error("not allowed")) });
    scanSound = await load();
    expect(() => scanSound("added")).not.toThrow();
    await Promise.resolve();
  });
});
