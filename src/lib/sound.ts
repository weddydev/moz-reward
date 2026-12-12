import { readSoundPreference } from "./preferences";

/**
 * UI sounds (DESIGN §9), synthesised with Web Audio: no files. `armSound()` (root layout, once) waits for
 * the first tap, click or key press and creates/resumes the AudioContext inside it, as iOS Safari requires; nothing
 * touches audio before that, so there is no autoplay warning. `play(name)` is then safe to call from
 * anywhere (a server event, an animation): it stays silent when sounds are off, the tab is hidden or audio
 * was never unlocked, and returns whether it played.
 */
export type SoundName = "credit" | "reward" | "tick" | "arrival";

type Voice = {
  /** Hz; `to` glides there over the voice's length. */
  f: number;
  to?: number;
  /** Seconds from the start of the sound, and how long the voice lasts. */
  at: number;
  dur: number;
  /** Peak gain. Voices that start together must add up to ≤ 0.18. */
  peak: number;
  /** Seconds to the peak (default 5ms). */
  attack?: number;
  type?: OscillatorType;
  /** Detune in cents (a shimmer partial). */
  cents?: number;
};

const note = (f: number, at: number, dur: number, peak: number): Voice => ({ f, at, dur, peak });
const shimmer = (v: Voice): Voice => ({ ...v, peak: 0.04, cents: 9, type: "triangle" });
const ARPEGGIO = [1046.5, 1318.51, 1567.98].map((f, i) => note(f, i * 0.12, 0.18, 0.12));

export const SOUNDS: Readonly<Record<SoundName, readonly Voice[]>> = {
  // E5 → B5, a fifth up, 180ms.
  credit: [note(659.25, 0, 0.09, 0.16), note(987.77, 0.09, 0.09, 0.16)],
  // C6, E6, G6 with a slightly detuned partial on each, 420ms.
  reward: [...ARPEGGIO, ...ARPEGGIO.map(shimmer)],
  tick: [note(1200, 0, 0.04, 0.1)],
  // A very soft swell, low to high, 300ms.
  arrival: [{ f: 196, to: 392, at: 0, dur: 0.3, peak: 0.07, attack: 0.12 }],
};

// Events that count as a user gesture for audio. Not pointerdown/touchstart: a touch only activates when
// it ends, so a context resumed on touch-down stays suspended on iOS.
const GESTURES = ["pointerup", "touchend", "click", "keydown"] as const;
const SILENT = 0.0001; // exponential ramps can't reach 0
/** A sound asked for while the context wakes is dropped if the wake takes longer than this. */
const LATE_MS = 500;

let ctx: AudioContext | null = null;
/** The new context's switch to the default output while it runs (`build`); nothing plays before it lands. */
let routing: Promise<void> | null = null;
/** A switch was refused once: build the plain way from then on. */
let plainOnly = false;
let armed = false;
/** Settles when a `resume()` asked for inside a gesture has finished (either way). */
let waking: Promise<void> | null = null;

/** Keys that are not a user gesture for audio (HTML user activation leaves them out). */
const NOT_A_GESTURE = new Set(["Escape", "Shift", "Control", "Alt", "Meta"]);

/** Tests only: jsdom can't dispatch a trusted event; `buildNow` builds the context inside the gesture. */
let test = { trustSynthetic: false, buildNow: false };
/** A build is waiting for an idle moment (one at a time, however many taps). */
let building = false;
/** Inside the unlocking tap's own task: a sound asked for now builds the context at once (it is wanted now). */
let tapping = false;
/** Longest a build waits for running animations to end. */
const BUILD_WAIT_MS = 10_000;

/** Moments on screen that hold the first build (`holdSoundBuild`), and when the latest one started. */
let holds = 0;
let heldSince = 0;
/** Bumped by `resetSoundForTest`: a release kept from before a reset must not count against a newer hold. */
let generation = 0;

/**
 * A signature moment is on screen: the first AudioContext (195–470 ms cold) waits until every hold is released,
 * still capped by `BUILD_WAIT_MS` (counted from the tap, or from the latest hold when that started later). Needed
 * because a moment has gaps with no finite animation running (a timer between its steps), where an idle callback
 * found it "not busy" and built mid-moment (celebrations @perf 97 ms, 10 Dec). Returns the release; calling it
 * again, or after `resetSoundForTest`, does nothing.
 */
export function holdSoundBuild(): () => void {
  holds += 1;
  heldSince = Date.now(); // a moment starting late gets the whole cap (P4-06)
  let held = true;
  const mine = generation;
  return () => {
    if (!held || mine !== generation) return;
    held = false;
    holds = Math.max(0, holds - 1);
  };
}

/**
 * A moment holds the build, a finite animation is playing (a moment's pour or flip) or particles are falling
 * (`data-fx-live`, fx.ts); endless loops (rays, glints) don't count.
 */
const busy = (): boolean =>
  holds > 0 ||
  document.documentElement.hasAttribute("data-fx-live") ||
  (typeof document.getAnimations === "function" &&
    document
      .getAnimations()
      .some(
        (a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity,
      ));

function unlock(event: Event): void {
  // Only a real gesture can unlock audio; an event the page dispatched itself (a script's `el.click()`) builds
  // nothing (C-86).
  if (!event.isTrusted && !test.trustSynthetic) return;
  if ("key" in event && NOT_A_GESTURE.has(String(event.key))) return;
  if (!readSoundPreference()) return; // keep listening: the toggle's own tap unlocks later
  if (ctx || test.buildNow) {
    wake();
    return;
  }
  tapping = true;
  window.setTimeout(() => {
    tapping = false;
  }, 0);
  // The first AudioContext costs 195–470 ms cold in every engine (the audio service starting). Not inside the
  // tap, where it would delay what the tap starts: at the next idle moment with no finite animation playing (at
  // most 10 s later), which the tap's sticky activation allows (Chromium, Firefox). Without
  // requestIdleCallback (WebKit) on the very next task, which keeps WebKit's gesture.
  if (building) return;
  building = true;
  const since = Date.now();
  const build = (): void => {
    if (busy() && Date.now() - Math.max(since, holds > 0 ? heldSince : 0) < BUILD_WAIT_MS) {
      window.setTimeout(later, 250);
      return;
    }
    building = false;
    wake();
  };
  const later = (): void => {
    window.requestIdleCallback(build);
  };
  if (typeof window.requestIdleCallback === "function") later();
  else
    window.setTimeout(() => {
      building = false;
      wake(); // no waiting on animations: a chain of timers could lose the gesture
    }, 0);
}

type SinkSwitch = AudioContext & { setSinkId(id: string): Promise<void> };

/**
 * A new context. Chromium opens the audio output device inside `new AudioContext()`: one main-thread task of
 * ~160 ms at 4× CPU (195–470 ms cold, KI-74), which landed as soon as a shop page's pour ended after the first
 * tap of a visit (fix-qa-1212 Customer 2, "a small frame lag entering a shop"). Where `setSinkId` exists, the
 * context is built with no output device (1 ms) and switched to the default one by the promise, off the main
 * thread; it counts as woken only when that has landed. A refused switch closes it, and every later build is
 * the plain constructor (as WebKit and Firefox, which have no `setSinkId`, always do).
 */
function build(): AudioContext {
  if (plainOnly || !("setSinkId" in AudioContext.prototype)) return new AudioContext();
  const audio = new AudioContext({ sinkId: { type: "none" } } as AudioContextOptions) as SinkSwitch;
  const mine: Promise<void> = audio.setSinkId("").then(
    () => {
      if (routing === mine) routing = null;
    },
    () => {
      if (routing === mine) routing = null;
      plainOnly = true;
      audio.close().catch(() => undefined);
      // No output device to switch to (CI's runners): a plain context now, on the tap's sticky activation, so
      // the tap still sounds; it pays the old cost on such a machine only.
      if (ctx === audio) {
        try {
          ctx = new AudioContext();
        } catch {
          ctx = null; // audio blocked: the next gesture tries again
        }
      }
    },
  );
  routing = mine;
  return audio;
}

/** Builds the context if needed and asks it to run; stays armed until it really runs. */
function wake(): void {
  try {
    const audio = (ctx ??= build());
    if (audio.state === "running" && !routing) {
      disarm();
      return;
    }
    // Stay armed until it really runs: a refused resume is tried again on the next gesture. After the output
    // switch, `ctx` may be the plain context that replaced a refused one: that is the one resumed and judged.
    const settle = (): void => {
      if (waking === mine) waking = null; // a later gesture may have started a newer one
      if (ctx?.state === "running" && !routing) disarm();
    };
    const resume = (): Promise<void> => (ctx ?? audio).resume();
    const mine: Promise<void> = (routing ? routing.then(resume) : resume()).then(settle, settle);
    waking = mine;
  } catch {
    // Audio blocked: stay silent, try again on the next gesture.
  }
}

function disarm(): void {
  armed = false;
  for (const type of GESTURES) window.removeEventListener(type, unlock, true);
}

/** Start waiting for a user gesture to unlock audio. Safe to call more than once. */
export function armSound(): void {
  if (armed || typeof window === "undefined" || typeof AudioContext === "undefined") return;
  armed = true;
  for (const type of GESTURES) {
    window.addEventListener(type, unlock, { capture: true, passive: true });
  }
}

function schedule(audio: AudioContext, name: SoundName): void {
  const t0 = audio.currentTime;
  for (const v of SOUNDS[name]) {
    const start = t0 + v.at;
    const end = start + v.dur;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = v.type ?? "sine";
    osc.frequency.setValueAtTime(v.f, start);
    if (v.to) osc.frequency.exponentialRampToValueAtTime(v.to, end);
    if (v.cents) osc.detune.value = v.cents;
    gain.gain.setValueAtTime(SILENT, start);
    gain.gain.linearRampToValueAtTime(v.peak, start + (v.attack ?? 0.005));
    gain.gain.exponentialRampToValueAtTime(SILENT, end);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(start);
    osc.stop(end);
  }
}

/**
 * Plays a sound now. Nothing is ever scheduled on a suspended context (it would all sound at once, late,
 * when the context next starts). Returns false when it stays silent; true when it plays now, or will as
 * soon as the context finishes waking inside the tap that unlocked it.
 */
export function play(name: SoundName): boolean {
  if (!ctx && tapping && readSoundPreference()) {
    building = false; // the idle build finds the context there and only resumes it
    wake();
  }
  const audio = ctx;
  if (!audio || !readSoundPreference() || document.hidden) return false;
  if (audio.state === "running" && !routing) {
    schedule(audio, name);
    return true;
  }
  armSound(); // suspended (never woken, or put to sleep in the background): the next gesture resumes it
  if (!waking) return false;
  // Asked inside the unlocking tap itself: sound as soon as the context wakes, or not at all.
  const asked = Date.now();
  void waking.then(() => {
    const fresh = Date.now() - asked < LATE_MS;
    const live = ctx; // the plain context that replaced a refused switch, if it came to that
    if (fresh && live?.state === "running" && !routing && readSoundPreference())
      schedule(live, name);
  });
  return true;
}

/** Tests only: see `test` above. */
export function soundTestMode(mode: { trustSynthetic: boolean; buildNow: boolean }): void {
  test = mode;
}

/** Test helper: forget the context and listeners. */
export function resetSoundForTest(): void {
  if (typeof window !== "undefined") disarm();
  ctx = null;
  routing = null;
  plainOnly = false;
  waking = null;
  building = false;
  tapping = false;
  holds = 0;
  heldSince = 0;
  generation += 1;
}
