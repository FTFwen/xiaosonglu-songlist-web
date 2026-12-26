// djxsl/js/voice-easter.js
// 复用主站按钮墙（/api/data + /api/audio/<id>）的小松绿语音彩蛋触发器 (v2：防并发双播 + 可随时 stop)

const BUTTONS_LS_KEY = 'xsl:buttons:data';

const EVENT_KEYWORDS = Object.freeze({
  perfect: /天才|厉害|好棒|完美|无敌|牛|可以|棒|太强|夸|爱你|耶|哇/,
  record: /厉害|好棒|突破|第一|最高|牛|夸|开心|耶|冲|太强/,
  combo: /连击|帅|棒|哇|厉害|稳|继续|冲/,
  clear: /辛苦|完成|结束|不错|好听|棒|开心|谢谢|bye|拜拜/,
  start: /开始|来了|冲|准备|嗨|你好|早上好|晚上好|加油/,
});

function pickRandom(arr) {
  if (!Array.isArray(arr) || !arr.length) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

export class VoiceEasterController {
  constructor({ apiBase = '/api', cooldownMs = 3500 } = {}) {
    this.apiBase = apiBase;
    this.cooldownMs = cooldownMs;
    this.buttons = [];
    this.loaded = false;
    this.loadingPromise = null;
    this.lastPlayedAt = 0;
    this._audio = null;
    this._reqSeq = 0;
  }

  async init() {
    if (this.loaded) return this.buttons.length;
    if (this.loadingPromise) return this.loadingPromise;
    this.loadingPromise = (async () => {
      let list = [];
      try {
        const res = await fetch(`${this.apiBase}/data`, { cache: 'default' });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.buttons)) list = data.buttons;
        }
      } catch {}
      if (!list.length) {
        try {
          const raw = localStorage.getItem(BUTTONS_LS_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed?.buttons)) list = parsed.buttons;
          }
        } catch {}
      }
      this.buttons = list.filter((b) => b && b.id && typeof b.name === 'string');
      this.loaded = true;
      return this.buttons.length;
    })();
    return this.loadingPromise;
  }

  _pickButton(eventType) {
    if (!this.buttons.length) return null;
    const re = EVENT_KEYWORDS[eventType];
    if (re) {
      const matched = this.buttons.filter((b) => re.test(b.name));
      if (matched.length) return pickRandom(matched);
    }
    return pickRandom(this.buttons);
  }

  stop() {
    this._reqSeq += 1;
    if (this._audio) {
      try {
        this._audio.pause();
        this._audio.src = '';
      } catch {}
      this._audio = null;
    }
  }

  async trigger(eventType = 'clear', { volume = 0.72, force = false, onCaption = null } = {}) {
    const now = Date.now();
    if (!force && now - this.lastPlayedAt < this.cooldownMs) return null;
    const prevPlayedAt = this.lastPlayedAt;
    // 在 await init() 之前同步占位冷却并记录请求代际，杜绝并发双播与切屏偷播
    this.lastPlayedAt = now;
    const seq = ++this._reqSeq;

    await this.init();
    if (seq !== this._reqSeq) return null;

    const btn = this._pickButton(eventType);
    if (!btn) {
      this.lastPlayedAt = prevPlayedAt;
      return null;
    }

    const caption = `「${btn.name}」`;
    if (typeof onCaption === 'function') {
      try { onCaption(caption, btn); } catch {}
    }
    try {
      if (typeof Audio !== 'function') return btn;
      if (this._audio) {
        try {
          this._audio.pause();
          this._audio.src = '';
        } catch {}
      }
      const audio = new Audio(`${this.apiBase}/audio/${encodeURIComponent(btn.id)}`);
      audio.volume = Math.max(0, Math.min(1, Number(volume) || 0.72));
      audio.preload = 'auto';
      this._audio = audio;
      audio.play().catch(() => {});
    } catch {}
    return btn;
  }

  async preview(opts = {}) {
    return this.trigger('perfect', { ...opts, force: true });
  }
}
