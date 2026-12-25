/**
 * Procedural Web Audio synthesizer for crisp weapon audio, footsteps, hitmarkers, and coastal ambience.
 */
class GameAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuffer = null;
    this.ambienceNode = null;
    this.stepAccum = 0;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();

    // Shared white noise buffer for gunshots, impacts, surf
    const len = this.ctx.sampleRate * 1.5;
    this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    this.startOceanAmbience();
  }

  setMuted(m) {
    this.muted = m;
    if (this.ambienceGain) {
      this.ambienceGain.gain.setTargetAtTime(m ? 0 : 0.025, this.ctx.currentTime, 0.15);
    }
  }

  startOceanAmbience() {
    if (!this.ctx || !this.noiseBuffer || this.ambienceNode) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;

    const gain = this.ctx.createGain();
    gain.gain.value = this.muted ? 0 : 0.022;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start();
    this.ambienceNode = src;
    this.ambienceGain = gain;
  }

  playShot(weaponId, distance = 0) {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const vol = Math.max(0.03, 1 - distance / 95) * 0.24;
    if (vol <= 0.035) return;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    const noiseGain = this.ctx.createGain();

    let dur = 0.13;
    let freq = 1400;
    let pitch = 180;

    if (weaponId === 'sniper' || weaponId === 'aegis') {
      dur = 0.38; freq = 950; pitch = 95;
    } else if (weaponId === 'striker12') {
      dur = 0.29; freq = 680; pitch = 80;
    } else if (weaponId === 'sol47' || weaponId === 'scarx') {
      dur = 0.17; freq = 1200; pitch = 145;
    } else if (weaponId === 'vektor') {
      dur = 0.095; freq = 2000; pitch = 210;
    }

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + dur);
    filter.Q.value = 0.9;

    noiseGain.gain.setValueAtTime(vol, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + dur * 0.85);
    oscGain.gain.setValueAtTime(vol * 0.7, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + dur * 0.85);

    src.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.ctx.destination);
    src.start(now);
    src.stop(now + dur + 0.02);

    osc.connect(oscGain);
    oscGain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + dur);
  }

  playHitmarker(headshot = false) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = headshot ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(headshot ? 1680 : 980, now);
    osc.frequency.exponentialRampToValueAtTime(headshot ? 2180 : 420, now + (headshot ? 0.11 : 0.055));
    g.gain.setValueAtTime(headshot ? 0.16 : 0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (headshot ? 0.12 : 0.06));
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  playFootstep(surface = 'asphalt', sprinting = false) {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = surface === 'asphalt' ? 420 : surface === 'sand' ? 780 : 320;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(sprinting ? 0.048 : 0.028, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.ctx.destination);
    src.start(now);
    src.stop(now + 0.085);
  }

  playPickup(kind = 'common') {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = kind === 'legendary' ? [523, 659, 784, 1046] : [523, 740];
    notes.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      g.gain.setValueAtTime(0.09, now + idx * 0.065);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.065 + 0.18);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now + idx * 0.065);
      osc.stop(now + idx * 0.065 + 0.2);
    });
  }

  playReload() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    [320, 480].forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = f;
      g.gain.setValueAtTime(0.05, now + idx * 0.12);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.06);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.07);
    });
  }

  playVictory() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    [440, 554, 659, 880].forEach((f, i) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = f;
      g.gain.setValueAtTime(0.11, now + i * 0.14);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.55);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.58);
    });
  }

  playZoneAlert() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.linearRampToValueAtTime(220, now + 0.35);
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.4);
  }
}

export const gameAudio = new GameAudio();
