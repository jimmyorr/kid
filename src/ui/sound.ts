import type { GameState, Move } from '../engine/types';
import { cueHaptic } from './native';

export type SoundCue = 'card' | 'piece' | 'pass' | 'control' | 'unrest' | 'win' | 'loss';

/** Determines which sound cue best represents a committed move and state transition. */
export function cueForTransition(before: GameState, after: GameState, move: Move, humanIndex: number): SoundCue {
  if (after.end) return after.end.winners.includes(humanIndex) ? 'win' : 'loss';
  if (after.unrest > before.unrest) return 'unrest';
  if (after.showdowns.length > before.showdowns.length) return 'control';
  if (move.kind === 'pass') return 'pass';
  if (move.kind === 'summon') return 'piece';
  return 'card';
}

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
  }
  if (ctx.state !== 'running') {
    void ctx.resume().catch(() => {});
  }
  return ctx;
}

function tone(
  c: AudioContext,
  freq: number,
  dur: number,
  vol: number,
  type: OscillatorType = 'triangle',
  delay = 0,
  endFreq?: number,
) {
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.linearRampToValueAtTime(vol, t0 + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noiseBurst(c: AudioContext, dur: number, vol: number, filterHz: number, type: BiquadFilterType = 'bandpass', delay = 0) {
  const t0 = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = type;
  filter.frequency.setValueAtTime(filterHz, t0);
  const gain = c.createGain();
  gain.gain.setValueAtTime(vol, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(c.destination);
  src.start(t0);
}

/** Synthesizes a subtle, understated tabletop board-game sound cue. */
export function playCue(cue: SoundCue, enabled: boolean) {
  cueHaptic(cue);
  if (!enabled) return;
  const c = getCtx();
  if (!c) return;
  try {
    switch (cue) {
      case 'card':
        // Crisp paper flick + light tap
        noiseBurst(c, 0.045, 0.09, 2400, 'highpass');
        tone(c, 520, 0.04, 0.05, 'triangle', 0.005, 310);
        break;
      case 'piece':
        // Soft wooden token clack
        tone(c, 420, 0.055, 0.09, 'triangle', 0, 190);
        noiseBurst(c, 0.02, 0.06, 1600, 'bandpass');
        break;
      case 'pass':
        // Quiet muted knock
        tone(c, 220, 0.045, 0.05, 'sine', 0, 145);
        break;
      case 'control':
        // Warm tabletop chime (fifth)
        tone(c, 523.25, 0.24, 0.075, 'sine', 0);
        tone(c, 783.99, 0.32, 0.06, 'triangle', 0.065);
        break;
      case 'unrest':
        // Low muted warning drum
        tone(c, 138, 0.22, 0.14, 'sine', 0, 62);
        noiseBurst(c, 0.07, 0.07, 320, 'lowpass');
        break;
      case 'win':
        // Warm major arpeggio
        tone(c, 523.25, 0.26, 0.075, 'triangle', 0);
        tone(c, 659.25, 0.28, 0.075, 'triangle', 0.09);
        tone(c, 783.99, 0.36, 0.08, 'triangle', 0.18);
        tone(c, 1046.5, 0.48, 0.07, 'sine', 0.27);
        break;
      case 'loss':
        // Dignified resolving minor/fifth cadence
        tone(c, 440, 0.28, 0.07, 'sine', 0);
        tone(c, 349.23, 0.34, 0.065, 'sine', 0.12);
        tone(c, 293.66, 0.45, 0.07, 'triangle', 0.24);
        break;
    }
  } catch {
    /* audio playback blocked or unavailable */
  }
}
