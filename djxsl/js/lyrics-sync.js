// djxsl/js/lyrics-sync.js
// 复用主站已对齐歌词与共享偏移 API 的 DJ.xsl 舞台同步字幕控制器 (v1)

const CREDIT_LINE_RE = /^(?:作词|作曲|编曲|词曲|词|曲|演唱|歌手|制作人?|混音师?|母带|录音师?|监制|和声|吉他|小提琴|钢琴|弦乐|贝斯|鼓|翻译|翻唱|策划|出品人?|版权|词作者|曲作者|作詞|編曲|唄|歌|lyrics?|composer|arranger|vocal|producer|guitar|piano|mixed?\s+by|music(?:\s+by)?)\s*[:：]/i;

export class LyricsSyncController {
  constructor({ baseUrl = '../', sharedOffsetApi = '/api/lyrics/offset' } = {}) {
    this.baseUrl = baseUrl;
    this.sharedOffsetApi = sharedOffsetApi;
    this.lines = [];
    this.timeline = null;
    this.offsetSec = 0;
    this.hasSharedOffset = false;
    this.useLocalAlignment = false;
    this.status = 'idle'; // 'idle' | 'loading' | 'ready' | 'empty' | 'error'
    this.loadedKey = '';
    this.userAdjustSec = 0;
    this._abort = null;
    this._lastIndex = -1;
  }

  adjustOffset(deltaSec) {
    const next = Math.round(((Number(this.userAdjustSec) || 0) + (Number(deltaSec) || 0)) * 10) / 10;
    this.userAdjustSec = Math.max(-120, Math.min(120, next));
    return this.userAdjustSec;
  }

  resetUserAdjust() {
    this.userAdjustSec = 0;
  }

  reset() {
    if (this._abort) {
      try { this._abort.abort(); } catch {}
      this._abort = null;
    }
    this.lines = [];
    this.timeline = null;
    this.offsetSec = 0;
    this.hasSharedOffset = false;
    this.useLocalAlignment = false;
    this.status = 'idle';
    this.loadedKey = '';
    this._lastIndex = -1;
  }

  _keyOf(songId) {
    const id = Number(songId);
    if (!Number.isSafeInteger(id) || id === 0) return '';
    return (id < 0 ? 'derivative-' : 'song-') + Math.abs(id);
  }

  async loadForSong({ songId } = {}) {
    const key = this._keyOf(songId);
    if (!key) {
      this.reset();
      this.status = 'empty';
      return { ok: false, reason: 'invalid_song_id' };
    }
    if (this.loadedKey === key && (this.status === 'ready' || this.status === 'empty')) {
      return { ok: this.status === 'ready', status: this.status };
    }

    this.reset();
    this.loadedKey = key;
    this.status = 'loading';
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    this._abort = ctrl;
    const signal = ctrl?.signal;

    try {
      const trackRes = await fetch(`${this.baseUrl}data/lyrics/tracks/${key}.json`, { signal });
      if (!trackRes.ok) {
        if (this.loadedKey === key) this.status = 'empty';
        return { ok: false, reason: 'no_track' };
      }
      const record = await trackRes.json();
      if (this.loadedKey !== key) return { ok: false, reason: 'superseded' };

      const match = record?.match || {};
      const sourceId = Number(match.sourceId);
      if (
        !['matched', 'candidate', 'candidate_review_required', 'version_review_required'].includes(match.status) ||
        !Number.isSafeInteger(sourceId) || sourceId <= 0
      ) {
        this.status = 'empty';
        return { ok: false, reason: 'no_matched_source' };
      }

      const sourceRes = await fetch(`${this.baseUrl}data/lyrics/sources/${sourceId}.json`, { signal });
      if (!sourceRes.ok) {
        if (this.loadedKey === key) this.status = 'empty';
        return { ok: false, reason: 'no_source' };
      }
      const source = await sourceRes.json();
      if (this.loadedKey !== key) return { ok: false, reason: 'superseded' };

      const rawLines = Array.isArray(source?.lines) ? source.lines : [];
      const sourceLines = rawLines
        .map((line, sourceIndex) => ({
          sourceIndex,
          t: Number(line?.t),
          text: typeof line?.text === 'string' ? line.text.trim() : '',
        }))
        .filter((line) => Number.isFinite(line.t) && line.t >= 0 && line.text && !CREDIT_LINE_RE.test(line.text))
        .sort((a, b) => a.t - b.t);

      if (!sourceLines.length) {
        this.status = 'empty';
        return { ok: false, reason: 'empty_lines' };
      }

      const alignment = record?.alignment || {};
      const liveLines = alignment?.liveSectionAlignment?.lines;
      let parsedLocal = null;
      if (Array.isArray(liveLines) && liveLines.length >= 2) {
        const cleaned = liveLines
          .map((l) => ({
            t: Number(l?.audioStart),
            endT: Number(l?.audioEnd),
            text: typeof l?.sourceText === 'string' ? l.sourceText.trim() : '',
          }))
          .filter((l) => Number.isFinite(l.t) && l.t >= 0 && l.text && !CREDIT_LINE_RE.test(l.text))
          .sort((a, b) => a.t - b.t);
        if (cleaned.length >= 2) parsedLocal = cleaned;
      }

      const proposedTl = alignment?.timeline;
      if (
        proposedTl && typeof proposedTl === 'object' && !Array.isArray(proposedTl) &&
        Number.isFinite(proposedTl.scale) && proposedTl.scale >= 0.97 && proposedTl.scale <= 1.03 &&
        Number.isFinite(proposedTl.interceptSeconds) && Math.abs(proposedTl.interceptSeconds) <= 600
      ) {
        this.timeline = proposedTl;
      }

      if (Number.isFinite(alignment?.offsetSeconds) && Math.abs(alignment.offsetSeconds) <= 600) {
        this.offsetSec = alignment.offsetSeconds;
      }

      // 优先采用源歌词 + 共享偏移；若无共享偏移且存在逐行局部对齐，则用逐行对齐
      this.lines = parsedLocal || sourceLines;
      this.useLocalAlignment = Boolean(parsedLocal);
      this.status = 'ready';

      // 异步读取共享偏移（失败不影响歌词展示）
      fetch(`${this.sharedOffsetApi}?key=${encodeURIComponent(key)}`, { signal, cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (this.loadedKey !== key || !data?.ok || !data.record) return;
          const off = Number(data.record.offsetSeconds);
          if (Number.isFinite(off) && Math.abs(off) <= 600) {
            this.offsetSec = off;
            this.hasSharedOffset = true;
            this.lines = sourceLines;
            this.useLocalAlignment = false;
            this._lastIndex = -1;
          }
        })
        .catch(() => {});

      return { ok: true, count: this.lines.length, status: 'ready' };
    } catch (err) {
      if (err?.name === 'AbortError') return { ok: false, reason: 'aborted' };
      if (this.loadedKey === key) this.status = 'error';
      return { ok: false, reason: 'fetch_error' };
    }
  }

  getActiveLine(songMs) {
    const adjustSec = Number(this.userAdjustSec) || 0;
    if (this.status !== 'ready' || !this.lines.length) {
      return {
        currentText: '',
        nextText: '',
        index: -1,
        progress: 0,
        status: this.status,
        isIntro: false,
        isInterlude: false,
        adjustSec,
      };
    }
    const sec = (Number(songMs) || 0) / 1000 - adjustSec;
    const useLocal = this.useLocalAlignment && !this.hasSharedOffset;
    const scale = (!useLocal && !this.hasSharedOffset && this.timeline) ? this.timeline.scale : 1;
    const delay = useLocal
      ? 0
      : (!this.hasSharedOffset && this.timeline ? this.timeline.interceptSeconds : this.offsetSec);

    const lines = this.lines;
    let lo = 0;
    let hi = lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const start = useLocal ? lines[mid].t : lines[mid].t * scale + delay;
      if (start <= sec) lo = mid + 1;
      else hi = mid;
    }
    const idx = lo - 1;
    this._lastIndex = idx;
    if (idx < 0) {
      return {
        currentText: '',
        nextText: lines[0]?.text || '',
        index: -1,
        progress: 0,
        status: this.status,
        isIntro: true,
        isInterlude: false,
        adjustSec,
      };
    }
    const cur = lines[idx];
    const next = lines[idx + 1] || null;
    const curStart = useLocal ? cur.t : cur.t * scale + delay;
    const nextStart = next ? (useLocal ? next.t : next.t * scale + delay) : (curStart + 4);
    const span = Math.max(0.5, nextStart - curStart);
    const progress = Math.max(0, Math.min(1, (sec - curStart) / span));
    // 离句尾太久（如纯间奏 > 7.5s）则标为间奏并预览下一句
    if (sec - curStart > Math.max(7.5, span + 1.5)) {
      return {
        currentText: '',
        nextText: next?.text || '',
        index: idx,
        progress: 1,
        status: this.status,
        isIntro: false,
        isInterlude: true,
        adjustSec,
      };
    }
    return {
      currentText: cur.text,
      nextText: next?.text || '',
      index: idx,
      progress,
      status: this.status,
      isIntro: false,
      isInterlude: false,
      adjustSec,
    };
  }
}
