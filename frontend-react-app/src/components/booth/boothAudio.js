// Web Audio API synthesizer for authentic EVM hardware feedback tones

let audioCtx = null;

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(frequency, durationMs, type = 'square', gainLevel = 0.08, delaySec = 0) {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime + delaySec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(frequency, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainLevel, now + 0.01);
  gain.gain.setValueAtTime(gainLevel, now + Math.max(0.02, durationMs / 1000 - 0.02));
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + durationMs / 1000 + 0.01);
}

export function playUnlockBeep(muted) {
  if (muted) return;
  playTone(1850, 90, 'sine', 0.09);
}

export function playCandidateBeep(muted) {
  if (muted) return;
  playTone(2200, 110, 'square', 0.06);
}

export function playConfirmVoteBeep(muted) {
  if (muted) return;
  // Classic ~1.2s EVM confirmation beep
  playTone(2400, 1150, 'square', 0.07);
}

export function playErrorBeep(muted) {
  if (muted) return;
  playTone(550, 160, 'sawtooth', 0.07, 0);
  playTone(420, 220, 'sawtooth', 0.07, 0.2);
}
