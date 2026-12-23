// djxsl/js/hitsound-packs.js
// 6 套参考主流音游手感的零延迟 Web Audio 合成打击音效包 + 主题自动联动 (v1)

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const HITSOUND_PACKS = Object.freeze([
  Object.freeze({
    id: 'auto',
    name: '跟随当前机台主题',
    ref: '自动切换',
    desc: '随 6 套 PC 机台主题自动匹配最契合的打击音色。',
  }),
  Object.freeze({
    id: 'forest-crisp',
    name: '森系清脆 · Crisp Wood',
    ref: '默认 · Deemo 风格',
    desc: '短促温润木质泛音 + 轻量瞬态点击，长时间打歌不刺耳。',
  }),
  Object.freeze({
    id: 'pjsk-flick',
    name: '星光亮脆 · Bright Chime',
    ref: 'Project SEKAI / Cytus',
    desc: '清亮高频打击头 + 晶透铃音尾韵，适合高速流行与连打。',
  }),
  Object.freeze({
    id: 'osu-drum',
    name: '鼓组重拍 · Taiko Drum',
    ref: 'osu!mania / Taiko',
    desc: '扎实咚咚鼓体 + 清脆边鼓（Rimshot）侧轨区分，节奏感极强。',
  }),
  Object.freeze({
    id: 'arcade-micro',
    name: '街机微动 · Micro Switch',
    ref: 'IIDX / EZ2ON',
    desc: '拟真街机弹簧微动咔哒声，干脆利落零拖泥带水。',
  }),
  Object.freeze({
    id: 'piano-felt',
    name: '钢琴毛毡 · Felt Hammer',
    ref: 'Deemo 钢琴厅',
    desc: '柔和琴槌叩击 + 温暖和弦泛音，还原音乐厅质感。',
  }),
  Object.freeze({
    id: 'cyber-pulse',
    name: '电音脉冲 · Cyber Pulse',
    ref: 'DJMAX / Arcaea',
    desc: '紧致合成器电子瞬态与方波金属边，高燃电音绝配。',
  }),
]);

const THEME_TO_PACK = Object.freeze({
  'viridis-forest': 'forest-crisp',
  'tablet-academy': 'pjsk-flick',
  'cyber-respect': 'cyber-pulse',
  'piano-concert': 'piano-felt',
  'arcade-bms': 'arcade-micro',
  'pure-focus': 'pjsk-flick',
});

export function resolveHitsoundPackId(packId, playThemeId = 'viridis-forest') {
  const id = String(packId || 'auto').trim();
  if (id === 'auto') {
    return THEME_TO_PACK[playThemeId] || 'forest-crisp';
  }
  return HITSOUND_PACKS.some((p) => p.id === id) ? id : 'forest-crisp';
}

export class HitsoundSynth {
  constructor(getAudioCtx) {
    this._getAudioCtx = typeof getAudioCtx === 'function' ? getAudioCtx : () => getAudioCtx;
    this._noiseBuffer = null;
    this._noiseCtx = null;
  }

  _ctx() {
    const ctx = this._getAudioCtx();
    return ctx && typeof ctx.createOscillator === 'function' ? ctx : null;
  }

  _ensureNoiseBuffer(ctx) {
    if (!ctx || typeof ctx.createBuffer !== 'function') return null;
    if (this._noiseBuffer && this._noiseCtx === ctx) return this._noiseBuffer;
    const sr = ctx.sampleRate || 44100;
    const len = Math.floor(sr * 0.06);
    const buf = ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.012));
    }
    this._noiseBuffer = buf;
    this._noiseCtx = ctx;
    return buf;
  }

  _noiseBurst(ctx, now, freq, q, peakGain, dur) {
    const buf = this._ensureNoiseBuffer(ctx);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(q, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.001, peakGain), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(ctx.destination);
    src.start(now);
    src.stop(now + dur + 0.01);
  }

  _tone(ctx, now, type, f0, f1, peakGain, dur, delay = 0) {
    const t0 = now + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t0);
    if (f1 && f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    }
    g.gain.setValueAtTime(Math.max(0.001, peakGain), t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.012);
  }

  playTap(packId = 'forest-crisp', isSide = false, volume = 0.7) {
    const ctx = this._ctx();
    const vol = Number.isFinite(Number(volume)) ? clamp(Number(volume), 0, 1) : 0.7;
    if (!ctx || vol <= 0.001) return;
    const pack = resolveHitsoundPackId(packId);
    const now = ctx.currentTime;
    try {
      if (pack === 'pjsk-flick') {
        this._noiseBurst(ctx, now, isSide ? 4200 : 5400, 2.2, (isSide ? 0.22 : 0.16) * vol, isSide ? 0.032 : 0.018);
        this._tone(ctx, now, 'sine', isSide ? 1180 : 960, isSide ? 460 : 320, (isSide ? 0.16 : 0.13) * vol, 0.05);
        this._tone(ctx, now, 'triangle', isSide ? 1760 : 1480, isSide ? 1320 : 1120, 0.06 * vol, 0.042);
      } else if (pack === 'osu-drum') {
        this._noiseBurst(ctx, now, isSide ? 2600 : 1400, isSide ? 3.2 : 1.4, (isSide ? 0.26 : 0.14) * vol, isSide ? 0.028 : 0.022);
        this._tone(ctx, now, isSide ? 'triangle' : 'sine', isSide ? 520 : 280, isSide ? 185 : 88, (isSide ? 0.20 : 0.26) * vol, isSide ? 0.058 : 0.088);
        if (isSide) {
          this._tone(ctx, now, 'square', 920, 420, 0.05 * vol, 0.03);
        }
      } else if (pack === 'arcade-micro') {
        this._noiseBurst(ctx, now, isSide ? 3200 : 4800, 4.0, (isSide ? 0.26 : 0.22) * vol, 0.012);
        this._noiseBurst(ctx, now, isSide ? 1200 : 1950, 2.4, 0.14 * vol, 0.024);
        this._tone(ctx, now, 'square', isSide ? 380 : 580, isSide ? 140 : 190, 0.075 * vol, 0.028);
      } else if (pack === 'piano-felt') {
        this._noiseBurst(ctx, now, isSide ? 1600 : 2200, 1.5, 0.09 * vol, 0.018);
        this._tone(ctx, now, 'triangle', isSide ? 392 : 523.25, isSide ? 388 : 520, (isSide ? 0.14 : 0.12) * vol, 0.11);
        this._tone(ctx, now, 'sine', isSide ? 784 : 1046.5, isSide ? 780 : 1040, 0.055 * vol, 0.085);
      } else if (pack === 'cyber-pulse') {
        this._noiseBurst(ctx, now, isSide ? 2400 : 3900, 3.0, (isSide ? 0.22 : 0.18) * vol, 0.02);
        this._tone(ctx, now, 'sawtooth', isSide ? 440 : 720, isSide ? 110 : 150, 0.09 * vol, 0.048);
        this._tone(ctx, now, 'sine', isSide ? 220 : 340, 95, 0.16 * vol, 0.056);
      } else {
        // forest-crisp (default)
        this._noiseBurst(ctx, now, isSide ? 1850 : 3400, isSide ? 1.8 : 2.6, (isSide ? 0.24 : 0.19) * vol, isSide ? 0.028 : 0.018);
        this._tone(ctx, now, isSide ? 'triangle' : 'sine', isSide ? 420 : 620, isSide ? 125 : 165, (isSide ? 0.22 : 0.16) * vol, isSide ? 0.08 : 0.055);
        if (isSide) {
          this._tone(ctx, now, 'triangle', 980, 480, 0.09 * vol, 0.05);
        }
      }
    } catch {}
  }

  playCritical(packId = 'forest-crisp', isSide = false, volume = 0.7) {
    const ctx = this._ctx();
    const vol = Number.isFinite(Number(volume)) ? clamp(Number(volume), 0, 1) : 0.7;
    if (!ctx || vol <= 0.001) return;
    this.playTap(packId, isSide, vol);
    try {
      const now = ctx.currentTime;
      const freqs = isSide ? [587.33, 880] : [783.99, 1174.66];
      for (const f of freqs) {
        this._tone(ctx, now, 'triangle', f, f * 1.03, 0.11 * vol, 0.12);
      }
    } catch {}
  }

  playCatch(packId = 'forest-crisp', volume = 0.7) {
    const ctx = this._ctx();
    const vol = Number.isFinite(Number(volume)) ? clamp(Number(volume), 0, 1) : 0.7;
    if (!ctx || vol <= 0.001) return;
    const pack = resolveHitsoundPackId(packId);
    try {
      const now = ctx.currentTime;
      const f0 = pack === 'piano-felt' ? 880 : 980;
      const f1 = pack === 'cyber-pulse' ? 1860 : 1640;
      this._tone(ctx, now, 'sine', f0, f1, 0.11 * vol, 0.055);
    } catch {}
  }

  playHoldEnd(packId = 'forest-crisp', isSide = false, volume = 0.7) {
    const ctx = this._ctx();
    const vol = Number.isFinite(Number(volume)) ? clamp(Number(volume), 0, 1) : 0.7;
    if (!ctx || vol <= 0.001) return;
    try {
      const now = ctx.currentTime;
      const base = isSide ? 660 : 880;
      this._tone(ctx, now, 'sine', base, base * 1.25, 0.075 * vol, 0.065);
    } catch {}
  }

  playFever(packId = 'forest-crisp', volume = 0.7) {
    const ctx = this._ctx();
    const vol = Number.isFinite(Number(volume)) ? clamp(Number(volume), 0, 1) : 0.7;
    if (!ctx || vol <= 0.001) return;
    try {
      const now = ctx.currentTime;
      const chord = resolveHitsoundPackId(packId) === 'cyber-pulse'
        ? [523.25, 659.25, 783.99, 1046.5]
        : [587.33, 739.99, 880, 1174.66];
      chord.forEach((f, idx) => {
        this._tone(ctx, now, 'triangle', f, f * 1.01, 0.065 * vol, 0.24, idx * 0.032);
      });
    } catch {}
  }

  preview(packId = 'forest-crisp', volume = 0.7) {
    const ctx = this._ctx();
    if (!ctx) return;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {});
    }
    this.playTap(packId, false, volume);
    setTimeout(() => this.playTap(packId, false, volume), 150);
    setTimeout(() => this.playTap(packId, true, volume), 300);
    setTimeout(() => this.playCritical(packId, false, volume), 470);
  }
}
