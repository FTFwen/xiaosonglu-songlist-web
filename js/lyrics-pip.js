/* Standalone Document Picture-in-Picture lyrics. No player globals required. */
(function (host) {
  'use strict';
  const instances = new WeakMap();
  const LOCAL_ALGORITHM_VERSION = 2;
  const FUZZY_ALGORITHM_VERSION = 3;
  // Keep in sync with the raw bytes of scripts/align_live_lyrics_fuzzy.py.
  const FUZZY_GENERATOR_SHA256 = '98ba3b64ecd9daf42068638451a8981946309ac2f0279a1887b62658b3bd0585';
  const LOCAL_GENERATOR_SHA256 = 'fff290a95d0a509e03d04e76fd625cbd17213443e7a0e7770a9b61355fdde000';
  const NS = 'http://www.w3.org/2000/svg';
  const paths = {
    previous: 'M6 5v14M19 5 8 12l11 7Z',
    next: 'M18 5v14M5 5l11 7-11 7Z',
    play: 'm8 5 11 7-11 7Z',
    pause: 'M8 5v14M16 5v14',
    favorite: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z'
  };
  const credit = /^(?:作词|作曲|编曲|词曲|词|曲|演唱|歌手|制作人?|混音师?|母带|录音师?|监制|和声|吉他|小提琴|钢琴|弦乐|贝斯|鼓|翻译|翻唱|策划|出品人?|版权|词作者|曲作者|作詞|編曲|唄|歌|lyrics?|composer|arranger|vocal|producer|guitar|piano|mixed?\s+by|music(?:\s+by)?)\s*[:：]/i;

  function init(options) {
    const { button, audio } = options || {};
    if (!button || !audio || typeof options.getTrack !== 'function') {
      throw new TypeError('XSLLyricsPip.init requires button, audio and getTrack');
    }
    if (instances.has(button)) instances.get(button)();
    const base = host.document.baseURI;
    const cssURL = new URL('css/lyrics-pip.css?v=3', base).href;
    const sharedURL = new URL('/api/lyrics/offset', base);
    let canonical = null, sharedBase = null, sharedState = '', uploading = false, sharedLoading = false;
    let timeline = null, sharedReadEmpty = false, localAlignment = null, localRendered = false;
    let sourceLines = [];
    let adjustmentRevision = 0, sharedRequest = 0;
    let pip = null, opening = false, generation = 0, controller = null;
    let timer = null, raf = null, ui = null, identity = null, track = null;
    let lines = [], nodes = [], active = -1, alignment = null;
    let adjustment = 0, loadState = '', disposed = false;
    const removers = [];
    const notify = text => {
      if (typeof options.showMessage === 'function') options.showMessage(text);
      else host.console.warn('[Lyrics PiP] ' + text);
    };
    const listen = (target, name, fn, opts) => {
      target.addEventListener(name, fn, opts);
      removers.push(() => target.removeEventListener(name, fn, opts));
    };
    const pressed = value => {
      button.setAttribute('aria-pressed', String(value));
      button.classList.toggle('active', value);
    };
    pressed(false);

    function snapshot() {
      const value = options.getTrack();
      return value && { songId: value.songId, rowKey: value.rowKey, name: value.name,
        artist: value.artist, audioUrl: value.audioUrl };
    }
    function keyOf(value) {
      return JSON.stringify(value ? [value.songId, value.rowKey, value.audioUrl] : null);
    }
    function current(token) {
      if (!pip || pip.closed || generation !== token) return false;
      try { return keyOf(snapshot()) === identity; } catch (_) { return false; }
    }
    function el(tag, cls, text, parent) {
      const node = pip.document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      if (parent) parent.appendChild(node);
      return node;
    }
    function icon(target, name) {
      target.replaceChildren();
      const svg = pip.document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = pip.document.createElementNS(NS, 'path');
      path.setAttribute('d', paths[name]);
      svg.appendChild(path);
      target.appendChild(svg);
    }
    function action(parent, label, callback, iconName) {
      const node = el('button', 'lp-button', undefined, parent);
      node.type = 'button';
      node.setAttribute('aria-label', label);
      node.title = label;
      if (iconName) icon(node, iconName); else node.textContent = label;
      listen(node, 'click', callback);
      return node;
    }
    function invoke(name) {
      try {
        const result = typeof options[name] === 'function' ? options[name]() : undefined;
        Promise.resolve(result).then(() => refresh(), () => notify('操作未完成，请重试'));
      } catch (_) { notify('操作未完成，请重试'); }
      refresh();
    }
    function build() {
      const doc = pip.document;
      doc.documentElement.lang = 'zh-CN';
      doc.title = '小松绿 · 歌词';
      const sheet = doc.createElement('link');
      sheet.rel = 'stylesheet'; sheet.href = cssURL; doc.head.appendChild(sheet);
      doc.body.replaceChildren();
      const main = el('main', 'lyrics-pip', undefined, doc.body);
      const head = el('header', 'lp-header', undefined, main);
      el('div', 'lp-eyebrow', '小松绿 · 随身歌词', head);
      const title = el('h1', 'lp-title', '', head);
      const artist = el('p', 'lp-artist', '', head);
      const state = el('p', 'lp-status', '', head);
      state.setAttribute('role', 'status');
      const timing = el('div', 'lp-timing', undefined, main);
      const upload = action(timing, '上传偏移', uploadOffset);
      upload.classList.add('lp-upload');
      const minus = action(timing, '−0.5 秒', () => adjust(-0.5));
      const offset = el('span', 'lp-offset', '', timing);
      const plus = action(timing, '+0.5 秒', () => adjust(0.5));
      const sharedStatus = el('p', 'lp-shared-status', '', timing);
      sharedStatus.setAttribute('role', 'status');
      const sharedRetry = action(timing, '重读共享偏移', () => readShared(generation));
      sharedRetry.classList.add('lp-shared-retry'); sharedRetry.hidden = true;
      const viewport = el('section', 'lp-viewport', undefined, main);
      viewport.setAttribute('aria-label', '歌词'); viewport.tabIndex = 0;
      const list = el('div', 'lp-lines', undefined, viewport);
      const retry = action(main, '重新加载歌词', () => load(track));
      retry.classList.add('lp-retry'); retry.hidden = true;
      const foot = el('footer', 'lp-footer', undefined, main);
      const previous = action(foot, '上一首', () => invoke('previous'), 'previous');
      const toggle = action(foot, '播放', () => invoke('toggle'), 'play');
      toggle.classList.add('lp-toggle');
      const next = action(foot, '下一首', () => invoke('next'), 'next');
      const favorite = action(foot, '收藏', () => invoke('favorite'), 'favorite');
      const volumeRow = el('label', 'lp-volume-row', undefined, main);
      el('span', '', '音量', volumeRow);
      const volume = el('input', 'lp-volume', undefined, volumeRow);
      volume.type = 'range'; volume.min = '0'; volume.max = '100'; volume.step = '1';
      volume.setAttribute('aria-label', '音量');
      const volumeValue = el('span', 'lp-volume-value', '', volumeRow);
      listen(volume, 'input', () => {
        const value = Number(volume.value) / 100;
        if (!Number.isFinite(value)) return;
        const normalized = Math.max(0, Math.min(1, value));
        if (typeof options.setVolume === 'function') options.setVolume(normalized);
        else audio.volume = normalized;
        if (normalized > 0) audio.muted = false;
        sync();
      });
      ui = { title, artist, state, timing, minus, plus, offset, upload, sharedStatus, sharedRetry, volume, volumeValue,
        viewport, list, retry, previous, toggle, next, favorite, playing: null, liked: null,
        titleText: null, artistText: null, docTitle: null, volumeStr: null, volumeLabel: null };
      listen(doc, 'keydown', event => {
        if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
        if (event.target.closest && event.target.closest('button,input,textarea,select,[contenteditable="true"],a[href]')) return;
        event.preventDefault(); invoke('toggle');
      });
    }
    function adjust(delta) {
      adjustmentRevision++;
      adjustment = Math.round((adjustment + delta) * 1000) / 1000;
      recenter();
    }
    function recenter() {
      if (nodes[active]) nodes[active].classList.remove('is-active');
      active = -1; updateStatus(); sync();
    }
    function validLocalAlignment(value, identity, candidates, sourceSha256, matchStatus) {
      const live = value?.liveSectionAlignment;
      const fuzzy = live?.alignmentAlgorithmVersion === FUZZY_ALGORITHM_VERSION;
      if (value?.status !== 'asr_local_section_candidate' || !live || typeof live !== 'object' || Array.isArray(live) ||
          live.schemaVersion !== 1 || typeof live.method !== 'string' || !live.method.trim() || live.model !== 'whisper-medium' ||
          live.key !== identity.key || live.rowKey !== identity.rowKey || live.audioSha256 !== identity.audioSha256 ||
          live.sourceId !== identity.sourceId || live.humanVerified !== false ||
          (fuzzy ? live.alignmentGeneratorSha256 !== FUZZY_GENERATOR_SHA256 :
            live.alignmentAlgorithmVersion !== LOCAL_ALGORITHM_VERSION || live.alignmentGeneratorSha256 !== LOCAL_GENERATOR_SHA256) ||
          typeof live.evidenceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(live.evidenceSha256) ||
          !Number.isFinite(value.audioDurationSeconds) || value.audioDurationSeconds <= 0 ||
          !Array.isArray(live.lines) || live.lines.length < 2) return null;
      if (fuzzy && (!['matched', 'candidate_review_required'].includes(matchStatus) || value.humanVerified !== false ||
          !sourceSha256 || live.sourceSha256 !== sourceSha256 || !Number.isFinite(live.durationSeconds) ||
          live.durationSeconds <= 0 || Math.abs(live.durationSeconds - value.audioDurationSeconds) > .1)) return null;
      const fields = ['sourceIndex','sourceTime','sourceText','audioStart','audioEnd',
        ...(fuzzy ? ['similarity','kind'] : ['tokenProbabilityMedian'])];
      const bySource = new Map(candidates.map(line => [line.sourceIndex, line])), distinctText = new Set();
      for (let index = 0; index < live.lines.length; index++) {
        const line = live.lines[index];
        if (!line || typeof line !== 'object' || Array.isArray(line) || Object.keys(line).length !== fields.length ||
            !fields.every(field => Object.hasOwn(line, field)) || !Number.isInteger(line.sourceIndex) || line.sourceIndex < 0 ||
            !Number.isFinite(line.sourceTime) || line.sourceTime < 0 || typeof line.sourceText !== 'string' || !line.sourceText.trim() ||
            !Number.isFinite(line.audioStart) || line.audioStart < 0 || !Number.isFinite(line.audioEnd) || line.audioEnd <= line.audioStart ||
            line.audioEnd > value.audioDurationSeconds) return null;
        if (fuzzy) {
          if (line.audioEnd > live.durationSeconds || line.audioEnd - line.audioStart > 20 ||
              (line.kind === 'observed' ? !Number.isFinite(line.similarity) || line.similarity < .55 || line.similarity > 1
                : line.kind !== 'interpolated' || line.similarity !== null)) return null;
        } else if (!Number.isFinite(line.tokenProbabilityMedian) || line.tokenProbabilityMedian < .1 || line.tokenProbabilityMedian > 1) return null;
        const sourceLine = bySource.get(line.sourceIndex);
        if (!sourceLine || sourceLine.t !== line.sourceTime || sourceLine.text !== line.sourceText ||
            (index > 0 && (line.sourceIndex <= live.lines[index - 1].sourceIndex || line.audioStart <= live.lines[index - 1].audioStart))) return null;
        distinctText.add(line.sourceText);
      }
      if (distinctText.size < 2 || !Array.isArray(live.sections) || !live.sections.length) return null;
      const mapped = [];
      for (const section of live.sections) {
        if (!section || typeof section !== 'object' || Array.isArray(section) || Object.keys(section).length !== 1 ||
            !Array.isArray(section.sourceIndices) || !section.sourceIndices.length ||
            section.sourceIndices.some(index => !Number.isInteger(index) || index < 0)) return null;
        for (const sourceIndex of section.sourceIndices) mapped.push(sourceIndex);
      }
      if (mapped.length !== live.lines.length || mapped.some((sourceIndex, index) => sourceIndex !== live.lines[index].sourceIndex)) return null;
      if (fuzzy) {
        let offset = 0;
        for (const { sourceIndices } of live.sections) {
          const section = live.lines.slice(offset, offset + sourceIndices.length);
          const observed = section.filter(line => line.kind === 'observed');
          if (new Set(observed.map(line => line.sourceText)).size < 2) return null;
          for (let i = 0; i < section.length; i++) {
            if (section[i].kind !== 'interpolated') continue;
            const left = section[i - 1];
            let next = i + 1;
            while (section[next]?.kind === 'interpolated') next++;
            const right = section[next];
            if (left?.kind !== 'observed' || right?.kind !== 'observed' || next - i > 2 ||
                right.sourceIndex - left.sourceIndex !== next - i + 1) return null;
            const sourceGap = right.sourceTime - left.sourceTime;
            const ratio = (right.audioStart - left.audioStart) / sourceGap;
            if (!(sourceGap > 0 && sourceGap <= 14 && ratio >= .80 && ratio <= 1.24) ||
                Math.min(left.similarity, right.similarity) < .62) return null;
            for (; i < next; i++) {
              const line = section[i], expected = left.audioStart + (line.sourceTime - left.sourceTime) * ratio;
              if (Math.abs(expected - line.audioStart) > .001 || line.audioStart < left.audioEnd - .1 ||
                  line.audioStart >= right.audioStart - .25 || Math.abs(line.audioEnd - line.audioStart - .05) > .001) return null;
            }
            i--;
          }
          offset += sourceIndices.length;
        }
      }
      return live;
    }
    function localActive() {
      // An explicit, version-checked null is required. A failed/unknown GET never opts into local data.
      return sharedReadEmpty && sharedBase === null && localAlignment !== null;
    }
    function renderTimingLines(force = false) {
      const useLocal = localActive();
      if (!force && useLocal === localRendered) return;
      localRendered = useLocal;
      lines = useLocal ? localAlignment.lines.map(line => ({ ...line, displayText: line.sourceText.trim() })) : sourceLines;
      active = -1; nodes = [];
      if (loadState === 'ready') {
        ui.list.replaceChildren();
        nodes = lines.map(line => el('p', 'lp-line', line.displayText, ui.list));
      }
    }
    function affineTimeline() {
      return sharedReadEmpty && sharedBase === null && !localAlignment ? timeline : null;
    }
    function offsetSeconds() {
      if (localActive()) return adjustment;
      const affine = affineTimeline();
      if (affine) {
        // Flat offset giving the same lyric time at this playback position.
        return ((affine.scale - 1) * audio.currentTime + affine.interceptSeconds + adjustment) / affine.scale;
      }
      return (sharedBase !== null ? sharedBase :
        alignment && Number.isFinite(alignment.offsetSeconds) ? alignment.offsetSeconds : 0) + adjustment;
    }
    function validShared(record) {
      return record && canonical && record.key === canonical.key && record.rowKey === canonical.rowKey &&
        record.audioSha256 === canonical.audioSha256 && record.sourceId === canonical.sourceId &&
        typeof record.offsetSeconds === 'number' && Number.isFinite(record.offsetSeconds) &&
        Math.abs(record.offsetSeconds) <= 600 && typeof record.updatedAt === 'string' &&
        Number.isFinite(Date.parse(record.updatedAt));
    }
    async function sharedJSON(method, signal, body) {
      const url = new URL(sharedURL.href);
      if (method === 'GET') url.searchParams.set('key', canonical.key);
      const requestSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : signal;
      const response = await host.fetch(url.href, { method, signal: requestSignal, cache: 'no-store',
        credentials: 'same-origin', redirect: 'error',
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const result = await response.json();
      if (!result || result.ok !== true || (result.record !== null && !validShared(result.record))) throw new Error('共享偏移版本不匹配');
      return result.record;
    }
    async function readShared(token) {
      if (!current(token) || !canonical || uploading || loadState !== 'ready') return;
      const request = ++sharedRequest, revision = adjustmentRevision;
      sharedLoading = true; sharedState = '正在读取共享偏移…'; updateStatus();
      try {
        const record = await sharedJSON('GET', controller.signal);
        if (!current(token) || request !== sharedRequest) return;
        if (!timeline && !localAlignment && (revision !== adjustmentRevision || adjustmentRevision > 0)) {
          sharedState = '保留当前本地调整 · 重新打开时读取共享偏移';
        } else {
          // Affine/local tracks use the resolved base and keep local tweaks as a delta.
          sharedReadEmpty = record === null;
          sharedBase = record ? record.offsetSeconds : null;
          sharedState = record ? '已应用共享偏移 · ' + new Date(record.updatedAt).toLocaleString('zh-CN')
            : localAlignment ? '暂无适用共享偏移 · 已应用局部逐行时间（机器草稿）'
            : timeline ? '暂无适用共享偏移 · 已应用时间轴校正' : '暂无适用共享偏移 · 调好后可上传';
          if (record || timeline || localAlignment) { renderTimingLines(); recenter(); }
        }
      } catch (error) {
        if (!current(token) || request !== sharedRequest || error.name === 'AbortError') return;
        sharedReadEmpty = false;
        sharedState = '共享偏移读取失败 · 已回退完整歌词与原偏移';
        if (localAlignment || timeline) { renderTimingLines(); recenter(); }
      } finally {
        if (current(token) && request === sharedRequest) { sharedLoading = false; updateStatus(); }
      }
    }
    async function uploadOffset() {
      if (!canonical || uploading || loadState !== 'ready') return;
      const token = generation, total = Math.round(offsetSeconds() * 1000) / 1000, localUpload = localActive();
      if (!Number.isFinite(total) || Math.abs(total) > 600) { notify('偏移需要在 −600 到 +600 秒之间'); return; }
      const sentAdjustment = adjustment;
      const body = { ...canonical, offsetSeconds: total };
      ++sharedRequest; sharedLoading = false; uploading = true;
      sharedState = localUpload ? '正在上传当前全局偏移 · 不覆盖局部时间线…' : '正在上传偏移…'; updateStatus();
      try {
        const record = await sharedJSON('PUT', controller.signal, body);
        if (!current(token)) return;
        if (!record || record.offsetSeconds !== total) throw new Error('保存结果不一致');
        sharedBase = record.offsetSeconds;
        adjustment = Math.round((adjustment - sentAdjustment) * 1000) / 1000;
        sharedState = localUpload ? '上传成功 · 只上传当前全局偏移，不覆盖局部时间线' : '上传成功 · 所有用户将读取此偏移';
        renderTimingLines(); recenter();
      } catch (error) {
        if (!current(token) || error.name === 'AbortError') return;
        sharedState = '上传失败 · 本地调整已保留，请重试';
      } finally {
        if (current(token)) { uploading = false; updateStatus(); }
      }
    }
    function updateStatus() {
      if (!ui) return;
      ui.state.textContent = loadState === 'ready' ? '' : loadState;
      ui.state.hidden = loadState === 'ready';
      ui.timing.hidden = loadState !== 'ready';
      ui.minus.hidden = ui.plus.hidden = ui.offset.hidden = loadState !== 'ready';
      updateTiming();
      ui.upload.title = localActive() ? '只上传当前全局偏移，不覆盖局部时间线'
        : affineTimeline() ? '上传当前播放位置的等效固定偏移' : '上传偏移';
      ui.upload.textContent = uploading ? '上传中…' : '上传偏移';
      ui.sharedStatus.textContent = sharedState;
      ui.sharedRetry.hidden = loadState !== 'ready' || sharedLoading || uploading || !sharedState.includes('读取失败');
    }
    function updateTiming() {
      const total = offsetSeconds();
      const label = (localActive() ? '局部微调 ' : '偏移 ') + total.toFixed(1) + ' 秒';
      if (ui.offset.textContent !== label) ui.offset.textContent = label;
      ui.upload.disabled = loadState !== 'ready' || uploading || !canonical || !Number.isFinite(total) || Math.abs(total) > 600;
    }
    function message(text) { ui.list.replaceChildren(el('p', 'lp-empty', text)); }
    async function json(url, signal) {
      const response = await host.fetch(url, { signal, cache: 'no-cache', credentials: 'same-origin', redirect: 'error' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }
    async function fuzzySource(url, signal) {
      const response = await host.fetch(url, { signal, cache: 'no-cache', credentials: 'same-origin', redirect: 'error' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      if (typeof response.arrayBuffer !== 'function') return { source: await response.json(), sha256: null };
      const bytes = await response.arrayBuffer();
      const source = JSON.parse(new TextDecoder().decode(bytes));
      let sha256 = null;
      try {
        const hash = await host.crypto.subtle.digest('SHA-256', bytes);
        sha256 = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
      } catch (_) { /* Basic source timing remains usable without Web Crypto. */ }
      return { source, sha256 };
    }
    async function verifyAudio(record, selected, signal) {
      if (!record.audio || !/^[a-f0-9]{64}$/i.test(record.audio.sha256 || '')) throw new Error('音频版本信息不完整');
      const expected = new URL(record.audio.url, base), actual = new URL(selected.audioUrl, base);
      if (actual.origin !== expected.origin || actual.pathname !== expected.pathname || actual.username || actual.password) throw new Error('音频路径不匹配');
      const digest = record.audio.sha256.toLowerCase();
      for (const url of [expected, actual]) {
        const versions = url.searchParams.getAll('v');
        if (versions.length > 1) throw new Error('音频版本参数有歧义');
        if (versions.length && (!/^[a-f0-9]{12,64}$/i.test(versions[0]) || !digest.startsWith(versions[0].toLowerCase()))) throw new Error('音频版本不匹配');
      }
      if (!expected.searchParams.has('v') || !actual.searchParams.has('v')) {
        if (!host.crypto || !host.crypto.subtle) throw new Error('无法安全核验音频版本');
        const response = await host.fetch(actual.href, { signal, credentials: 'same-origin', redirect: 'error' });
        if (!response.ok) throw new Error('无法读取音频进行版本核验');
        const bytes = await response.arrayBuffer();
        const hash = await host.crypto.subtle.digest('SHA-256', bytes);
        const hex = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
        if (hex !== digest) throw new Error('实际音频版本不匹配');
      }
    }
    async function load(selected) {
      const token = ++generation;
      if (controller) controller.abort();
      controller = new AbortController();
      const signal = controller.signal;
      lines = []; sourceLines = []; nodes = []; active = -1; adjustment = 0; alignment = null;
      timeline = null; sharedReadEmpty = false; localAlignment = null; localRendered = false;
      canonical = null; sharedBase = null; sharedState = ''; uploading = false; sharedLoading = false;
      adjustmentRevision = 0; ++sharedRequest;
      loadState = selected ? '正在核验歌词与音频版本…' : '未选歌';
      ui.retry.hidden = true;
      message(selected ? '正在载入歌词…' : '先在主页面选一首歌吧'); updateStatus();
      if (!selected) return;
      try {
        const id = selected.songId;
        if (!Number.isSafeInteger(id) || !id || typeof selected.rowKey !== 'string' || !selected.rowKey || typeof selected.audioUrl !== 'string' || !selected.audioUrl) throw new Error('当前歌曲信息不完整');
        const key = (id < 0 ? 'derivative-' : 'song-') + Math.abs(id);
        const record = await json(new URL('data/lyrics/tracks/' + key + '.json', base), signal);
        if (!current(token)) return;
        if (record.songId !== id || record.key !== key || record.rowKey !== selected.rowKey) throw new Error('歌词歌曲身份不匹配');
        await verifyAudio(record, selected, signal);
        if (!current(token)) return;
        const match = record.match || {};
        if (!['matched', 'candidate', 'candidate_review_required', 'version_review_required'].includes(match.status)) {
          loadState = '暂无歌词';
          message(loadState); updateStatus(); return;
        }
        const sourceId = match.sourceId;
        if (!Number.isSafeInteger(sourceId) || sourceId <= 0 || match.sourcePath !== 'sources/' + sourceId + '.json' || match.selected?.id !== sourceId) throw new Error('歌词来源信息不一致');
        // Construct from the validated numeric id; never fetch an arbitrary sourcePath.
        const sourceURL = new URL('data/lyrics/sources/' + sourceId + '.json', base);
        const isFuzzy = record.alignment?.liveSectionAlignment?.alignmentAlgorithmVersion === FUZZY_ALGORITHM_VERSION;
        const { source, sha256: sourceSha256 } = isFuzzy ? await fuzzySource(sourceURL, signal)
          : { source: await json(sourceURL, signal), sha256: null };
        if (!current(token)) return;
        if (source.id !== sourceId || source.track?.id !== sourceId || source.platform !== 'netease' || !Array.isArray(source.lines)) throw new Error('歌词源身份不匹配');
        sourceLines = source.lines.map((line, sourceIndex) => ({ sourceIndex, t: line?.t, text: line?.text,
          displayText: typeof line?.text === 'string' ? line.text.trim() : '' }))
          .filter(line => Number.isFinite(line.t) && line.t >= 0 && typeof line.text === 'string' && line.displayText && !credit.test(line.displayText))
          .sort((a, b) => a.t - b.t);
        lines = sourceLines;
        canonical = { key, rowKey: record.rowKey, audioSha256: record.audio.sha256.toLowerCase(), sourceId };
        alignment = record.alignment || {};
        // A malformed candidate is only an unusable enhancement, never a song-level load failure.
        try { localAlignment = validLocalAlignment(alignment, canonical, sourceLines, sourceSha256, match.status); }
        catch (_) { localAlignment = null; }
        const proposed = alignment.timeline;
        if (proposed && typeof proposed === 'object' && !Array.isArray(proposed) &&
          Number.isFinite(proposed.scale) && proposed.scale >= 0.97 && proposed.scale <= 1.03 &&
          Number.isFinite(proposed.interceptSeconds) && Math.abs(proposed.interceptSeconds) <= 600) {
          timeline = proposed;
        }
        if (!lines.length) { loadState = '暂无可展示歌词'; message('这首歌还没有可展示的歌词'); }
        else {
          loadState = 'ready'; renderTimingLines(true); ui.viewport.scrollTop = 0;
        }
        updateStatus(); sync();
        if (loadState === 'ready') void readShared(token);
      } catch (error) {
        if (!current(token) || error.name === 'AbortError') return;
        loadState = '歌词加载失败 · 可重试';
        message(error.message || '暂时无法读取歌词'); ui.retry.hidden = false; updateStatus();
      }
    }
    function sync() {
      if (!ui || !pip || pip.closed) return;
      const playing = !audio.paused && !audio.ended;
      if (playing) startFrame(); else stopFrame();
      if (playing !== ui.playing) {
        ui.playing = playing; icon(ui.toggle, playing ? 'pause' : 'play');
        ui.toggle.setAttribute('aria-label', playing ? '暂停' : '播放');
        ui.toggle.title = playing ? '暂停' : '播放';
      }
      const liked = typeof options.getFavorite === 'function' ? !!options.getFavorite() : false;
      if (liked !== ui.liked) {
        ui.liked = liked; ui.favorite.classList.toggle('is-favorite', liked);
        ui.favorite.setAttribute('aria-pressed', String(liked));
        ui.favorite.setAttribute('aria-label', liked ? '取消收藏' : '收藏');
      }
      const volume = Math.round(Math.max(0, Math.min(1, Number.isFinite(audio.volume) ? audio.volume : 0.8)) * 100);
      const volumeStr = String(volume);
      if (ui.volumeStr !== volumeStr) { ui.volumeStr = volumeStr; ui.volume.value = volumeStr; }
      const volumeLabel = audio.muted ? '静音' : volume + '%';
      if (ui.volumeLabel !== volumeLabel) { ui.volumeLabel = volumeLabel; ui.volumeValue.textContent = volumeLabel; }
      for (const name of ['previous', 'toggle', 'next', 'favorite']) {
        const disabled = !track || typeof options[name] !== 'function';
        if (ui[name].disabled !== disabled) ui[name].disabled = disabled;
      }
      if (loadState !== 'ready') return;
      const local = localActive(), affine = affineTimeline();
      if (local || affine) updateTiming();
      const scale = affine?.scale ?? 1;
      const delay = local ? adjustment : affine ? affine.interceptSeconds + adjustment : offsetSeconds();
      const time = audio.currentTime;
      let lo = 0, hi = lines.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const start = (local ? lines[mid].audioStart : lines[mid].t * scale) + delay;
        if (start <= time) lo = mid + 1; else hi = mid;
      }
      const index = lo - 1;
      if (index === active) return;
      if (nodes[active]) nodes[active].classList.remove('is-active');
      active = index;
      if (nodes[active]) {
        const node = nodes[active]; node.classList.add('is-active');
        const reduce = pip.matchMedia('(prefers-reduced-motion: reduce)').matches;
        // Both rects live in the same visual space, so this stays correct with a header above the
        // viewport, a viewport border, a scaled window and an existing scroll position. A line's
        // offsetTop is already relative to this positioned viewport, so never subtract it again.
        const nodeRect = node.getBoundingClientRect(), viewportRect = ui.viewport.getBoundingClientRect();
        const offsetInContent = ui.viewport.scrollTop + nodeRect.top - viewportRect.top - (ui.viewport.clientTop || 0);
        const top = Math.max(0, offsetInContent - (ui.viewport.clientHeight - nodeRect.height) / 2);
        ui.viewport.scrollTo({ top, behavior: reduce || audio.seeking ? 'instant' : 'smooth' });
      }
    }
    function refresh() {
      if (!pip || pip.closed || !ui) return;
      let selected;
      try { selected = snapshot(); } catch (_) { return; }
      const nextIdentity = keyOf(selected);
      track = selected;
      const nextTitle = selected?.name || '还没有选歌';
      const nextArtist = selected?.artist || '';
      const nextDocTitle = selected?.name ? selected.name + ' · 歌词' : '小松绿 · 歌词';
      if (ui.titleText !== nextTitle) { ui.titleText = nextTitle; ui.title.textContent = nextTitle; }
      if (ui.artistText !== nextArtist) { ui.artistText = nextArtist; ui.artist.textContent = nextArtist; }
      if (ui.docTitle !== nextDocTitle) { ui.docTitle = nextDocTitle; pip.document.title = nextDocTitle; }
      if (nextIdentity !== identity) { identity = nextIdentity; load(selected); }
      sync();
    }
    function stopFrame() {
      if (raf !== null && pip) pip.cancelAnimationFrame(raf);
      raf = null;
    }
    function startFrame() {
      if (!pip || pip.closed || raf !== null) return;
      if (audio.paused || audio.ended) return;
      raf = pip.requestAnimationFrame(frame);
    }
    function frame() {
      raf = null;
      if (!pip || pip.closed) return;
      refresh();
      startFrame();
    }
    function cleanup() {
      ++generation;
      opening = false;
      if (controller) controller.abort(); controller = null;
      if (timer !== null) host.clearInterval(timer); timer = null;
      stopFrame();
      while (removers.length) removers.pop()();
      pip = null; ui = null; identity = null; track = null;
      lines = []; sourceLines = []; localAlignment = null; nodes = []; pressed(false);
    }
    function close() {
      const windowToClose = pip;
      cleanup();
      if (windowToClose && !windowToClose.closed) windowToClose.close();
    }
    function click() {
      if (disposed) return;
      if (pip && !pip.closed) { close(); return; }
      if (opening) return;
      if (!host.isSecureContext) { notify('画中画歌词需要 HTTPS 或 localhost 安全上下文'); return; }
      if (!host.documentPictureInPicture || typeof host.documentPictureInPicture.requestWindow !== 'function') {
        notify('当前浏览器不支持 Document Picture-in-Picture，无法打开置顶歌词窗口'); return;
      }
      opening = true;
      const ticket = ++generation;
      let request;
      try {
        // This call must remain synchronous within the button's user gesture.
        request = host.documentPictureInPicture.requestWindow({ width: 440, height: 580 });
      } catch (error) { opening = false; notify('无法打开画中画歌词：' + error.message); return; }
      Promise.resolve(request).then(window => {
        if (generation === ticket) opening = false;
        if (disposed || generation !== ticket) { window.close(); return; }
        pip = window;
        try {
          build(); pressed(true);
          listen(pip, 'pagehide', cleanup, { once: true });
          for (const name of ['timeupdate', 'play', 'pause', 'seeking', 'seeked', 'ended', 'loadedmetadata', 'ratechange', 'emptied', 'volumechange']) listen(audio, name, refresh);
          refresh(); timer = host.setInterval(refresh, 250);
        } catch (error) { close(); notify('画中画歌词初始化失败：' + error.message); }
      }, error => {
        if (generation === ticket) opening = false;
        if (!disposed && generation === ticket) notify('无法打开画中画歌词：' + (error.message || '请求被浏览器拒绝'));
      });
    }
    function dispose() {
      disposed = true; close(); button.removeEventListener('click', click);
      host.removeEventListener('pagehide', close);
      if (instances.get(button) === dispose) instances.delete(button);
    }
    button.addEventListener('click', click);
    host.addEventListener('pagehide', close);
    instances.set(button, dispose);
    return { refresh, close };
  }
  host.XSLLyricsPip = { init };
})(window);
