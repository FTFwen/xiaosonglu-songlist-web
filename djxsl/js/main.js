import {
  countNoteTypes,
  createEmptyChart,
  downloadChartJson,
  formatTimeMs,
  loadMainCatalogAndFilter,
  normalizeChart,
  validateChart,
} from './chart-schema.js?v=2';
import { DJMaxGameEngine } from './game-engine.js?v=3';
import { ChartEditor, formatEditorStats } from './chart-editor.js?v=3';

const STORAGE_PREFIX = 'djxsl:draft:';
const PROTO_CHART_PATH = 'charts/song-437-yoru-ni-kakeru.json';

const state = {
  view: 'select',
  totalSongs: 0,
  eligibleSongs: [],
  rejected: {},
  prototypeChart: null,
  activeChart: null,
  activeSongId: 437,
};

const els = {};

function $(id) {
  return document.getElementById(id);
}

function showToast(msg) {
  const el = els.statusToast;
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2400);
}

function switchView(name) {
  state.view = name;
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === name);
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `view-${name}`);
  });
  if (name === 'play') {
    editor.stop();
    engine.renderFrame();
  } else if (name === 'editor') {
    engine.stop();
    editor.render();
  } else {
    engine.stop();
    editor.stop();
  }
}

function syncActiveHeader() {
  const c = state.activeChart;
  if (!c) return;
  els.activeSongPill.textContent = `${c.displaySongName} · ${c.mode} · BPM ${c.bpm}`;
  els.startSongTitle.textContent = c.displaySongName;
  const cnt = countNoteTypes(c.notes);
  els.startSongMeta.textContent = `${c.artist || '未知歌手'} · ${c.mode} ${c.difficulty} Lv.${c.level} · BPM ${c.bpm} · ${cnt.total} 物量`;
}

function syncEditorInputs(chart) {
  if (!chart) return;
  els.editorModeSelect.value = chart.mode;
  els.editorDifficultyInput.value = chart.difficulty;
  els.editorBpmInput.value = String(chart.bpm);
  els.editorOffsetInput.value = String(chart.offsetMs);
  els.editorStatsLabel.textContent = formatEditorStats(chart);
  if (state.eligibleSongs.some((s) => Number(s.song_id) === Number(chart.songId))) {
    els.editorSongSelect.value = String(chart.songId);
  }
}

function updateHeroStats(chart) {
  const cnt = countNoteTypes(chart.notes);
  els.heroSongTitle.textContent = `${chart.displaySongName} — ${chart.artist}`;
  els.heroChartStats.innerHTML = [
    `<span class="stat-chip">${chart.mode} · ${chart.difficulty} Lv.${chart.level}</span>`,
    `<span class="stat-chip">BPM ${chart.bpm} · offset ${chart.offsetMs}ms</span>`,
    `<span class="stat-chip">物量 ${cnt.total} (Tap ${cnt.taps} / Hold ${cnt.holds} / Side ${cnt.sides})</span>`,
    `<span class="stat-chip">时长 ${formatTimeMs(chart.durationMs).slice(0, 5)}</span>`,
  ].join('');
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function populateTagFilter() {
  const tags = new Set();
  for (const s of state.eligibleSongs) {
    String(s.type || '')
      .split(/[、,，/／|｜]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => tags.add(t));
  }
  const sorted = [...tags].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  els.songTagFilter.innerHTML = '<option value="">全部类型</option>' + sorted.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
}

function populateEditorSongSelect() {
  els.editorSongSelect.innerHTML = state.eligibleSongs
    .map((s) => `<option value="${s.song_id}">${esc(s.display_song_name || s.song_name)} — ${esc(s.artist || '未知')}</option>`)
    .join('');
}

function draftKeyFor(songId) {
  return `${STORAGE_PREFIX}${songId}`;
}

function loadLocalDraft(songId) {
  try {
    const raw = localStorage.getItem(draftKeyFor(songId));
    return raw ? normalizeChart(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function renderSongGrid() {
  const q = els.songSearchInput.value.trim().toLowerCase();
  const tag = els.songTagFilter.value;
  const r = state.rejected;
  els.filterSummary.innerHTML = `主站 <strong>${state.totalSongs}</strong> 首 → 自动筛出合规单曲 <strong>${state.eligibleSongs.length}</strong> 首（排除重复演唱 ${r.repeated || 0}、不完整标注 ${r.incompleteKeyword || 0}、缺音频 ${r.noAudio || 0}、时长越界 ${r.sizeOutOfRange || 0}）`;

  const list = state.eligibleSongs.filter((s) => {
    if (tag && !String(s.type || '').includes(tag)) return false;
    if (!q) return true;
    return `${s.song_name} ${s.display_song_name} ${s.artist} ${s.type} ${s.language}`.toLowerCase().includes(q);
  });

  // 让已有内置原型谱面或本地草稿的歌曲置顶
  list.sort((a, b) => {
    const aHas = a.song_id === state.prototypeChart?.songId ? 2 : loadLocalDraft(a.song_id) ? 1 : 0;
    const bHas = b.song_id === state.prototypeChart?.songId ? 2 : loadLocalDraft(b.song_id) ? 1 : 0;
    return bHas - aHas || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
  });

  els.songGrid.innerHTML = list.slice(0, 80).map((s) => {
    const isProto = state.prototypeChart && s.song_id === state.prototypeChart.songId;
    const hasDraft = !!loadLocalDraft(s.song_id);
    const pills = [
      isProto ? '<span class="tag-pill chart-ready">内置原型谱面</span>' : '',
      hasDraft ? '<span class="tag-pill chart-ready">已存本地草稿</span>' : '',
      s.language ? `<span class="tag-pill">${esc(s.language)}</span>` : '',
      s.type ? `<span class="tag-pill">${esc(s.type)}</span>` : '',
      `<span class="tag-pill">约 ${formatTimeMs(s.estimatedDurationMs).slice(0, 5)}</span>`,
    ].filter(Boolean).join('');
    return `
      <article class="song-card${isProto || hasDraft ? ' has-chart' : ''}" data-song-id="${s.song_id}">
        <div class="song-card-head">
          <div>
            <div class="song-card-title">${esc(s.display_song_name || s.song_name)}</div>
            <div class="song-card-artist">${esc(s.artist || '歌手未填写')} · ${esc(s.last_sing_at || '')}</div>
          </div>
        </div>
        <div class="song-card-tags">${pills}</div>
        <div class="song-card-actions">
          ${isProto || hasDraft ? `<button type="button" class="btn btn-sm btn-primary" data-action="play" data-song-id="${s.song_id}">游玩</button>` : ''}
          <button type="button" class="btn btn-sm" data-action="edit" data-song-id="${s.song_id}">${isProto || hasDraft ? '编辑谱面' : '新建谱面'}</button>
        </div>
      </article>`;
  }).join('');
}

async function openSongChart(songId, targetView, autoStart = false, fromMs = 0) {
  let chart = null;
  if (state.prototypeChart && Number(songId) === Number(state.prototypeChart.songId)) {
    chart = loadLocalDraft(songId) || structuredClone(state.prototypeChart);
  } else {
    chart = loadLocalDraft(songId);
    if (!chart) {
      const song = state.eligibleSongs.find((s) => Number(s.song_id) === Number(songId));
      if (!song) return;
      chart = createEmptyChart(song, { mode: '4B', bpm: 128 });
    }
  }
  state.activeChart = chart;
  state.activeSongId = Number(songId);
  syncActiveHeader();
  syncEditorInputs(chart);

  if (targetView === 'editor') {
    switchView('editor');
    await editor.setChart(chart);
  } else {
    switchView('play');
    els.playResultOverlay.hidden = true;
    els.playStartOverlay.hidden = !!autoStart;
    engine.setChart(chart, editor.audioBuffer);
    if (autoStart) {
      await engine.start(fromMs);
    }
  }
}

const engine = new DJMaxGameEngine({
  canvas: null, // init 后绑定
  audioElement: null,
  onHud: (hud) => {
    els.hudScore.textContent = String(hud.score).padStart(7, '0');
    els.hudRate.textContent = `${hud.rate.toFixed(2)}%`;
    els.hudGrade.textContent = hud.grade;
    els.hudCombo.textContent = String(hud.combo);
    els.hudMaxCombo.textContent = String(hud.maxCombo);
    els.hudFeverMult.textContent = `${hud.feverMult}X`;
    els.hudFeverFill.style.width = `${Math.round(hud.feverGauge)}%`;
    els.hudSection.textContent = hud.section;
    els.cnt100.textContent = String(hud.counts.j100);
    els.cnt90.textContent = String(hud.counts.j90);
    els.cnt80.textContent = String(hud.counts.j80);
    els.cnt70.textContent = String(hud.counts.j70);
    els.cnt50.textContent = String(hud.counts.j50);
    els.cnt1.textContent = String(hud.counts.j1);
    els.cntBreak.textContent = String(hud.counts.brk);
    els.cntSideMiss.textContent = String(hud.counts.sideMiss);
  },
  onFinish: (res) => {
    els.resultSongTitle.textContent = res.songTitle || '演奏结束';
    els.resultStatusLabel.textContent = res.status;
    els.resultGrade.textContent = res.grade;
    els.resScore.textContent = String(res.score);
    els.resRate.textContent = `${res.rate.toFixed(2)}%`;
    els.resMaxCombo.textContent = String(res.maxCombo);
    els.resJudgeGrid.innerHTML = [
      ['MAX 100%', res.counts.j100],
      ['MAX 90%', res.counts.j90],
      ['MAX 80%', res.counts.j80],
      ['MAX 70%', res.counts.j70],
      ['MAX 50%', res.counts.j50],
      ['MAX 1%', res.counts.j1],
      ['BREAK', res.counts.brk],
      ['SIDE MISS', res.counts.sideMiss],
    ].map(([k, v]) => `<div><span>${k}</span><span>${v}</span></div>`).join('');
    els.playResultOverlay.hidden = false;
  },
  onStatus: showToast,
});

const editor = new ChartEditor({
  canvas: null,
  onChartChange: (chart) => {
    state.activeChart = chart;
    syncActiveHeader();
    els.editorStatsLabel.textContent = formatEditorStats(chart);
  },
  onTimeUpdate: (cur, total) => {
    els.editorTimeLabel.textContent = `${formatTimeMs(cur)} / ${formatTimeMs(total)}`;
  },
  onStatus: showToast,
});

function bindDomRefs() {
  const ids = [
    'activeSongPill', 'heroSongTitle', 'heroChartStats', 'heroPlayBtn', 'heroEditBtn',
    'filterSummary', 'songSearchInput', 'songTagFilter', 'songGrid',
    'gameCanvas', 'playStartOverlay', 'startSongTitle', 'startSongMeta', 'btnStartGame', 'btnStartEdit',
    'playResultOverlay', 'resultSongTitle', 'resultStatusLabel', 'resultGrade', 'resScore', 'resRate',
    'resMaxCombo', 'resJudgeGrid', 'btnRetryGame', 'btnResultToEditor', 'btnResultToSelect',
    'hudScore', 'hudRate', 'hudGrade', 'hudCombo', 'hudMaxCombo', 'hudFeverMult', 'hudFeverFill', 'hudSection',
    'cnt100', 'cnt90', 'cnt80', 'cnt70', 'cnt50', 'cnt1', 'cntBreak', 'cntSideMiss',
    'speedValue', 'speedRange', 'offsetValue', 'offsetRange', 'autoFeverCheck', 'hitSoundCheck',
    'btnPauseGame', 'btnRestartGame',
    'editorSongSelect', 'editorModeSelect', 'editorDifficultyInput', 'editorBpmInput', 'editorOffsetInput',
    'editorSnapSelect', 'editorZoomRange', 'toolPlaceBtn', 'toolEraseBtn', 'editorUndoBtn', 'editorRedoBtn',
    'editorAutoDraftBtn', 'editorClearBtn', 'editorTestFromHereBtn', 'editorTestFullBtn',
    'editorSaveLocalBtn', 'editorLoadProtoBtn', 'editorExportBtn', 'editorCopyBtn', 'editorImportBtn',
    'editorImportFile', 'editorPlayBtn', 'editorStopBtn', 'editorTimeLabel', 'editorMetronomeCheck',
    'editorNoteTickCheck', 'editorCanvas', 'editorStatsLabel', 'fallbackAudio', 'statusToast',
  ];
  for (const id of ids) els[id] = $(id);
  engine.canvas = els.gameCanvas;
  engine.fallbackAudio = els.fallbackAudio;
  engine.bindEvents();
  editor.canvas = els.editorCanvas;
  editor.bindEvents();
}

function bindUiEvents() {
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.dataset.view;
      if (target === 'editor' && state.activeChart) {
        switchView('editor');
        await editor.setChart(state.activeChart, { resetPlayhead: false });
      } else if (target === 'play' && state.activeChart) {
        switchView('play');
        els.playResultOverlay.hidden = true;
        els.playStartOverlay.hidden = false;
        engine.setChart(state.activeChart, editor.audioBuffer);
      } else {
        switchView(target);
      }
    });
  });

  els.heroPlayBtn.addEventListener('click', () => {
    if (state.prototypeChart) openSongChart(state.prototypeChart.songId, 'play', false);
  });
  els.heroEditBtn.addEventListener('click', () => {
    if (state.prototypeChart) openSongChart(state.prototypeChart.songId, 'editor');
  });

  els.songSearchInput.addEventListener('input', renderSongGrid);
  els.songTagFilter.addEventListener('change', renderSongGrid);
  els.songGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const songId = Number(btn.dataset.songId);
    openSongChart(songId, btn.dataset.action === 'play' ? 'play' : 'editor');
  });

  // 游玩模式控制
  els.btnStartGame.addEventListener('click', async () => {
    els.playStartOverlay.hidden = true;
    els.playResultOverlay.hidden = true;
    await engine.start(0);
  });
  els.btnStartEdit.addEventListener('click', () => {
    if (state.activeChart) openSongChart(state.activeChart.songId, 'editor');
  });
  els.btnRetryGame.addEventListener('click', async () => {
    els.playResultOverlay.hidden = true;
    await engine.start(0);
  });
  els.btnResultToEditor.addEventListener('click', () => {
    if (state.activeChart) openSongChart(state.activeChart.songId, 'editor');
  });
  els.btnResultToSelect.addEventListener('click', () => switchView('select'));
  els.btnPauseGame.addEventListener('click', () => engine.togglePause());
  els.btnRestartGame.addEventListener('click', async () => {
    els.playStartOverlay.hidden = true;
    els.playResultOverlay.hidden = true;
    await engine.start(0);
  });

  els.speedRange.addEventListener('input', () => {
    engine.speed = Number(els.speedRange.value);
    els.speedValue.textContent = `${engine.speed.toFixed(1)}x`;
  });
  els.offsetRange.addEventListener('input', () => {
    engine.userOffsetMs = Number(els.offsetRange.value);
    els.offsetValue.textContent = `${engine.userOffsetMs} ms`;
  });
  els.autoFeverCheck.addEventListener('change', () => {
    engine.autoFever = els.autoFeverCheck.checked;
  });
  els.hitSoundCheck.addEventListener('change', () => {
    engine.hitSound = els.hitSoundCheck.checked;
  });

  // 编辑器控制
  els.editorSongSelect.addEventListener('change', () => {
    openSongChart(Number(els.editorSongSelect.value), 'editor');
  });
  els.editorModeSelect.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.pushHistory();
    editor.chart = normalizeChart({ ...editor.chart, mode: els.editorModeSelect.value });
    syncActiveHeader();
    editor.render();
    els.editorStatsLabel.textContent = formatEditorStats(editor.chart);
  });
  els.editorDifficultyInput.addEventListener('input', () => {
    if (editor.chart) editor.chart.difficulty = els.editorDifficultyInput.value.toUpperCase();
  });
  els.editorBpmInput.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.chart.bpm = Math.max(40, Math.min(300, Number(els.editorBpmInput.value) || 128));
    syncActiveHeader();
    editor.render();
  });
  els.editorOffsetInput.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.chart.offsetMs = Number(els.editorOffsetInput.value) || 0;
    editor.render();
  });
  els.editorSnapSelect.addEventListener('change', () => {
    editor.snapDiv = Number(els.editorSnapSelect.value) || 4;
    editor.render();
  });
  els.editorZoomRange.addEventListener('input', () => {
    editor.pxPerMs = Number(els.editorZoomRange.value) || 0.28;
    editor.render();
  });

  els.toolPlaceBtn.addEventListener('click', () => {
    editor.tool = 'place';
    els.toolPlaceBtn.classList.add('active');
    els.toolEraseBtn.classList.remove('active');
  });
  els.toolEraseBtn.addEventListener('click', () => {
    editor.tool = 'erase';
    els.toolEraseBtn.classList.add('active');
    els.toolPlaceBtn.classList.remove('active');
  });
  els.editorUndoBtn.addEventListener('click', () => editor.undo());
  els.editorRedoBtn.addEventListener('click', () => editor.redo());
  els.editorAutoDraftBtn.addEventListener('click', () => editor.autoDraftFromBuffer());
  els.editorClearBtn.addEventListener('click', () => {
    if (window.confirm('确认清空当前谱面中的全部音符吗？（可 Ctrl+Z 撤销）')) editor.clearNotes();
  });

  els.editorPlayBtn.addEventListener('click', () => editor.togglePlay());
  els.editorStopBtn.addEventListener('click', () => editor.seekTo(0));
  els.editorMetronomeCheck.addEventListener('change', () => {
    editor.metronome = els.editorMetronomeCheck.checked;
  });
  els.editorNoteTickCheck.addEventListener('change', () => {
    editor.noteTick = els.editorNoteTickCheck.checked;
  });

  els.editorTestFromHereBtn.addEventListener('click', async () => {
    if (!editor.chart) return;
    const errors = validateChart(editor.chart);
    if (errors.length) {
      showToast(`谱面存在问题：${errors[0]}`);
      return;
    }
    const startMs = Math.max(0, editor.playheadMs);
    const liveChart = normalizeChart(editor.chart);
    state.activeChart = liveChart;
    syncActiveHeader();
    switchView('play');
    els.playResultOverlay.hidden = true;
    els.playStartOverlay.hidden = true;
    engine.setChart(liveChart, editor.audioBuffer);
    await engine.start(startMs);
  });
  els.editorTestFullBtn.addEventListener('click', async () => {
    if (!editor.chart) return;
    const liveChart = normalizeChart(editor.chart);
    state.activeChart = liveChart;
    syncActiveHeader();
    switchView('play');
    els.playResultOverlay.hidden = true;
    els.playStartOverlay.hidden = true;
    engine.setChart(liveChart, editor.audioBuffer);
    await engine.start(0);
  });

  els.editorSaveLocalBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    try {
      localStorage.setItem(draftKeyFor(editor.chart.songId), JSON.stringify(editor.chart));
      renderSongGrid();
      showToast('谱面草稿已保存到当前浏览器');
    } catch {
      showToast('保存失败：localStorage 空间不足');
    }
  });
  els.editorLoadProtoBtn.addEventListener('click', async () => {
    if (!state.prototypeChart) return;
    localStorage.removeItem(draftKeyFor(state.prototypeChart.songId));
    await editor.setChart(structuredClone(state.prototypeChart));
    renderSongGrid();
    showToast('已恢复《夜に駆ける》内置示例谱面');
  });
  els.editorExportBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    downloadChartJson(editor.chart);
    showToast('已导出 JSON 谱面文件');
  });
  els.editorCopyBtn.addEventListener('click', async () => {
    if (!editor.chart) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(normalizeChart(editor.chart), null, 2));
      showToast('谱面 JSON 已复制到剪贴板');
    } catch {
      showToast('复制失败，请使用导出 JSON');
    }
  });
  els.editorImportBtn.addEventListener('click', () => els.editorImportFile.click());
  els.editorImportFile.addEventListener('change', async () => {
    const file = els.editorImportFile.files?.[0];
    if (!file) return;
    try {
      const parsed = normalizeChart(JSON.parse(await file.text()));
      const errs = validateChart(parsed);
      if (errs.length) showToast(`已导入，但检测到提示：${errs[0]}`);
      else showToast(`成功导入谱面：${parsed.displaySongName} (${parsed.notes.length} 音符)`);
      await editor.setChart(parsed);
      syncEditorInputs(parsed);
    } catch (err) {
      showToast(`导入失败：${err.message || err}`);
    } finally {
      els.editorImportFile.value = '';
    }
  });

  // 编辑器快捷键
  window.addEventListener('keydown', (e) => {
    if (state.view !== 'editor') return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (e.code === 'Space') {
      e.preventDefault();
      editor.togglePlay();
    } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) editor.redo();
      else editor.undo();
    } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
      e.preventDefault();
      editor.redo();
    }
  });
}

async function init() {
  bindDomRefs();
  bindUiEvents();

  try {
    const [catalogResult, protoResp] = await Promise.all([
      loadMainCatalogAndFilter(),
      fetch(PROTO_CHART_PATH),
    ]);
    state.totalSongs = catalogResult.totalSongs;
    state.eligibleSongs = catalogResult.eligibleSongs;
    state.rejected = catalogResult.rejected;

    if (protoResp.ok) {
      state.prototypeChart = normalizeChart(await protoResp.json());
      state.activeChart = structuredClone(state.prototypeChart);
      state.activeSongId = state.prototypeChart.songId;
      updateHeroStats(state.prototypeChart);
      syncActiveHeader();
      syncEditorInputs(state.prototypeChart);
    }
    populateTagFilter();
    populateEditorSongSelect();
    renderSongGrid();
  } catch (err) {
    showToast(`加载失败：${err.message || err}`);
  }
}

init();
