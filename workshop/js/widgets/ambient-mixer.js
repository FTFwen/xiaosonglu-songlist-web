/**
 * workshop/js/widgets/ambient-mixer.js
 * Suite 3: 自然白噪音混音台 — 4 轨触感声景 + 总音量 + 独奏/静音
 * - 默认静音；仅在首次用户点击/交互时延迟创建 AudioContext
 * - 4 轨纯 Web Audio 程序化声景（松林微风 / 窗外细雨 / 夜间林息 / 黑胶底噪）
 * - 3 套快捷预设、400ms linearRampToValueAtTime 平滑包络
 * - 总音量滑块（setMasterVolume）+ 一键总静音；音轨名按钮单击静音/恢复、Alt+单击或双击独奏
 * - 播歌自动闪避 35%（* 0.65）、静音或全零时 AudioContext.suspend()（0% 空闲 CPU）
 * - 跨标签 AUDIO_CLAIM 单活协调 + 导出 ambientMixer 供顶栏全局静音胶囊联动
 */

import { store, TAB_ID, safeGetStorage, safeSetStorage } from '#core/store';
import { audioHub } from '#core/audio-hub';
import { announceStatus, showToast } from '#core/dialog-utils';

const PREFS_KEY = 'xsl_ambient_prefs_v2';
const RAMP_SEC = 0.4;
const DUCK_MULTIPLIER = 0.65; // 35% attenuation when audioHub plays

const SVG_NS = 'http://www.w3.org/2000/svg';
const TRACK_SVG_PATHS = Object.freeze({
  wind: 'M3 8h11a3 3 0 1 0-3-3m-8 7h15a3 3 0 1 1-3 3M3 16h8a2.5 2.5 0 1 1-2.5 2.5',
  rain: 'M7 14a4 4 0 0 1-.4-7.98A5.2 5.2 0 0 1 16.8 6a3.5 3.5 0 0 1 .7 6.95H7zm1.5 3l-1 3m4.5-3l-1 3m4.5-3l-1 3',
  night: 'M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z',
  vinyl: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 6.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z',
});

const SPEAKER_ON_PATH =
  'M11 5L6 9H3v6h3l5 4V5zm4.54 3.46a5 5 0 0 1 0 7.07m2.83-9.9a9 9 0 0 1 0 12.73';
const SPEAKER_MUTE_PATH = 'M11 5L6 9H3v6h3l5 4V5zm5 4l5 6m0-6l-5 6';

function createIconSvg(pathD, extraClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `icon-svg ${extraClass}`.trim());
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathD);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function createTrackIconSvg(trackId) {
  return createIconSvg(TRACK_SVG_PATHS[trackId] || TRACK_SVG_PATHS.wind, 'ambient-track-icon');
}

export const AMBIENT_TRACKS = [
  { id: 'wind', name: '松林微风', icon: '🍃', desc: '粉红噪声与缓变林风带通' },
  { id: 'rain', name: '窗外细雨', icon: '🌧️', desc: '柔焦雨幕与微滴包络' },
  { id: 'night', name: '夜间林息', icon: '🌙', desc: '温润低通和鸣与夜风' },
  { id: 'vinyl', name: '黑胶底噪', icon: '💿', desc: '温暖模拟底噪与轻微噼啪' },
];

export const AMBIENT_PRESETS = [
  {
    id: 'forest-rain',
    name: '林间细雨',
    tracks: { wind: 0.45, rain: 0.7, night: 0.15, vinyl: 0 },
  },
  {
    id: 'midnight-study',
    name: '深夜书房',
    tracks: { wind: 0.15, rain: 0.25, night: 0.45, vinyl: 0.55 },
  },
  {
    id: 'morning-breeze',
    name: '晨风松林',
    tracks: { wind: 0.65, rain: 0, night: 0.2, vinyl: 0.2 },
  },
];

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function loadPrefs() {
  const defaults = {
    presetId: 'forest-rain',
    masterVolume: 0.72,
    autoDucking: true,
    tracks: { wind: 0.45, rain: 0.7, night: 0.15, vinyl: 0 },
  };
  try {
    const raw = safeGetStorage(PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    const tracks = { ...defaults.tracks };
    if (parsed.tracks && typeof parsed.tracks === 'object') {
      for (const t of AMBIENT_TRACKS) {
        if (t.id in parsed.tracks) tracks[t.id] = clamp01(parsed.tracks[t.id]);
      }
    }
    return {
      presetId: typeof parsed.presetId === 'string' ? parsed.presetId : null,
      masterVolume: 'masterVolume' in parsed ? clamp01(parsed.masterVolume) : defaults.masterVolume,
      autoDucking: typeof parsed.autoDucking === 'boolean' ? parsed.autoDucking : true,
      tracks,
    };
  } catch {
    return defaults;
  }
}

function savePrefs(state) {
  try {
    // Never persist isPlaying/unmuted! Fresh tabs MUST always start muted.
    safeSetStorage(
      PREFS_KEY,
      JSON.stringify({
        presetId: state.presetId,
        masterVolume: state.masterVolume,
        autoDucking: state.autoDucking,
        tracks: state.tracks,
      })
    );
  } catch {
    // Ignore storage failure
  }
}

function rampParam(param, targetValue, ctx, durationSec = RAMP_SEC) {
  const now = ctx.currentTime;
  const target = Math.max(0, Number(targetValue) || 0);
  try {
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    param.linearRampToValueAtTime(target, now + Math.max(0.02, durationSec));
  } catch {
    param.value = target;
  }
}

function createPinkNoiseBuffer(ctx, durationSec = 5) {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
      b6 = white * 0.115926;
    }
    // Smooth loop crossfade (last 0.15s blended with start)
    const fade = Math.min(Math.floor(ctx.sampleRate * 0.15), length >> 2);
    for (let i = 0; i < fade; i += 1) {
      const k = i / fade;
      data[length - fade + i] = data[length - fade + i] * (1 - k) + data[i] * k;
    }
  }
  return buffer;
}

function createRainDropletBuffer(ctx, durationSec = 6) {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const sr = ctx.sampleRate;

  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    // Soft white/pink rain bed
    let prev = 0;
    for (let i = 0; i < length; i += 1) {
      const w = Math.random() * 2 - 1;
      prev = prev * 0.72 + w * 0.28;
      data[i] = prev * 0.18;
    }
    // Overlay ~95 gentle droplet envelopes with short resonant decay
    const dropCount = 95;
    for (let d = 0; d < dropCount; d += 1) {
      const start = Math.floor(Math.random() * (length - Math.floor(sr * 0.05)));
      const dropLen = Math.floor(sr * (0.012 + Math.random() * 0.025));
      const freq = 900 + Math.random() * 2200;
      const amp = 0.035 + Math.random() * 0.065;
      for (let j = 0; j < dropLen && start + j < length; j += 1) {
        const t = j / sr;
        const env = Math.exp(-t * 140) * Math.sin((j / dropLen) * Math.PI);
        data[start + j] += Math.sin(2 * Math.PI * freq * t) * env * amp;
      }
    }
    // Crossfade loop seam
    const fade = Math.min(Math.floor(sr * 0.12), length >> 2);
    for (let i = 0; i < fade; i += 1) {
      const k = i / fade;
      data[length - fade + i] = data[length - fade + i] * (1 - k) + data[i] * k;
    }
  }
  return buffer;
}

function createVinylCrackleBuffer(ctx, durationSec = 5) {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const sr = ctx.sampleRate;

  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i += 1) {
      // Warm surface noise floor
      const n = Math.random() * 2 - 1;
      lp = lp * 0.88 + n * 0.12;
      let sample = lp * 0.075;
      // Sparse delicate vinyl dust crackles
      const r = Math.random();
      if (r < 0.00028) {
        sample += (Math.random() * 2 - 1) * (0.14 + Math.random() * 0.16);
      } else if (r < 0.00095) {
        sample += (Math.random() * 2 - 1) * 0.045;
      }
      data[i] = sample;
    }
    // Softly smooth crackle tails across 3 samples for warmth
    for (let i = 2; i < length; i += 1) {
      data[i] = data[i] * 0.65 + data[i - 1] * 0.25 + data[i - 2] * 0.1;
    }
    const fade = Math.min(Math.floor(sr * 0.1), length >> 2);
    for (let i = 0; i < fade; i += 1) {
      const k = i / fade;
      data[length - fade + i] = data[length - fade + i] * (1 - k) + data[i] * k;
    }
  }
  return buffer;
}

class AmbientMixerController {
  constructor() {
    const prefs = loadPrefs();
    this.state = {
      muted: true, // Always muted by default
      presetId: prefs.presetId,
      masterVolume: prefs.masterVolume,
      autoDucking: prefs.autoDucking,
      ducked: false,
      tracks: { ...prefs.tracks },
    };
    this.lastNonZeroTracks = {
      wind: prefs.tracks.wind > 0.05 ? prefs.tracks.wind : 0.45,
      rain: prefs.tracks.rain > 0.05 ? prefs.tracks.rain : 0.65,
      night: prefs.tracks.night > 0.05 ? prefs.tracks.night : 0.4,
      vinyl: prefs.tracks.vinyl > 0.05 ? prefs.tracks.vinyl : 0.45,
    };
    this.lastNonZeroMaster = prefs.masterVolume > 0.05 ? prefs.masterVolume : 0.72;
    this.preSoloTracks = null;

    this.audioCtx = null;
    this.masterGain = null;
    this.duckGain = null;
    this.trackGains = {};
    this.suspendTimer = null;
    this.sleepEndAtEpochMs = null;
    this.sleepDurationMin = 0;
    this.sleepFading = false;
    this.sleepTickTimer = null;
    this.listeners = new Set();
    this.startedByPomodoro = false;

    // Bind audioHub auto-ducking & cross-tab AUDIO_CLAIM once
    this._setupIntegrations();
  }

  _setupIntegrations() {
    if (audioHub && typeof audioHub.subscribe === 'function') {
      audioHub.subscribe((audioState) => {
        const playing = Boolean(audioState && audioState.isPlaying);
        this._updateDucking(playing);
      });
    }
    if (audioHub && typeof audioHub.onDuckingChange === 'function') {
      audioHub.onDuckingChange((playing) => {
        this._updateDucking(Boolean(playing));
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('xsl-audio-stop-all', () => {
        if (this.isActive()) {
          this.mute(200);
        }
      });
    }

    if (store && typeof store.onBusMessage === 'function') {
      store.onBusMessage((msg) => {
        if (!msg || msg.type !== 'AUDIO_CLAIM' || msg.tabId === TAB_ID) return;
        if (this.isActive()) {
          this.mute(250);
        }
      });
    }
  }

  _hasAnyNonZeroTrack() {
    return AMBIENT_TRACKS.some((t) => (this.state.tracks[t.id] || 0) > 0.001);
  }

  _getSoloTrackId() {
    if (!this.isActive()) return null;
    const activeTracks = AMBIENT_TRACKS.filter((t) => (this.state.tracks[t.id] || 0) > 0.001);
    return activeTracks.length === 1 ? activeTracks[0].id : null;
  }

  _clearSleepTimer() {
    if (this.sleepTickTimer !== null) {
      window.clearInterval(this.sleepTickTimer);
      this.sleepTickTimer = null;
    }
    this.sleepEndAtEpochMs = null;
    this.sleepDurationMin = 0;
    this.sleepFading = false;
  }

  _tickSleepTimer() {
    if (!this.sleepEndAtEpochMs) {
      this._clearSleepTimer();
      return;
    }
    const remainingMs = this.sleepEndAtEpochMs - Date.now();
    if (remainingMs <= 0) {
      this._clearSleepTimer();
      this.mute(300);
      showToast('白噪音定时已到，已轻柔淡出静音 🌙');
      announceStatus('白噪音定时关闭已完成');
      return;
    }
    // Smooth Web Audio gain fade-out during the final 10 seconds
    if (remainingMs <= 10_000 && !this.sleepFading) {
      this.sleepFading = true;
      if (this.audioCtx && this.masterGain && this.isActive()) {
        rampParam(this.masterGain.gain, 0, this.audioCtx, Math.max(1, remainingMs / 1000));
      }
    }
    this._emit();
  }

  setSleepTimer(minutes) {
    const mins = Math.round(Number(minutes) || 0);
    if (mins <= 0 || mins === this.sleepDurationMin) {
      const wasActive = Boolean(this.sleepEndAtEpochMs);
      const wasFading = this.sleepFading;
      this._clearSleepTimer();
      if (wasFading && this.isActive()) {
        this._applyAudioState(400);
      }
      this._emit();
      if (wasActive) {
        announceStatus('已取消白噪音睡眠定时');
      }
      return;
    }

    this._clearSleepTimer();
    if (!this.isActive()) {
      this.unmute();
    }
    this.sleepDurationMin = mins;
    this.sleepEndAtEpochMs = Date.now() + mins * 60_000;
    this.sleepFading = false;
    this.sleepTickTimer = window.setInterval(() => this._tickSleepTimer(), 1000);
    this._emit();
    showToast(`已设 ${mins} 分钟后淡出静音 🌙`);
    announceStatus(`白噪音将在 ${mins} 分钟后淡出静音`);
  }

  isActive() {
    return !this.state.muted && this.state.masterVolume > 0.001 && this._hasAnyNonZeroTrack();
  }

  getState() {
    const sleepRemainingMs = this.sleepEndAtEpochMs
      ? Math.max(0, this.sleepEndAtEpochMs - Date.now())
      : 0;
    return {
      ...this.state,
      active: this.isActive(),
      soloTrackId: this._getSoloTrackId(),
      sleepDurationMin: this.sleepDurationMin,
      sleepRemainingMs,
      tracks: { ...this.state.tracks },
    };
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    this.listeners.add(fn);
    try {
      fn(this.getState());
    } catch {
      // Ignore subscriber errors
    }
    return () => this.listeners.delete(fn);
  }

  _emit() {
    const snapshot = this.getState();
    if (typeof window !== 'undefined') {
      window.__xslAmbientActive = snapshot.active;
      window.__xslAmbientPlaying = snapshot.active;
      window.dispatchEvent(new CustomEvent('xsl-ambient-state', { detail: snapshot }));
    }
    for (const fn of this.listeners) {
      try {
        fn(snapshot);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  _syncDuckingFromHub() {
    try {
      const hs = audioHub?.getState?.();
      this.state.ducked = Boolean(hs && hs.isPlaying);
    } catch {
      // Ignore
    }
  }

  _ensureGraph() {
    if (this.audioCtx) return true;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    const ctx = new AudioCtx();
    this.audioCtx = ctx;

    // Master chain: tracks -> duckGain -> masterGain -> destination
    const duckGain = ctx.createGain();
    duckGain.gain.value = this.state.ducked && this.state.autoDucking ? DUCK_MULTIPLIER : 1.0;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0; // Start from 0 and ramp cleanly

    duckGain.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.duckGain = duckGain;
    this.masterGain = masterGain;

    // 1. Track: wind (松林微风 — Pink Noise + LFO bandpass)
    {
      const src = ctx.createBufferSource();
      src.buffer = createPinkNoiseBuffer(ctx, 5);
      src.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 420;
      bp.Q.value = 1.1;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1450;

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.11;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 180;
      lfo.connect(lfoGain);
      lfoGain.connect(bp.frequency);

      const gain = ctx.createGain();
      gain.gain.value = this.state.tracks.wind * 0.95;

      src.connect(bp);
      bp.connect(lp);
      lp.connect(gain);
      gain.connect(duckGain);

      src.start();
      lfo.start();
      this.trackGains.wind = gain;
    }

    // 2. Track: rain (窗外细雨 — Filtered noise + droplet envelope buffer)
    {
      const src = ctx.createBufferSource();
      src.buffer = createRainDropletBuffer(ctx, 6);
      src.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1750;
      bp.Q.value = 0.55;

      const shelf = ctx.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = 3400;
      shelf.gain.value = -5;

      const gain = ctx.createGain();
      gain.gain.value = this.state.tracks.rain * 0.78;

      src.connect(bp);
      bp.connect(shelf);
      shelf.connect(gain);
      gain.connect(duckGain);

      src.start();
      this.trackGains.rain = gain;
    }

    // 3. Track: night (夜间林息 — Warm lowpass harmonic hum + slow breathing LFO)
    {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 310;
      lp.Q.value = 0.7;

      const breathGain = ctx.createGain();
      breathGain.gain.value = 0.75;

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.07;
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = 0.2;
      lfo.connect(lfoDepth);
      lfoDepth.connect(breathGain.gain);

      const freqs = [110, 164.81, 220];
      const amps = [0.055, 0.032, 0.022];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? 'sine' : 'triangle';
        osc.frequency.value = f;
        const og = ctx.createGain();
        og.gain.value = amps[idx];
        osc.connect(og);
        og.connect(lp);
        osc.start();
      });

      const gain = ctx.createGain();
      gain.gain.value = this.state.tracks.night * 0.85;

      lp.connect(breathGain);
      breathGain.connect(gain);
      gain.connect(duckGain);
      lfo.start();
      this.trackGains.night = gain;
    }

    // 4. Track: vinyl (黑胶底噪 — Subtle crackle & analog warmth)
    {
      const src = ctx.createBufferSource();
      src.buffer = createVinylCrackleBuffer(ctx, 5);
      src.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 240;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 4200;

      const gain = ctx.createGain();
      gain.gain.value = this.state.tracks.vinyl * 0.72;

      src.connect(hp);
      hp.connect(lp);
      lp.connect(gain);
      gain.connect(duckGain);

      src.start();
      this.trackGains.vinyl = gain;
    }

    return true;
  }

  _clearSuspendTimer() {
    if (this.suspendTimer !== null) {
      window.clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
  }

  _scheduleSuspend(delayMs) {
    this._clearSuspendTimer();
    this.suspendTimer = window.setTimeout(() => {
      this.suspendTimer = null;
      if (!this.isActive() && this.audioCtx && this.audioCtx.state === 'running') {
        this.audioCtx.suspend().catch(() => {});
      }
    }, delayMs);
  }

  _applyAudioState(rampMs = 400) {
    const rampSec = Math.max(0.05, rampMs / 1000);
    const shouldPlay = this.isActive();

    if (shouldPlay) {
      if (!this._ensureGraph()) return;
      this._clearSuspendTimer();
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      const scaleMap = { wind: 0.95, rain: 0.78, night: 0.85, vinyl: 0.72 };
      for (const t of AMBIENT_TRACKS) {
        const node = this.trackGains[t.id];
        if (node) {
          rampParam(node.gain, this.state.tracks[t.id] * scaleMap[t.id], this.audioCtx, rampSec);
        }
      }
      const duckTarget = this.state.ducked && this.state.autoDucking ? DUCK_MULTIPLIER : 1.0;
      rampParam(this.duckGain.gain, duckTarget, this.audioCtx, rampSec);
      rampParam(this.masterGain.gain, this.state.masterVolume, this.audioCtx, rampSec);
    } else if (this.audioCtx && this.masterGain) {
      rampParam(this.masterGain.gain, 0, this.audioCtx, rampSec);
      this._scheduleSuspend(Math.round(rampSec * 1000) + 40);
    }
  }

  _updateDucking(isRadioPlaying) {
    const nextDucked = Boolean(isRadioPlaying);
    if (this.state.ducked === nextDucked) return;
    this.state.ducked = nextDucked;
    if (this.audioCtx && this.duckGain && this.isActive()) {
      const target = this.state.ducked && this.state.autoDucking ? DUCK_MULTIPLIER : 1.0;
      rampParam(this.duckGain.gain, target, this.audioCtx, RAMP_SEC);
    }
    this._emit();
  }

  unmute() {
    if (!this._hasAnyNonZeroTrack()) {
      // Restore default forest-rain mix if all tracks were 0
      this.state.presetId = 'forest-rain';
      this.state.tracks = { ...AMBIENT_PRESETS[0].tracks };
    }
    if (this.state.masterVolume <= 0.001) {
      this.state.masterVolume = this.lastNonZeroMaster || 0.72;
    }
    this.state.muted = false;
    this._syncDuckingFromHub();
    if (store && typeof store.notifyAudioClaim === 'function') {
      store.notifyAudioClaim();
    }
    this._applyAudioState(400);
    savePrefs(this.state);
    this._emit();
  }

  mute(fadeMs = 400) {
    this.startedByPomodoro = false;
    this._clearSleepTimer();
    if (this.state.muted && (!this.audioCtx || this.audioCtx.state === 'suspended')) {
      this._emit();
      return;
    }
    this.state.muted = true;
    this._applyAudioState(fadeMs);
    this._emit();
  }

  toggleMute() {
    if (this.isActive()) {
      this.mute(400);
      announceStatus('自然白噪音已静音');
    } else {
      this.unmute();
      announceStatus('自然白噪音已开启');
    }
  }

  setTrack(trackId, level, { clearSoloSnapshot = true } = {}) {
    if (!(trackId in this.state.tracks)) return;
    const clamped = clamp01(level);
    if (clamped > 0.05) {
      this.lastNonZeroTracks[trackId] = clamped;
    }
    this.state.tracks[trackId] = clamped;
    this.state.presetId = null;
    if (clearSoloSnapshot) {
      this.preSoloTracks = null;
    }

    if (clamped > 0.001) {
      if (this.state.masterVolume <= 0.001) {
        this.state.masterVolume = this.lastNonZeroMaster || 0.72;
      }
      if (this.state.muted) {
        this.state.muted = false;
        this._syncDuckingFromHub();
        if (store && typeof store.notifyAudioClaim === 'function') {
          store.notifyAudioClaim();
        }
      }
    } else if (!this._hasAnyNonZeroTrack()) {
      this.state.muted = true;
      this._clearSleepTimer();
    }

    this._applyAudioState(400);
    savePrefs(this.state);
    this._emit();
  }

  toggleTrackMute(trackId) {
    const track = AMBIENT_TRACKS.find((t) => t.id === trackId);
    if (!track) return;
    const cur = this.state.tracks[trackId] || 0;
    const keepSoloSnapshot = Boolean(
      this.preSoloTracks &&
      (this._getSoloTrackId() === trackId || !this._hasAnyNonZeroTrack())
    );
    if (!keepSoloSnapshot) {
      this.preSoloTracks = null;
    }

    if (this.isActive() && cur > 0.001) {
      this.lastNonZeroTracks[trackId] = cur;
      this.setTrack(trackId, 0, { clearSoloSnapshot: !keepSoloSnapshot });
      announceStatus(`${track.name}已静音`);
    } else if (!this.isActive() && cur > 0.001) {
      this.unmute();
      announceStatus(`${track.name}已开启`);
    } else {
      const restored = this.lastNonZeroTracks[trackId] > 0.05 ? this.lastNonZeroTracks[trackId] : 0.55;
      this.setTrack(trackId, restored, { clearSoloSnapshot: !keepSoloSnapshot });
      announceStatus(`${track.name}已恢复`);
    }
  }

  soloTrack(trackId) {
    const track = AMBIENT_TRACKS.find((t) => t.id === trackId);
    if (!track) return;

    const alreadySolo = this._getSoloTrackId() === trackId;
    if (alreadySolo && this.preSoloTracks) {
      this.state.tracks = { ...this.preSoloTracks };
      this.preSoloTracks = null;
      this.state.presetId = null;
      this._applyAudioState(400);
      savePrefs(this.state);
      this._emit();
      announceStatus(`已取消${track.name}独奏，恢复混音`);
      return;
    }

    const snapshot = { ...this.state.tracks };
    if ((snapshot[trackId] || 0) <= 0.001 && this.lastNonZeroTracks[trackId] > 0.05) {
      snapshot[trackId] = this.lastNonZeroTracks[trackId];
    }
    const hasOtherActive = AMBIENT_TRACKS.some((t) => t.id !== trackId && (snapshot[t.id] || 0) > 0.001);
    if (hasOtherActive) {
      this.preSoloTracks = snapshot;
    }

    const targetLevel =
      (this.state.tracks[trackId] || 0) > 0.05
        ? this.state.tracks[trackId]
        : this.lastNonZeroTracks[trackId] > 0.05
          ? this.lastNonZeroTracks[trackId]
          : 0.65;

    for (const t of AMBIENT_TRACKS) {
      if (t.id === trackId) {
        this.state.tracks[t.id] = targetLevel;
        this.lastNonZeroTracks[t.id] = targetLevel;
      } else {
        if ((this.state.tracks[t.id] || 0) > 0.05) {
          this.lastNonZeroTracks[t.id] = this.state.tracks[t.id];
        }
        this.state.tracks[t.id] = 0;
      }
    }

    if (this.state.masterVolume <= 0.001) {
      this.state.masterVolume = this.lastNonZeroMaster || 0.72;
    }
    this.state.presetId = null;
    this.state.muted = false;
    this._syncDuckingFromHub();
    if (store && typeof store.notifyAudioClaim === 'function') {
      store.notifyAudioClaim();
    }
    this._applyAudioState(400);
    savePrefs(this.state);
    this._emit();
    announceStatus(`已独奏：${track.name}`);
  }

  applyPreset(presetId) {
    const preset = AMBIENT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.preSoloTracks = null;
    this.state.presetId = preset.id;
    this.state.tracks = { ...preset.tracks };
    for (const t of AMBIENT_TRACKS) {
      if ((preset.tracks[t.id] || 0) > 0.05) {
        this.lastNonZeroTracks[t.id] = preset.tracks[t.id];
      }
    }
    if (this.state.masterVolume <= 0.001) {
      this.state.masterVolume = this.lastNonZeroMaster || 0.72;
    }
    this.state.muted = false;
    this._syncDuckingFromHub();
    if (store && typeof store.notifyAudioClaim === 'function') {
      store.notifyAudioClaim();
    }
    this._applyAudioState(400);
    savePrefs(this.state);
    this._emit();
    announceStatus(`已切换白噪音预设：${preset.name}`);
  }

  setMasterVolume(level) {
    const clamped = clamp01(level);
    this.state.masterVolume = clamped;
    if (clamped <= 0.001) {
      this.state.muted = true;
      this._clearSleepTimer();
    } else {
      this.lastNonZeroMaster = clamped;
      if (this.state.muted) {
        if (!this._hasAnyNonZeroTrack()) {
          this.state.presetId = 'forest-rain';
          this.state.tracks = { ...AMBIENT_PRESETS[0].tracks };
        }
        this.state.muted = false;
        this._syncDuckingFromHub();
        if (store && typeof store.notifyAudioClaim === 'function') {
          store.notifyAudioClaim();
        }
      }
    }
    this._applyAudioState(400);
    savePrefs(this.state);
    this._emit();
  }

  setAutoDucking(enabled) {
    this.state.autoDucking = Boolean(enabled);
    if (this.audioCtx && this.duckGain && this.isActive()) {
      const target = this.state.ducked && this.state.autoDucking ? DUCK_MULTIPLIER : 1.0;
      rampParam(this.duckGain.gain, target, this.audioCtx, RAMP_SEC);
    }
    savePrefs(this.state);
    this._emit();
  }

  startFromPomodoro() {
    if (!this.isActive()) {
      this.startedByPomodoro = true;
      this.unmute();
    }
  }

  stopFromPomodoro() {
    if (this.startedByPomodoro) {
      this.startedByPomodoro = false;
      this.mute(400);
    }
  }
}

export const ambientMixer = new AmbientMixerController();

const SLEEP_PRESETS = Object.freeze([15, 30, 60]);

function formatSleepCountdown(ms) {
  const totalSec = Math.ceil(Math.max(0, ms) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function mount(containerEl, ctx = {}) {
  const widgetUid = ctx.widgetId || 'ambient-w';
  let destroyed = false;

  const root = document.createElement('section');
  root.className = 'widget-ambient w-ambient';
  root.setAttribute('aria-label', '自然白噪音混音台');

  // Header
  const header = document.createElement('header');
  header.className = 'widget-header ambient-header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'widget-title-group';

  const playingDot = document.createElement('span');
  playingDot.className = 'ambient-playing-dot';
  playingDot.setAttribute('aria-hidden', 'true');

  const titleEl = document.createElement('h2');
  titleEl.className = 'widget-title';
  titleEl.textContent = '林间声景';

  titleGroup.append(playingDot, titleEl);

  const headerRight = document.createElement('div');
  headerRight.className = 'ambient-header-actions';

  const duckBadge = document.createElement('span');
  duckBadge.className = 'ambient-duck-badge btn-nowrap hide-when-narrow';
  duckBadge.textContent = '播歌已压低';
  duckBadge.title = '播歌时已自动压低 35%';
  duckBadge.hidden = true;

  const sleepCountdownBadge = document.createElement('span');
  sleepCountdownBadge.className = 'ambient-sleep-badge btn-nowrap tabular-nums';
  sleepCountdownBadge.hidden = true;

  const powerBtn = document.createElement('button');
  powerBtn.type = 'button';
  powerBtn.className = 'ambient-power-btn btn-nowrap';
  powerBtn.addEventListener('click', () => {
    ambientMixer.toggleMute();
  });

  headerRight.append(duckBadge, sleepCountdownBadge, powerBtn);
  header.append(titleGroup, headerRight);

  // 3 Preset pills
  const presetsRow = document.createElement('div');
  presetsRow.className = 'ambient-presets compact-priority';
  presetsRow.setAttribute('role', 'group');
  presetsRow.setAttribute('aria-label', '白噪音预设场景');

  const presetButtons = new Map();
  for (const preset of AMBIENT_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ambient-preset-btn btn-nowrap';
    btn.textContent = preset.name;
    btn.dataset.presetId = preset.id;
    btn.addEventListener('click', () => {
      const s = ambientMixer.getState();
      if (s.active && s.presetId === preset.id) {
        ambientMixer.mute(400);
      } else {
        ambientMixer.applyPreset(preset.id);
      }
    });
    presetButtons.set(preset.id, btn);
    presetsRow.append(btn);
  }

  // Master volume row (aligned with track slider grid)
  const masterRow = document.createElement('div');
  masterRow.className = 'ambient-master-row';

  const masterMuteBtn = document.createElement('button');
  masterMuteBtn.type = 'button';
  masterMuteBtn.className = 'ambient-master-mute-btn btn-nowrap';
  masterMuteBtn.title = '静音 / 开启总输出';

  const masterIconWrap = document.createElement('span');
  masterIconWrap.className = 'ambient-master-icon-wrap';
  masterIconWrap.setAttribute('aria-hidden', 'true');
  const speakerOnSvg = createIconSvg(SPEAKER_ON_PATH, 'ambient-master-icon');
  const speakerMuteSvg = createIconSvg(SPEAKER_MUTE_PATH, 'ambient-master-icon');
  masterIconWrap.append(speakerMuteSvg);

  const masterLabelText = document.createElement('span');
  masterLabelText.className = 'ambient-master-label';
  masterLabelText.textContent = '总音量';

  masterMuteBtn.append(masterIconWrap, masterLabelText);
  masterMuteBtn.addEventListener('click', () => {
    ambientMixer.toggleMute();
  });

  const masterSlider = document.createElement('input');
  masterSlider.type = 'range';
  masterSlider.id = `${widgetUid}-master-vol`;
  masterSlider.className = 'ambient-master-slider';
  masterSlider.min = '0';
  masterSlider.max = '100';
  masterSlider.step = '1';
  masterSlider.setAttribute('aria-label', '白噪音总音量');

  const masterValSpan = document.createElement('span');
  masterValSpan.className = 'ambient-master-val tabular-nums';

  masterSlider.addEventListener('input', () => {
    const pct = Number(masterSlider.value);
    masterSlider.style.setProperty('--vol-pct', `${pct}%`);
    masterValSpan.textContent = `${pct}%`;
    ambientMixer.setMasterVolume(pct / 100);
  });

  masterRow.append(masterMuteBtn, masterSlider, masterValSpan);

  // 4 Track sliders with clean mute button + dedicated S (Solo) pill + subtle wave dot
  const tracksWrap = document.createElement('div');
  tracksWrap.className = 'ambient-tracks grid-widget-scroll';

  const trackControls = new Map();
  for (const track of AMBIENT_TRACKS) {
    const row = document.createElement('div');
    row.className = 'ambient-track-row';
    row.dataset.trackId = track.id;

    const inputId = `${widgetUid}-track-${track.id}`;
    const labelBtn = document.createElement('button');
    labelBtn.type = 'button';
    labelBtn.className = 'ambient-track-label btn-nowrap';
    labelBtn.title = `${track.name}：点击静音或恢复`;
    labelBtn.setAttribute('aria-label', `${track.name}，点击静音或恢复`);

    const waveDot = document.createElement('span');
    waveDot.className = 'ambient-wave-dot';
    waveDot.setAttribute('aria-hidden', 'true');

    const nameSpan = document.createElement('span');
    nameSpan.className = 'ambient-track-name';
    nameSpan.textContent = track.name;
    labelBtn.append(createTrackIconSvg(track.id), nameSpan, waveDot);

    // Single click toggles track mute cleanly (no conflicting dblclick!)
    labelBtn.addEventListener('click', () => {
      ambientMixer.toggleTrackMute(track.id);
    });

    const soloBtn = document.createElement('button');
    soloBtn.type = 'button';
    soloBtn.className = 'ambient-solo-btn btn-nowrap';
    soloBtn.textContent = 'S';
    soloBtn.title = `独奏 ${track.name}`;
    soloBtn.setAttribute('aria-label', `独奏 ${track.name}`);
    soloBtn.setAttribute('aria-pressed', 'false');
    soloBtn.addEventListener('click', () => {
      ambientMixer.soloTrack(track.id);
    });

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.id = inputId;
    slider.className = 'ambient-track-slider';
    slider.min = '0';
    slider.max = '100';
    slider.step = '1';
    slider.setAttribute('aria-label', `${track.name}音量`);

    const valSpan = document.createElement('span');
    valSpan.className = 'ambient-track-val tabular-nums';

    slider.addEventListener('input', () => {
      const pct = Number(slider.value);
      slider.style.setProperty('--vol-pct', `${pct}%`);
      valSpan.textContent = `${pct}%`;
      ambientMixer.setTrack(track.id, pct / 100);
    });

    row.append(labelBtn, soloBtn, slider, valSpan);
    tracksWrap.append(row);
    trackControls.set(track.id, { row, labelBtn, soloBtn, slider, valSpan });
  }

  // Footer: Sleep timer pills (15/30/60m) + Auto-ducking checkbox
  const footer = document.createElement('div');
  footer.className = 'ambient-footer hide-when-compact';

  const sleepGroup = document.createElement('div');
  sleepGroup.className = 'ambient-sleep-group';
  sleepGroup.setAttribute('role', 'group');
  sleepGroup.setAttribute('aria-label', '定时淡出关闭');

  const sleepLabel = document.createElement('span');
  sleepLabel.className = 'ambient-sleep-label btn-nowrap';
  sleepLabel.textContent = '定时';
  sleepGroup.append(sleepLabel);

  const sleepBtns = new Map();
  for (const mins of SLEEP_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ambient-sleep-btn btn-nowrap tabular-nums';
    btn.textContent = `${mins}m`;
    btn.dataset.minutes = String(mins);
    btn.title = `${mins} 分钟后淡出静音`;
    btn.setAttribute('aria-label', `${mins} 分钟睡眠定时`);
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => {
      ambientMixer.setSleepTimer(mins);
    });
    sleepBtns.set(mins, btn);
    sleepGroup.append(btn);
  }

  const duckId = `${widgetUid}-duck`;
  const duckLabel = document.createElement('label');
  duckLabel.htmlFor = duckId;
  duckLabel.className = 'ambient-duck-toggle';

  const duckCheckbox = document.createElement('input');
  duckCheckbox.type = 'checkbox';
  duckCheckbox.id = duckId;
  duckCheckbox.addEventListener('change', () => {
    ambientMixer.setAutoDucking(duckCheckbox.checked);
    ctx.setViewPrefs?.({ autoDuck: duckCheckbox.checked });
  });

  const duckText = document.createElement('span');
  duckText.textContent = '播歌压低';
  duckLabel.title = '播歌时自动压低 35%';

  duckLabel.append(duckCheckbox, duckText);
  footer.append(sleepGroup, duckLabel);

  root.append(header, presetsRow, masterRow, tracksWrap, footer);
  containerEl.replaceChildren(root);

  let lastIconMuted = true;

  function render(s) {
    if (destroyed) return;
    root.classList.toggle('is-active', s.active);
    playingDot.classList.toggle('is-active', s.active);

    powerBtn.textContent = s.active ? '静音' : '开启';
    powerBtn.classList.toggle('is-active', s.active);
    powerBtn.setAttribute('aria-pressed', s.active ? 'true' : 'false');
    powerBtn.setAttribute('aria-label', s.active ? '静音自然白噪音' : '开启自然白噪音');

    duckBadge.hidden = !(s.active && s.ducked && s.autoDucking);
    duckCheckbox.checked = s.autoDucking;

    const hasSleep = s.sleepRemainingMs > 0;
    sleepCountdownBadge.hidden = !hasSleep;
    if (hasSleep) {
      sleepCountdownBadge.textContent = `🌙 ${formatSleepCountdown(s.sleepRemainingMs)}`;
      sleepCountdownBadge.title = `剩余 ${formatSleepCountdown(s.sleepRemainingMs)} 后淡出静音`;
    }
    for (const [mins, btn] of sleepBtns) {
      const isSelected = hasSleep && s.sleepDurationMin === mins;
      btn.classList.toggle('is-active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    }

    // Master volume sync
    const masterPct = Math.round((s.masterVolume || 0) * 100);
    const isMasterMuted = !s.active;
    masterRow.classList.toggle('is-muted', isMasterMuted);
    masterMuteBtn.classList.toggle('is-muted', isMasterMuted);
    masterMuteBtn.classList.toggle('is-active', s.active);
    masterMuteBtn.setAttribute('aria-pressed', s.active ? 'true' : 'false');
    masterMuteBtn.setAttribute('aria-label', s.active ? '静音总音量' : '开启总音量');
    if (lastIconMuted !== isMasterMuted) {
      lastIconMuted = isMasterMuted;
      masterIconWrap.replaceChildren(isMasterMuted ? speakerMuteSvg : speakerOnSvg);
    }
    if (document.activeElement !== masterSlider) {
      masterSlider.value = String(masterPct);
    }
    masterSlider.style.setProperty('--vol-pct', `${masterPct}%`);
    masterValSpan.textContent = `${masterPct}%`;

    for (const [pid, btn] of presetButtons) {
      const isCurrent = s.active && s.presetId === pid;
      btn.classList.toggle('is-active', isCurrent);
      btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
    }

    for (const track of AMBIENT_TRACKS) {
      const ctrl = trackControls.get(track.id);
      if (!ctrl) continue;
      const level = s.tracks[track.id] || 0;
      const pct = Math.round(level * 100);
      const isTrackActive = s.active && level > 0.001;
      const isSolo = s.soloTrackId === track.id;

      ctrl.row.classList.toggle('is-active', isTrackActive);
      ctrl.row.classList.toggle('is-solo', isSolo);
      ctrl.labelBtn.classList.toggle('is-active', isTrackActive);
      ctrl.labelBtn.classList.toggle('is-solo', isSolo);
      ctrl.labelBtn.setAttribute('aria-pressed', isTrackActive ? 'true' : 'false');
      ctrl.soloBtn.classList.toggle('is-solo', isSolo);
      ctrl.soloBtn.setAttribute('aria-pressed', isSolo ? 'true' : 'false');
      ctrl.soloBtn.title = isSolo ? `取消独奏 ${track.name}` : `独奏 ${track.name}`;

      if (document.activeElement !== ctrl.slider) {
        ctrl.slider.value = String(pct);
      }
      ctrl.slider.style.setProperty('--vol-pct', `${pct}%`);
      ctrl.valSpan.textContent = `${pct}%`;
    }
  }

  const unsubscribe = ambientMixer.subscribe(render);

  return {
    update() {
      render(ambientMixer.getState());
    },
    destroy() {
      destroyed = true;
      unsubscribe();
      containerEl.replaceChildren();
    },
  };
}
