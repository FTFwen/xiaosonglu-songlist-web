// djxsl/js/ui/editor-view.js
// DJ.xsl 谱面编辑器视图控制器（含本地草稿存取、导入导出、社区投稿与管理员审核台）

import { createEmptyChart, downloadChartJson, normalizeChart, validateChart } from '#core/chart-schema';
import { formatEditorStats } from '#editor/chart-editor';
import { ADMIN_TOKEN_KEY, COMMUNITY_API_URL, DEFAULT_MODE } from '#core/app-store';
import { clampNum, esc, formatRelativeDate } from '#core/utils';

export function createEditorView(ctx) {
  const { state, els, archiveStore: djxslArchiveStore, editor, catalog, showToast, getActions } = ctx;
  const {
    draftKeyFor,
    loadLocalDraft,
    saveLocalDraft,
    removeLocalDraft,
    invalidateDraftCache,
    getBuiltinChartsForSong,
    getChartOptionsForSong,
    getPreloadedBufferFor,
    fetchBuiltinChart,
    resolveChartFromOption,
    getVisitorId,
    loadCommunityIndexes,
  } = catalog;
  const switchView = (...args) => getActions().switchView(...args);
  const renderSongList = (...args) => getActions().renderSongList(...args);
  const selectSong = (...args) => getActions().selectSong(...args);
  const updateHallTabCounts = (...args) => getActions().updateHallTabCounts(...args);
  const runPlayWithPreload = (...args) => getActions().runPlayWithPreload(...args);
  const requestStartPlay = (...args) => getActions().requestStartPlay(...args);
  const loadLyricsForChart = (...args) => getActions().loadLyricsForChart(...args);
  const syncActiveHeader = (...args) => getActions().syncActiveHeader(...args);
  const engine = ctx.engine;

function syncEditorSpanVisibility(mode) {
  const isM8 = mode === 'M8';
  if (els.editorSpanPicker) {
    els.editorSpanPicker.hidden = !isM8;
  }
  if (els.editorNoteCatchBtn) {
    els.editorNoteCatchBtn.hidden = !isM8;
  }
  if (!isM8 && editor.placeNoteType === 'catch') {
    editor.placeNoteType = 'tap';
    document.querySelectorAll('.note-type-btn[data-note-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.noteType === 'tap');
    });
  }
}

function syncEditorInputs(chart) {
  if (!chart) return;
  els.editorModeSelect.value = chart.mode;
  syncEditorSpanVisibility(chart.mode);
  els.editorDifficultyInput.value = ['NORMAL', 'MIDDLE', 'HARD', 'MAXIMUM', 'SC'].includes(String(chart.difficulty || '').toUpperCase())
    ? String(chart.difficulty).toUpperCase()
    : 'NORMAL';
  els.editorLevelInput.value = String(clampNum(chart.level, 1, 18, 6));
  els.editorBpmInput.value = String(chart.bpm);
  els.editorOffsetInput.value = String(chart.offsetMs);
  els.editorStatsLabel.textContent = formatEditorStats(chart);
  if (state.eligibleSongs.some((s) => Number(s.song_id) === Number(chart.songId))) {
    els.editorSongSelect.value = String(chart.songId);
  }
}

function updateEditorRestoreBtn(song) {
  const builtins = song ? getBuiltinChartsForSong(song) : [];
  if (builtins.length) {
    els.editorLoadProtoBtn.textContent = '恢复默认内置谱面';
    els.editorLoadProtoBtn.disabled = false;
  } else if (state.manifest.charts.length) {
    els.editorLoadProtoBtn.textContent = '载入示例内置谱面';
    els.editorLoadProtoBtn.disabled = false;
  } else {
    els.editorLoadProtoBtn.textContent = '无内置谱面';
    els.editorLoadProtoBtn.disabled = true;
  }
}

function populateEditorSongSelect() {
  els.editorSongSelect.innerHTML = state.eligibleSongs
    .map((s) => `<option value="${s.song_id}">${esc(s.display_song_name || s.song_name)} — ${esc(s.artist || '未知')}</option>`)
    .join('');
}

async function openSongInEditorById(songId) {
  const song = state.songById.get(Number(songId));
  if (!song) return;
  state.selectedSongId = Number(songId);
  const builtins = getBuiltinChartsForSong(song);
  const draft = loadLocalDraft(songId);
  let chart = null;
  let isOfficial = false;
  if (draft) {
    chart = draft;
    if (!chart.audioUrl && song.audioUrl) chart.audioUrl = song.audioUrl;
  } else if (builtins.length) {
    try {
      chart = await fetchBuiltinChart(builtins[0], song);
      isOfficial = true;
    } catch (err) {
      showToast(`内置谱面加载失败：${err.message || err}`);
      chart = createEmptyChart(song, { mode: DEFAULT_MODE, bpm: 128 });
    }
  } else {
    chart = createEmptyChart(song, { mode: DEFAULT_MODE, bpm: 128 });
  }
  state.activeChart = chart;
  state.activeChartIsOfficial = isOfficial;
  syncActiveHeader();
  syncEditorInputs(chart);
  updateEditorRestoreBtn(song);
  switchView('editor');
  await editor.setChart(chart);
}


  function bindEvents() {
  // 编辑器控制
  els.editorSongSelect.addEventListener('change', () => openSongInEditorById(Number(els.editorSongSelect.value)));
  els.editorModeSelect.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.setMode(els.editorModeSelect.value);
    syncEditorSpanVisibility(editor.chart.mode);
    syncActiveHeader();
    els.editorStatsLabel.textContent = formatEditorStats(editor.chart);
  });
  els.editorDifficultyInput.addEventListener('change', () => {
    if (editor.chart) editor.chart.difficulty = els.editorDifficultyInput.value.toUpperCase();
  });
  els.editorLevelInput.addEventListener('change', () => {
    if (!editor.chart) return;
    const lvl = clampNum(els.editorLevelInput.value, 1, 18, 6);
    els.editorLevelInput.value = String(lvl);
    editor.setLevel(lvl);
    syncActiveHeader();
  });
  els.editorBpmInput.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.chart.bpm = clampNum(els.editorBpmInput.value, 40, 300, 128);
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
  document.querySelectorAll('.note-type-btn[data-note-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const noteType = btn.dataset.noteType;
      if (typeof editor.setPlaceNoteType === 'function') {
        editor.setPlaceNoteType(noteType);
      } else {
        editor.placeNoteType = noteType;
      }
      document.querySelectorAll('.note-type-btn[data-note-type]').forEach((b) => b.classList.toggle('active', b === btn));
      editor.tool = 'place';
      els.toolPlaceBtn.classList.add('active');
      els.toolEraseBtn.classList.remove('active');
    });
  });
  document.querySelectorAll('.span-btn[data-span]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const span = Number(btn.dataset.span) || 1;
      if (typeof editor.setPlaceSpan === 'function') editor.setPlaceSpan(span);
      document.querySelectorAll('.span-btn[data-span]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  els.editorUndoBtn.addEventListener('click', () => editor.undo());
  els.editorRedoBtn.addEventListener('click', () => editor.redo());
  els.editorAutoDraftBtn.addEventListener('click', () => editor.autoDraftFromBuffer());
  els.editorClearBtn.addEventListener('click', () => {
    if (window.confirm('确认清空当前谱面中的全部音符吗？（可 Ctrl+Z 撤销）')) editor.clearNotes();
  });

  els.editorPlayBtn.addEventListener('click', () => editor.togglePlay());
  els.editorStopBtn.addEventListener('click', () => editor.seekTo(0));
  els.editorMetronomeCheck.addEventListener('change', () => { editor.metronome = els.editorMetronomeCheck.checked; });
  els.editorNoteTickCheck.addEventListener('change', () => { editor.noteTick = els.editorNoteTickCheck.checked; });

  els.editorTestFromHereBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    const errors = validateChart(editor.chart);
    if (errors.length) { showToast(`谱面存在问题：${errors[0]}`); return; }
    const startMs = Math.max(0, editor.playheadMs);
    const liveChart = normalizeChart(editor.chart);
    runPlayWithPreload(liveChart, startMs, { isOfficial: false });
  });
  els.editorTestFullBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    const liveChart = normalizeChart(editor.chart);
    requestStartPlay(liveChart, 0, { isOfficial: false });
  });

  els.editorSaveLocalBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    try {
      const normalized = saveLocalDraft(editor.chart);
      renderSongList({ resetVisible: false });
      if (Number(state.selectedSongId) === Number(normalized.songId)) {
        selectSong(normalized.songId, { preferredChartId: `draft:${normalized.songId}` });
      }
      showToast('谱面草稿已保存到当前浏览器');
    } catch {
      showToast('保存失败：localStorage 空间不足');
    }
  });

  els.editorLoadProtoBtn.addEventListener('click', async () => {
    const curSong = editor.chart ? state.songById.get(Number(editor.chart.songId)) : null;
    const curBuiltins = curSong ? getBuiltinChartsForSong(curSong) : [];
    const targetMeta = curBuiltins[0] || state.manifest.charts[0];
    if (!targetMeta) { showToast('当前没有可用的内置谱面'); return; }
    const targetSong = state.songById.get(Number(targetMeta.songId)) || curSong;
    try {
      const fresh = await fetchBuiltinChart(targetMeta, targetSong);
      removeLocalDraft(fresh.songId);
      state.activeChartIsOfficial = true;
      await editor.setChart(fresh);
      syncEditorInputs(fresh);
      updateEditorRestoreBtn(targetSong);
      renderSongList({ resetVisible: false });
      showToast(`已恢复《${fresh.displaySongName}》默认内置谱面`);
    } catch (err) {
      showToast(`恢复失败：${err.message || err}`);
    }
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

  // v0.5：社区自制谱上传（默认 pending，仅本人可见）
  els.editorUploadCommunityBtn?.addEventListener('click', async () => {
    if (!editor.chart) return;
    const chart = normalizeChart(editor.chart);
    if (!Array.isArray(chart.notes) || chart.notes.length < 10) {
      els.editorUploadStatusText.textContent = '⚠ 至少需要 10 个音符才能投稿审核。';
      showToast('至少需要 10 个音符才能投稿审核');
      return;
    }
    const charter = (els.editorCharterInput?.value || djxslArchiveStore.getActiveArchiveName() || '匿名谱师').trim().slice(0, 24);
    const description = (els.editorRemarkInput?.value || '').trim().slice(0, 120);
    els.editorUploadCommunityBtn.disabled = true;
    els.editorUploadStatusText.textContent = '正在上传至服务器等待审核…';
    try {
      saveLocalDraft(chart);
      const res = await fetch(COMMUNITY_API_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-djxsl-visitor': getVisitorId(),
        },
        body: JSON.stringify({
          title: chart.displaySongName || chart.songTitle || `歌曲 ${chart.songId}`,
          charter,
          description,
          chart,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      state.communityMine.unshift(data.item);
      state.communityChartCache.set(data.item.id, chart);
      updateHallTabCounts();
      renderSongList({ resetVisible: false });
      els.editorUploadStatusText.textContent = '✅ 上传成功！当前为「待审核」状态，仅你本地可见；管理员通过后将全服公开。';
      showToast('投稿成功，待管理员审核通过后公开');
    } catch (err) {
      els.editorUploadStatusText.textContent = `❌ 上传失败：${err.message || err}`;
      showToast(`上传失败：${err.message || err}`);
    } finally {
      els.editorUploadCommunityBtn.disabled = false;
    }
  });

  // v0.5：管理员社区谱审核台（复用 /api/login token）
  const renderReviewList = () => {
    const items = state.communityAdminItems || [];
    const cPend = items.filter((x) => x.status === 'pending').length;
    const cApp = items.filter((x) => x.status === 'approved').length;
    const cRej = items.filter((x) => x.status === 'rejected').length;
    if (els.reviewCountPending) els.reviewCountPending.textContent = String(cPend);
    if (els.reviewCountApproved) els.reviewCountApproved.textContent = String(cApp);
    if (els.reviewCountRejected) els.reviewCountRejected.textContent = String(cRej);
    const filtered = items.filter((x) => x.status === state.activeReviewTab);
    if (!filtered.length) {
      els.reviewListContainer.innerHTML = '<div class="rank-empty">当前分类暂无投稿</div>';
      return;
    }
    els.reviewListContainer.innerHTML = filtered.map((item) => `
      <div class="review-item-card" data-cid="${esc(item.id)}">
        <div class="review-item-head">
          <span class="review-item-title">${esc(item.songTitle || item.title)} · ${esc(item.mode)} Lv.${esc(item.level)}</span>
          <span class="status-chip is-${esc(item.status)}">${item.status === 'approved' ? '已公开' : item.status === 'rejected' ? '已驳回' : '待审核'}</span>
        </div>
        <div class="review-item-meta">谱师：${esc(item.charter)} · 音符 ${esc(item.noteCount)} · BPM ${esc(item.bpm)} · ${esc(formatRelativeDate(item.submittedAt))}${item.description ? ` · ${esc(item.description)}` : ''}${item.rejectReason ? `<br>驳回原因：${esc(item.rejectReason)}` : ''}</div>
        <div class="review-item-actions">
          <button type="button" class="btn btn-xs" data-rev-act="play" data-cid="${esc(item.id)}">▶ 试玩</button>
          ${item.status !== 'approved' ? `<button type="button" class="btn btn-xs btn-primary" data-rev-act="approve" data-cid="${esc(item.id)}">✅ 通过并公开</button>` : `<button type="button" class="btn btn-xs" data-rev-act="unpublish" data-cid="${esc(item.id)}">↩ 下架为待审</button>`}
          ${item.status !== 'rejected' ? `<button type="button" class="btn btn-xs" data-rev-act="reject" data-cid="${esc(item.id)}">❌ 驳回</button>` : ''}
          <button type="button" class="btn btn-xs btn-danger" data-rev-act="delete" data-cid="${esc(item.id)}">删除</button>
        </div>
      </div>
    `).join('');
  };

  const loadAdminReviews = async () => {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
    if (!token) {
      if (els.reviewLoginBox) els.reviewLoginBox.hidden = false;
      if (els.reviewPanelBox) els.reviewPanelBox.hidden = true;
      return;
    }
    if (els.reviewLoginBox) els.reviewLoginBox.hidden = true;
    if (els.reviewPanelBox) els.reviewPanelBox.hidden = false;
    els.reviewListContainer.innerHTML = '<div class="rank-empty">正在读取投稿队列…</div>';
    try {
      const res = await fetch(`${COMMUNITY_API_URL}?scope=admin`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        els.reviewLoginBox.hidden = false;
        els.reviewPanelBox.hidden = true;
        return;
      }
      const data = await res.json();
      state.communityAdminItems = Array.isArray(data?.items) ? data.items : [];
      renderReviewList();
    } catch (err) {
      els.reviewListContainer.innerHTML = `<div class="rank-empty">加载失败：${esc(err.message || err)}</div>`;
    }
  };

  els.btnOpenCommunityReview?.addEventListener('click', () => {
    try { els.communityReviewDialog?.showModal(); } catch { els.communityReviewDialog?.setAttribute('open', ''); }
    void loadAdminReviews();
  });
  els.btnReviewLogin?.addEventListener('click', async () => {
    const user = (els.reviewUserInput?.value || '').trim();
    const pass = els.reviewPassInput?.value || '';
    els.reviewLoginErr.hidden = true;
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user, pass }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.token) throw new Error(data?.error || '登录失败');
      sessionStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      if (els.reviewPassInput) els.reviewPassInput.value = '';
      await loadAdminReviews();
    } catch (err) {
      els.reviewLoginErr.textContent = err.message || '登录失败';
      els.reviewLoginErr.hidden = false;
    }
  });
  els.btnReviewLogout?.addEventListener('click', () => {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    els.reviewLoginBox.hidden = false;
    els.reviewPanelBox.hidden = true;
  });
  els.btnReviewRefresh?.addEventListener('click', () => void loadAdminReviews());
  els.reviewTabs?.querySelectorAll('[data-review-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeReviewTab = btn.dataset.reviewTab || 'pending';
      els.reviewTabs.querySelectorAll('[data-review-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      renderReviewList();
    });
  });
  els.reviewListContainer?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-rev-act]');
    if (!btn) return;
    const act = btn.dataset.revAct;
    const cid = btn.dataset.cid;
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
    if (!cid || !token) return;
    try {
      if (act === 'play') {
        const res = await fetch(`${COMMUNITY_API_URL}?id=${encodeURIComponent(cid)}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (!res.ok || !data?.chart) throw new Error(data?.error || '读取谱面失败');
        const chart = normalizeChart(data.chart);
        const song = state.songById.get(Number(chart.songId));
        if (!chart.audioUrl && song?.audioUrl) chart.audioUrl = song.audioUrl;
        chart.isCommunity = true;
        els.communityReviewDialog.close();
        state.activeChart = chart;
        state.activeChartOption = { id: `cm-admin:${cid}`, kind: 'community-mine', isOfficial: false, meta: data.meta };
        state.activeChartIsOfficial = false;
        switchView('play');
        els.playResultOverlay.hidden = true;
        els.playStartOverlay.hidden = false;
        engine.setChart(chart, getPreloadedBufferFor(chart));
        void loadLyricsForChart(chart);
        showToast('已载入待审谱面试玩');
        return;
      }
      if (act === 'delete') {
        const res = await fetch(`${COMMUNITY_API_URL}?id=${encodeURIComponent(cid)}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        showToast('已删除该投稿');
      } else {
        let rejectReason = '';
        if (act === 'reject') {
          rejectReason = window.prompt('请输入驳回原因（可选）：', '节奏对齐或配置需要调整') ?? '';
        }
        const res = await fetch(COMMUNITY_API_URL, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ id: cid, action: act, rejectReason }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        showToast(act === 'approve' ? '已审核通过并全服公开' : act === 'reject' ? '已驳回投稿' : '已下架为待审');
      }
      await loadAdminReviews();
      await loadCommunityIndexes({ onUpdated: () => { updateHallTabCounts(); renderSongList({ resetVisible: false }); if (state.selectedSongId) selectSong(state.selectedSongId); } });
    } catch (err) {
      showToast(`操作失败：${err.message || err}`);
    }
  });
  els.editorImportFile.addEventListener('change', async () => {
    const file = els.editorImportFile.files?.[0];
    if (!file) return;
    try {
      const parsed = normalizeChart(JSON.parse(await file.text()));
      const errs = validateChart(parsed);
      if (errs.length) showToast(`已导入，但检测到提示：${errs[0]}`);
      else showToast(`成功导入谱面：${parsed.displaySongName} (${parsed.notes.length} 音符)`);
      state.activeChartIsOfficial = false;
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
    if (document.querySelector('dialog[open]')) return;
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

  return {
    syncEditorSpanVisibility,
    syncEditorInputs,
    updateEditorRestoreBtn,
    populateEditorSongSelect,
    openSongInEditorById,
    bindEvents,
  };
}
