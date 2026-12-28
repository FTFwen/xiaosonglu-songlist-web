import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusterLyrics, lyricBody } from '../cluster_lyrics.mjs';
import { fetchLiveDanmaku } from '../fetch_live_danmaku.mjs';
import { encodeMsgpack } from '../lib/msgpack.mjs';
import { buildCutCollectionCandidate, discoverFromCutCollections, discoverFromLives, extractLiveTitle, parseLiveDateFromTitle, suggestSongNameFromPart } from '../scan_unrecorded_lives.mjs';
import { upsertLiveState } from '../lib/ingestion-state.mjs';
import { collectSameNameReviews, mergeLiveImportEvidence } from '../import_curated_songs.mjs';
import { buildDerivedData, canonicalizeBilibiliCutUrl, getNonCanonicalTypeTags, importCuratedBatch, normalizeLanguageTag, normalizeTypeTags, performanceKey, validateCuts, validateSegments, validateTypeTagRegistry } from '../lib/song-data.mjs';

function segment(date, name, extra = {}) {
  return {
    replay_id: `live:${date}`,
    replay_title: date,
    replay_url: '',
    replay_date: date,
    replay_date_source: 'live-api-date',
    segment_index: 1,
    start_time: '00:01:00',
    end_time: '00:02:00',
    lyric_excerpt: '',
    song_search_query: name,
    song_resolution_method: 'test',
    song_name: name,
    display_song_name: name,
    artist: '',
    artist_search: '',
    feat_artist: '',
    language: '',
    tone: '',
    status_labels: ['歌回'],
    display_version: '',
    type: '',
    remark: '',
    identification: '',
    cut_link: '',
    confidence: 0.9,
    row_key: name,
    search_name: '',
    resolution_candidates: [],
    ...extra,
  };
}

function curatedCut(bvid = 'BV1fixture') {
  return { url: `https://www.bilibili.com/video/${bvid}/`, bvid, kind: 'single' };
}

const emptyCuts = {
  roomKey: 'xiaosonglu', roomId: '1727071052', sourceType: 'bilibili-song-cut-index', updatedAt: '2026-01-01T00:00:00.000Z', items: [],
};

test('durable audio baseline exactly matches the published audio index', async () => {
  const dataDir = new URL('../../data/xiaosonglu/', import.meta.url);
  const audioIndex = JSON.parse(await readFile(new URL('audio_index.json', dataDir), 'utf8'));
  const baseline = JSON.parse(await readFile(new URL('audio_asset_baseline.json', dataDir), 'utf8'));
  const indexedPaths = [...new Set(Object.values(audioIndex.audios).map((value) => String(value).split('?', 1)[0]))].sort();
  const baselinePaths = Object.keys(baseline.files).sort();
  assert.equal(Object.keys(audioIndex.audios).length, audioIndex.count);
  assert.equal(indexedPaths.length, audioIndex.count);
  assert.equal(baselinePaths.length, baseline.count);
  assert.deepEqual(indexedPaths, baselinePaths);
  assert.equal(new Set(Object.values(baseline.files).map(entry => entry.sha256)).size, baseline.count, 'different songs must not share identical audio SHA-256');
  const indexedValues = new Set(Object.values(audioIndex.audios));
  for (const [path, expected] of Object.entries(baseline.files)) {
    assert.match(path, /^assets\/audio\/[A-Za-z0-9][A-Za-z0-9._-]*\.m4a$/);
    assert.ok(Number.isSafeInteger(expected.bytes) && expected.bytes > 0);
    assert.match(expected.sha256, /^[a-f0-9]{64}$/);
    assert.ok(indexedValues.has(`${path}?v=${expected.sha256.slice(0, 12)}`), `missing SHA-versioned mapping for ${path}`);
  }
  // Verification targets only grow: the original same-name pair plus every
  // replaced audio, so a deployment downloads the newest bytes instead of
  // trusting a hash that belongs to an older performance.
  assert.ok(audioIndex.verificationTargets.length >= 4);
  for (const required of ['中华墨水娘', '中华铄金娘', 'ハッピーエンド', '宇宙冷漠']) {
    assert.ok(audioIndex.verificationTargets.includes(required), `missing verification target ${required}`);
  }
  for (const target of audioIndex.verificationTargets) {
    assert.ok(Object.hasOwn(audioIndex.audios, target), `verification target ${target} has no audio mapping`);
  }
  assert.deepEqual([...new Set(audioIndex.verificationTargets)], audioIndex.verificationTargets);
});

test('same-name collection correction preserves both 中华墨水娘 and 中华铄金娘', async () => {
  const dataDir = new URL('../../data/xiaosonglu/', import.meta.url);
  const [segments, catalog, cuts, cutInfo, audio] = await Promise.all([
    'replay_song_segments.json', 'song_catalog.json', 'song_cut_index.json', 'song_cut_info.json', 'audio_index.json',
  ].map(name => readFile(new URL(name, dataDir), 'utf8').then(JSON.parse)));
  const inkSegment = segments.segments.find(item => item.replay_date === '2026-09-08' && item.segment_index === 18);
  const metalSegment = segments.segments.find(item => item.replay_date === '2026-09-08' && item.segment_index === 22);
  assert.equal(inkSegment.song_name, '中华墨水娘');
  assert.equal(inkSegment.cut_link, 'https://www.bilibili.com/video/BV165YJ6gEUy/');
  assert.equal(metalSegment.song_name, '中华铄金娘');
  assert.equal(metalSegment.cut_link, 'https://www.bilibili.com/video/BV1ceYE6BEPo/');
  assert.ok(catalog.songs.some(song => song.song_name === '中华墨水娘'));
  assert.ok(catalog.songs.some(song => song.song_name === '中华铄金娘'));
  assert.equal(cutInfo.cuts['中华墨水娘'].url, 'https://www.bilibili.com/video/BV165YJ6gEUy/');
  assert.equal(cutInfo.cuts['中华铄金娘'].url, 'https://www.bilibili.com/video/BV1ceYE6BEPo/');
  assert.equal(audio.audios['中华墨水娘'], 'assets/audio/song_156.m4a?v=f79d52634080');
  assert.equal(audio.audios['中华铄金娘'], 'assets/audio/song_167.m4a?v=384bfce6d87d');
  assert.notEqual(audio.audios['中华墨水娘'], audio.audios['中华铄金娘']);
  assert.equal(cuts.items.filter(item => item.clip_date === '2026-09-08' && ['中华墨水娘', '中华铄金娘'].includes(item.song_name)).length, 2);
});

test('lyric detector accepts only full-width lyric brackets', () => {
  assert.equal(lyricBody('【这是足够长的一句歌词】'), '这是足够长的一句歌词');
  assert.equal(lyricBody('［这是另一句足够长的歌词］'), '这是另一句足够长的歌词');
  assert.equal(lyricBody('[爱][爱][爱][爱]'), null);
  assert.equal(lyricBody('【太短】'), null);
});

test('lyric clustering starts a new segment after 150 seconds', () => {
  const startDate = 1_000_000;
  const payload = {
    live: { startDate },
    records: [
      { ts: startDate, relativeTime: '00:00:00', text: '【这是第一句足够长的歌词】' },
      { ts: startDate + 149_000, relativeTime: '00:02:29', text: '【这是第二句足够长的歌词】' },
      { ts: startDate + 300_000, relativeTime: '00:05:00', text: '【这是第三句足够长的歌词】' },
    ],
  };
  const result = clusterLyrics(payload);
  assert.equal(result.clusters.length, 2);
  assert.equal(result.clusters[0].lineCount, 2);
  assert.equal(result.clusters[1].lineCount, 1);
});

// 回归：新插入歌切时必须把 cutsChanged 置位。
// 曾经漏了这一行，导致 nextCutsDocument 原样返回传入的同一个对象引用，
// 调用方按 cutsChanged 判断为「无变化」→ 台账永不落盘。
// 症状极具欺骗性：insertedCuts 看着有内容、state 也更新了，但歌切一条都没写进磁盘。
test('new cut facts must mark cutsChanged so the ledger is actually persisted', () => {
  const result = importCuratedBatch({
    segmentsDocument: { segments: [] },
    cutsDocument: emptyCuts,
    now: '2026-09-17T00:00:00.000Z',
    batch: {
      live: { date: '2026-09-17', liveId: 'cuts-changed-test', title: 'test' },
      songs: [
        { songName: '落盘测试甲', statusLabels: ['歌回'], cut: curatedCut('BV1persistA') },
        { songName: '落盘测试乙', statusLabels: ['歌回'], cut: curatedCut('BV1persistB') },
      ],
    },
  });
  assert.equal(result.insertedCuts.length, 2);
  assert.equal(result.cutsChanged, true, '插入歌切必须置位 cutsChanged，否则调用方不会写盘');
  assert.notEqual(result.cutsDocument, emptyCuts, 'cutsDocument 必须是新对象，不能原样返回传入引用');
  assert.equal(result.cutsDocument.items.length, 2);
});

test('language tags use 日文 as the canonical Japanese label', () => {  assert.equal(normalizeLanguageTag('日语'), '日文');
  assert.equal(normalizeLanguageTag(' 日语 / 英文 '), '日文/英文');
  assert.equal(normalizeLanguageTag('日文'), '日文');
  assert.match(validateSegments([segment('2026-09-09', '旧标签', { language: '日语' })])[0], /noncanonical language tag 日语/u);
});

test('curated imports canonicalize language aliases before writing facts', () => {
  const result = importCuratedBatch({
    segmentsDocument: { segments: [] },
    cutsDocument: emptyCuts,
    now: '2026-09-09T00:00:00.000Z',
    batch: {
      live: { date: '2026-09-09', liveId: 'language-test', title: 'test' },
      songs: [{ songName: '语言测试', language: '日语', statusLabels: ['歌回'], cut: curatedCut('BV1language') }],
    },
  });
  assert.equal(result.insertedSegments[0].language, '日文');
});

test('broad 虚拟歌手 input requires a precise existing type tag', () => {
  assert.deepEqual(normalizeTypeTags(['虚拟歌手', '中V', '流行', '中V']), ['虚拟歌手', '中V', '流行']);
  assert.deepEqual(getNonCanonicalTypeTags('中V、虚拟歌手'), ['虚拟歌手']);
  assert.throws(() => importCuratedBatch({
    segmentsDocument: { segments: [segment('2026-09-08', '既有中V歌曲', { type: '中V' })] },
    cutsDocument: emptyCuts,
    now: '2026-09-09T00:00:00.000Z',
    batch: {
      live: { date: '2026-09-09', liveId: 'type-test', title: 'test' },
      songs: [{ songName: '类型归类测试', typeTags: ['虚拟歌手'], statusLabels: ['歌回'], cut: curatedCut('BV1ambiguous') }],
    },
  }), /Ambiguous type tag/u);
  const result = importCuratedBatch({
    segmentsDocument: { segments: [segment('2026-09-08', '既有中V歌曲', { type: '中V' })] },
    cutsDocument: emptyCuts,
    now: '2026-09-09T00:00:00.000Z',
    batch: {
      live: { date: '2026-09-09', liveId: 'type-test-precise', title: 'test' },
      songs: [{ songName: '类型归类测试', typeTags: ['中V'], statusLabels: ['歌回'], cut: curatedCut('BV1precise') }],
    },
  });
  assert.equal(result.insertedSegments[0].type, '中V');
  assert.deepEqual(result.newTypeTags, []);
});

test('new type tags require registry approval after existing tags are checked', () => {
  const args = {
    segmentsDocument: { segments: [segment('2026-09-08', '既有中V歌曲', { type: '中V' })] },
    cutsDocument: emptyCuts,
    batch: {
      live: { date: '2026-09-09', liveId: 'new-type-test', title: 'test' },
      songs: [{ songName: '新类别测试', typeTags: ['戏腔'], statusLabels: ['歌回'], cut: curatedCut('BV1newtype') }],
    },
  };
  assert.throws(() => importCuratedBatch(args), /Unapproved type tag/u);
  const approved = importCuratedBatch({ ...args, approvedTypeTags: ['中V', '戏腔'] });
  assert.deepEqual(approved.newTypeTags, ['戏腔']);
  assert.equal(approved.insertedSegments[0].type, '戏腔');
});

test('type tag registry requires a reason for every approved category', () => {
  const registry = {
    schemaVersion: 1,
    approvedTags: ['中V'],
    approvalLog: [{ date: '2026-09-09', tags: ['中V'], reason: '已有标签基线' }],
    blockedTags: {
      '虚拟歌手': { reason: '过于宽泛', suggestedExistingTags: ['中V'] },
    },
  };
  assert.deepEqual(validateTypeTagRegistry(registry), []);
  assert.match(validateTypeTagRegistry({ ...registry, approvalLog: [{ ...registry.approvalLog[0], reason: '' }] })[0], /requires a reason/u);
  assert.throws(() => buildDerivedData({
    segmentsDocument: { updatedAt: '2026-09-09T00:00:00.000Z', segments: [segment('2026-09-09', '直接编辑的新类别', { type: '未审批类别' })] },
    cutsDocument: structuredClone(emptyCuts),
    overridesDocument: { bySongName: {} },
    currentCatalog: { songs: [] },
    currentCutInfo: { cuts: {} },
    typeTagRegistryDocument: registry,
  }), /unapproved type tag/u);
});

test('checked-in type tag registry covers the current vocabulary', async () => {
  const registry = JSON.parse(await readFile(new URL('../../data/xiaosonglu/type_tag_registry.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateTypeTagRegistry(registry), []);
});

test('placeholder/workflow type tags are rejected across import, registry, and derived build', () => {
  for (const badTag of ['待审核', '待复核', '游戏（待复核出处）']) {
    assert.throws(() => importCuratedBatch({
      segmentsDocument: { segments: [] },
      cutsDocument: structuredClone(emptyCuts),
      batch: {
        live: { date: '2026-12-06', liveId: `bad-tag-${badTag}`, title: 'test' },
        songs: [{ songName: '占位标签测试', typeTags: [badTag], statusLabels: ['歌回'], cut: curatedCut('BV1badtag') }],
      },
    }), /Placeholder\/workflow type tag\(s\) are forbidden/u);
  }

  const emptyResult = importCuratedBatch({
    segmentsDocument: { segments: [] },
    cutsDocument: structuredClone(emptyCuts),
    batch: {
      live: { date: '2026-12-06', liveId: 'empty-type-ok', title: 'test' },
      songs: [{ songName: '留空类别测试', typeTags: [], statusLabels: ['歌回'], cut: curatedCut('BV1emptytype') }],
    },
  });
  assert.equal(emptyResult.insertedSegments[0].type, '');

  const badRegistry = {
    schemaVersion: 1,
    approvedTags: ['流行', '待审核', '待复核'],
    approvalLog: [{ date: '2026-12-06', tags: ['流行', '待审核', '待复核'], reason: '测试违规白名单' }],
    blockedTags: {},
  };
  const regErrors = validateTypeTagRegistry(badRegistry);
  assert.ok(regErrors.some(err => /approvedTags cannot contain placeholder\/workflow tag 待审核/u.test(err)));
  assert.ok(regErrors.some(err => /approvedTags cannot contain placeholder\/workflow tag 待复核/u.test(err)));

  const cleanRegistry = {
    schemaVersion: 1,
    approvedTags: ['流行'],
    approvalLog: [{ date: '2026-12-06', tags: ['流行'], reason: '测试白名单' }],
    blockedTags: {},
  };
  assert.throws(() => buildDerivedData({
    segmentsDocument: { updatedAt: '2026-12-06T00:00:00.000Z', segments: [segment('2026-12-06', '台账占位标签', { type: '待审核' })] },
    cutsDocument: structuredClone(emptyCuts),
    overridesDocument: { bySongName: {} },
    currentCatalog: { songs: [] },
    currentCutInfo: { cuts: {} },
    typeTagRegistryDocument: cleanRegistry,
  }), /placeholder\/workflow type tag/u);

  assert.throws(() => buildDerivedData({
    segmentsDocument: { updatedAt: '2026-12-06T00:00:00.000Z', segments: [segment('2026-12-06', '覆盖占位标签', { type: '流行' })] },
    cutsDocument: structuredClone(emptyCuts),
    overridesDocument: { bySongName: { '覆盖占位标签': { type_tags: ['待复核'] } } },
    currentCatalog: { songs: [] },
    currentCutInfo: { cuts: {} },
    typeTagRegistryDocument: cleanRegistry,
  }), /placeholder\/workflow type tag/u);
});

test('same-name curated chapters require evidence independent from the cut being reviewed', () => {
  const collectionUrl = 'https://www.bilibili.com/video/BV1collection/';
  const args = {
    segmentsDocument: { segments: [] },
    cutsDocument: structuredClone(emptyCuts),
    batch: {
      live: { date: '2026-09-09', liveId: 'same-name-test', title: 'test' },
      songs: [
        { songName: '疑似同名曲', cut: { url: collectionUrl, kind: 'collection' } },
        { songName: '疑似同名曲', cut: { clip_url: collectionUrl, kind: 'collection' } },
      ],
    },
  };
  assert.throws(() => importCuratedBatch(args), /search another uploader or Bilibili/u);
  args.batch.songs[1].sameNameReview = {
    decision: 'confirmed-repeat',
    evidenceUrl: `${collectionUrl}?p=2`,
    notes: '声称已核对，但证据仍是原合集。',
  };
  assert.throws(() => importCuratedBatch(args), /independent Bilibili video evidence URL/u);
  args.batch.songs[1].sameNameReview.evidenceUrl = 'https://m.bilibili.com/video/BV1collection/?p=3';
  assert.throws(() => importCuratedBatch(args), /independent Bilibili video evidence URL/u);
  args.batch.songs[1].sameNameReview.evidenceUrl = 'https://bilibili.com@evil.example/video/BV1fake/';
  assert.throws(() => importCuratedBatch(args), /independent Bilibili video evidence URL/u);
  args.batch.songs[1].sameNameReview.evidenceUrl = 'https://example.invalid/not-evidence';
  assert.throws(() => importCuratedBatch(args), /independent Bilibili video evidence URL/u);
  args.batch.songs[1].sameNameReview.evidenceUrl = 'https://www.bilibili.com:444/video/BV1collection/';
  assert.throws(() => importCuratedBatch(args), /independent Bilibili video evidence URL/u);
  args.batch.songs[1].sameNameReview.evidenceUrl = 'https://www.bilibili.com/video/BV1independent/';
  const reviewed = importCuratedBatch(args);
  assert.equal(reviewed.insertedSegments.length, 1);
  assert.equal(reviewed.skipped.length, 1);
  assert.equal(reviewed.dedupedSegments.length, 1);
});

test('reviewed same-name dedupe promotes a cut when a historical canonical fact had none', () => {
  const batch = {
    live: { date: '2026-09-09', liveId: 'mixed-cut-live', title: 'mixed cut' },
    songs: [{
      segmentIndex: 2,
      songName: '混合歌切曲',
      cut: { url: 'https://www.bilibili.com/video/BV1mixedcut/', bvid: 'BV1mixedcut', kind: 'collection' },
      sameNameReview: {
        decision: 'confirmed-repeat',
        evidenceUrl: 'https://www.bilibili.com/video/BV1independentmixed/',
        notes: '独立歌切确认第二章确为复唱。',
      },
    }],
  };
  const historicalFact = segment('2026-09-09', '混合歌切曲', { replay_id: 'live:mixed-cut-live', segment_index: 1, cut_link: '' });
  const imported = importCuratedBatch({ segmentsDocument: { segments: [historicalFact] }, cutsDocument: structuredClone(emptyCuts), batch });
  assert.equal(imported.insertedSegments.length, 0);
  assert.equal(imported.dedupedSegments.length, 1);
  assert.equal(imported.insertedCuts.length, 1);
  assert.equal(imported.insertedCuts[0].clip_url, 'https://www.bilibili.com/video/BV1mixedcut/?p=2');
});

test('same-name review cannot be bypassed by splitting one live across curated imports', () => {
  const collectionUrl = 'https://www.bilibili.com/video/BV1collection/';
  const args = {
    segmentsDocument: {
      segments: [segment('2026-09-09', '疑似同名曲', {
        replay_id: 'live:split-live', segment_index: 1, cut_link: collectionUrl,
      })],
    },
    cutsDocument: structuredClone(emptyCuts),
    batch: {
      live: { date: '2026-09-09', liveId: 'split-live', title: 'test' },
      songs: [{ segmentIndex: 2, songName: '疑似同名曲', cut: { url: collectionUrl, kind: 'collection' } }],
    },
  };
  assert.throws(() => importCuratedBatch(args), /independent Bilibili video evidence URL/u);
  args.batch.songs[0].sameNameReview = {
    decision: 'confirmed-repeat',
    evidenceUrl: 'https://www.bilibili.com/video/BV1independent/',
    notes: '使用独立歌切逐条核对，确认确为复唱。',
  };
  const reviewed = importCuratedBatch(args);
  assert.equal(reviewed.insertedSegments.length, 0);
  assert.equal(reviewed.skipped.length, 1);
  assert.equal(reviewed.dedupedSegments.length, 1);
});

test('reviewed fact replacement replays the chapter-18 correction and is independently recoverable', () => {
  const date = '2026-09-08';
  const replayId = 'live:correction-replay';
  const oldCut = {
    clip_date: date, song_name: '中华铄金娘', clip_url: 'https://www.bilibili.com/video/BV1qfYJ6gEm8/?p=18',
    clip_bvid: 'BV1qfYJ6gEm8', clip_kind: 'collection', duplicate_key: `${date}::中华铄金娘`, duplicate_status: 'primary',
  };
  const batch = {
    live: { date, liveId: 'correction-replay', title: 'correction' },
    songs: [
      {
        segmentIndex: 18, songName: '中华墨水娘', factAction: 'replace-existing-segment',
        factReplacementReason: 'reviewed correction', previousSongName: '中华铄金娘', previousCutBvid: 'BV1qfYJ6gEm8',
        cut: { url: 'https://www.bilibili.com/video/BV165YJ6gEUy/', bvid: 'BV165YJ6gEUy', kind: 'single' },
      },
      {
        segmentIndex: 22, songName: '中华铄金娘',
        cut: { url: 'https://www.bilibili.com/video/BV1ceYE6BEPo/', bvid: 'BV1ceYE6BEPo', kind: 'single' },
      },
    ],
  };
  const initial = {
    segmentsDocument: { segments: [segment(date, '中华铄金娘', { replay_id: replayId, segment_index: 18, cut_link: oldCut.clip_url })] },
    cutsDocument: { ...structuredClone(emptyCuts), items: [oldCut] },
    batch,
  };
  const corrected = importCuratedBatch(initial);
  assert.deepEqual(corrected.segmentsDocument.segments.map(item => [item.segment_index, item.song_name]), [[18, '中华墨水娘'], [22, '中华铄金娘']]);
  assert.deepEqual(corrected.cutsDocument.items.map(item => item.clip_bvid).sort(), ['BV165YJ6gEUy', 'BV1ceYE6BEPo'].sort());
  assert.equal(corrected.cutsDocument.items.some(item => item.clip_bvid === 'BV1qfYJ6gEm8'), false);
  const current = importCuratedBatch({ segmentsDocument: corrected.segmentsDocument, cutsDocument: corrected.cutsDocument, batch });
  assert.equal(current.insertedSegments.length, 0);
  assert.equal(current.cutsChanged, false);

  const partialSegments = structuredClone(corrected.segmentsDocument);
  partialSegments.segments[0].cut_link = oldCut.clip_url;
  const partialCuts = structuredClone(corrected.cutsDocument);
  partialCuts.items = partialCuts.items.filter(item => item.song_name !== '中华墨水娘');
  partialCuts.items.push(oldCut);
  const recovered = importCuratedBatch({ segmentsDocument: partialSegments, cutsDocument: partialCuts, batch });
  assert.equal(recovered.segmentsDocument.segments.find(item => item.segment_index === 18).cut_link, 'https://www.bilibili.com/video/BV165YJ6gEUy/');
  assert.equal(recovered.cutsDocument.items.some(item => item.clip_bvid === 'BV1qfYJ6gEm8'), false);
  assert.equal(recovered.cutsDocument.items.some(item => item.clip_bvid === 'BV165YJ6gEUy'), true);

  const wrong = structuredClone(initial);
  wrong.segmentsDocument.segments[0].song_name = '另一首歌';
  assert.throws(() => importCuratedBatch(wrong), /expected 中华铄金娘 or 中华墨水娘/u);
  assert.throws(() => importCuratedBatch({ ...initial, segmentsDocument: { segments: [] } }), /requires exactly one fact/u);
});

test('Bilibili collection cuts point to their exact chapter while standalone cuts stay bare', () => {
  const source = 'https://www.bilibili.com/video/BV1collection/?spm_id_from=test#fragment';
  assert.equal(canonicalizeBilibiliCutUrl(source, 'collection', 18), 'https://www.bilibili.com/video/BV1collection/?p=18');
  assert.equal(canonicalizeBilibiliCutUrl(source, 'collection-chapter', 22), 'https://www.bilibili.com/video/BV1collection/?p=22');
  assert.equal(canonicalizeBilibiliCutUrl('https://www.bilibili.com/video/BV1collection/?p=13&spm_id_from=test#frag', 'collection', 12), 'https://www.bilibili.com/video/BV1collection/?p=13');
  assert.equal(canonicalizeBilibiliCutUrl('https://www.bilibili.com/video/BV1single/?p=18#stale', 'single', 18), 'https://www.bilibili.com/video/BV1single/');
  const invalidStandalone = {
    clip_date: '2026-09-09', song_name: '错误单集', clip_url: 'https://www.bilibili.com/video/BV1single/?p=18', clip_kind: 'single',
    duplicate_key: '2026-09-09::错误单集', duplicate_status: 'primary',
  };
  assert.match(validateCuts([invalidStandalone])[0], /standalone Bilibili cut must not contain/u);
  const mismatchedChapterNote = {
    clip_date: '2026-12-01', song_name: '踏浪', clip_url: 'https://www.bilibili.com/video/BV1YQ1vzWEz7/?p=12', clip_kind: 'collection',
    duplicate_key: '2026-12-01::踏浪', duplicate_status: 'primary', notes: 'P13',
  };
  assert.match(validateCuts([mismatchedChapterNote])[0], /notes \(P13\) disagrees with clip_url chapter \?p=12/u);
});

test('curated cuts require one canonical nested cut kind', () => {
  const args = {
    segmentsDocument: { segments: [] },
    cutsDocument: structuredClone(emptyCuts),
    batch: { live: { date: '2026-09-09', liveId: 'cut-kind-test' }, songs: [{ songName: '歌', cut: { url: 'https://www.bilibili.com/video/BV1test/' } }] },
  };
  assert.throws(() => importCuratedBatch(args), /cut must declare kind/u);
  args.batch.songs[0].cut.kind = 'collections';
  assert.throws(() => importCuratedBatch(args), /unsupported kind collections/u);
  delete args.batch.songs[0].cut;
  args.batch.songs[0].cutLink = 'https://www.bilibili.com/video/BV1test/';
  args.batch.songs[0].cutKind = 'collection';
  assert.throws(() => importCuratedBatch(args), /nested cut object/u);
});

test('curated replace-existing audio actions require reviewed provenance and a stable target', () => {
  const args = {
    segmentsDocument: { segments: [] },
    cutsDocument: structuredClone(emptyCuts),
    batch: { live: { date: '2026-09-09', liveId: 'audio-action-test' }, songs: [{ songName: '歌', audioAction: 'replace-exsting', cut: curatedCut('BV1replacement') }] },
  };
  assert.throws(() => importCuratedBatch(args), /unsupported audioAction replace-exsting/u);
  args.batch.songs[0].audioAction = 'replace-existing';
  assert.throws(() => importCuratedBatch(args), /audioReplacementReason/u);
  Object.assign(args.batch.songs[0], {
    audioReplacementReason: 'reviewed',
    audioSha256: 'a'.repeat(64),
    audioBytes: 123,
    audioTarget: 'assets/audio/song_1.m4a',
    cut: { url: 'https://www.bilibili.com/video/BV1replacement/', bvid: 'BV1replacement', kind: 'single' },
  });
  assert.doesNotThrow(() => importCuratedBatch(args));
});

test('performance dedupe normalizes width, case, and whitespace but keeps different dates', () => {
  assert.equal(performanceKey('2026-09-01', ' Ｆｌｙ   My Wings '), performanceKey('2026-09-01', 'fly my wings'));
  assert.notEqual(performanceKey('2026-09-01', '同一首歌'), performanceKey('2026-09-02', '同一首歌'));
});

test('curated import is idempotent per date and song', () => {
  const documents = {
    segmentsDocument: { roomKey: 'xiaosonglu', roomId: '1727071052', updatedAt: '2026-01-01T00:00:00.000Z', segments: [segment('2026-09-01', '同一首歌', { replay_id: 'live:abc' })] },
    cutsDocument: structuredClone(emptyCuts),
  };
  const batch = {
    live: { liveId: 'abc', date: '2026-09-01', title: '测试' },
    songs: [
      { songName: ' 同一首歌 ', cut: curatedCut('BV1existing') },
      { songName: '新歌', startTime: '00:05:00', cut: curatedCut('BV1new') },
    ],
  };
  const first = importCuratedBatch({ ...documents, batch, now: '2026-09-02T00:00:00.000Z' });
  assert.deepEqual(first.skipped, ['2026-09-01::同一首歌']);
  assert.equal(first.insertedSegments.length, 2);
  const second = importCuratedBatch({ segmentsDocument: first.segmentsDocument, cutsDocument: first.cutsDocument, batch, now: '2026-09-03T00:00:00.000Z' });
  assert.equal(second.insertedSegments.length, 0);
  assert.equal(second.skipped.length, 2);
});

test('idempotent curated import recovers a missing cut ledger after a partial write', () => {
  const cutUrl = 'https://www.bilibili.com/video/BV1partialwrite/';
  const batch = {
    live: { liveId: 'partial-write', date: '2026-09-04', title: 'partial write' },
    songs: [{ segmentIndex: 1, songName: '待恢复歌切', cut: { url: cutUrl, bvid: 'BV1partialwrite', kind: 'single' } }],
  };
  const segmentsDocument = {
    segments: [segment('2026-09-04', '待恢复歌切', { replay_id: 'live:partial-write', segment_index: 1, cut_link: '' })],
  };
  const recovered = importCuratedBatch({ segmentsDocument, cutsDocument: structuredClone(emptyCuts), batch });
  assert.equal(recovered.insertedSegments.length, 1);
  assert.equal(recovered.segmentsDocument.segments[0].cut_link, cutUrl);
  assert.equal(recovered.insertedCuts.length, 1);
  assert.equal(recovered.cutsChanged, true);
  assert.equal(recovered.insertedCuts[0].clip_url, cutUrl);
  const replayed = importCuratedBatch({ segmentsDocument: recovered.segmentsDocument, cutsDocument: recovered.cutsDocument, batch });
  assert.equal(replayed.insertedCuts.length, 0);
  assert.equal(replayed.cutsChanged, false);
});

test('derived data counts repeat performances on different dates', () => {
  const segmentsDocument = {
    updatedAt: '2026-09-02T00:00:00.000Z',
    segments: [segment('2026-09-01', '复唱曲'), segment('2026-09-02', '复唱曲', { start_time: '00:03:00' })],
  };
  const data = buildDerivedData({
    segmentsDocument,
    cutsDocument: structuredClone(emptyCuts),
    overridesDocument: { bySongName: {} },
    currentCatalog: { songs: [] },
    currentCutInfo: { cuts: {} },
  });
  assert.equal(data.song_catalog.songs[0].sing_count, 2);
  assert.equal(data.song_catalog.songs[0].last_sing_at, '2026-09-02');
  assert.equal(data.song_details.bySongKey['复唱曲'].total_count, 2);
  assert.deepEqual(Object.keys(data.history_index.byDate), ['2026-09-01', '2026-09-02']);
});

test('validators reject duplicate performances and duplicate primary cuts', () => {
  assert.equal(validateSegments([segment('2026-09-01', '歌'), segment('2026-09-01', ' 歌 ', { segment_index: 2 })]).length, 1);
  const cut = {
    clip_date: '2026-09-01', song_name: '歌', clip_url: 'https://example.test/1', clip_kind: 'single',
    duplicate_key: '2026-09-01::歌', duplicate_status: 'primary',
  };
  assert.equal(validateCuts([cut, { ...cut, clip_url: 'https://example.test/2' }]).length, 1);
});

test('live discovery includes the baseline day and retries only non-terminal live IDs', () => {
  const startDate = Date.parse('2026-09-03T08:00:00Z');
  const live = (liveId, extra = {}) => ({
    liveId, startDate, stopDate: startDate + 60_000,
    isFinish: true, isFull: true, isMerged: true, title: liveId, ...extra,
  });
  const state = {
    baselineDate: '2026-09-03',
    processedLives: [
      { liveId: 'done', decision: 'no-songs' },
      { liveId: 'retry', decision: 'fetch-error' },
      { liveId: 'review', decision: 'review-needed' },
    ],
  };
  const found = discoverFromLives({
    lives: [live('done'), live('retry'), live('review'), live('new')],
    state,
    segmentsDocument: { segments: [segment('2026-09-03', '基线歌')] },
  });
  assert.deepEqual(found.unrecorded.map(item => item.liveId), ['retry', 'new']);
  assert.deepEqual(found.pendingReview.map(item => item.liveId), ['review']);
});

test('split curated imports preserve prior song keys and same-name review coordinates', () => {
  const firstReviews = collectSameNameReviews([{ songName: '复唱曲', sameNameReview: { decision: 'confirmed-repeat', evidenceUrl: 'https://www.bilibili.com/video/BV1evidence1/', notes: '第一批审核' } }]);
  assert.equal(firstReviews[0].segmentIndex, 1);
  const existing = { importedSongKeys: ['2026-09-09::第一首'], sameNameReviews: firstReviews };
  const secondReviews = collectSameNameReviews([{ segmentIndex: 3, songName: '另一复唱曲', sameNameReview: { decision: 'confirmed-repeat', evidenceUrl: 'https://www.bilibili.com/video/BV1evidence2/', notes: '第二批审核' } }]);
  const merged = mergeLiveImportEvidence(existing, ['2026-09-09::第二首'], secondReviews, '2026-09-09');
  assert.deepEqual(new Set(merged.importedSongKeys), new Set(['2026-09-09::第一首', '2026-09-09::第二首']));
  assert.deepEqual(merged.sameNameReviews.map(item => item.segmentIndex), [1, 3]);
});

test('ingestion-state terminal review is idempotent while preserving fetch checkpoints', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xsl-state-'));
  const output = join(directory, 'state.json');
  const initial = {
    schemaVersion: 1,
    baselineDate: '2026-09-03',
    updatedAt: '2026-09-08T00:00:00.000Z',
    processedLives: [{ liveId: 'live', decision: 'review-needed', nextOffset: 500, scannedAt: '2026-09-08T00:00:00.000Z' }],
  };
  try {
    const first = await upsertLiveState(output, initial, { liveId: 'live', decision: 'imported', importedSongKeys: ['2026-09-03::歌'] }, { write: true });
    assert.equal(first.changed, true);
    assert.equal(first.entry.nextOffset, 500);
    const second = await upsertLiveState(output, first.state, { liveId: 'live', decision: 'imported', importedSongKeys: ['2026-09-03::歌'] }, { write: true });
    assert.equal(second.changed, false);
    assert.equal(second.entry.reviewedAt, first.entry.reviewedAt);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('danmaku fetch decodes the full MessagePack archive, dedupes text records and reuses the complete artifact', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xsl-danmaku-'));
  const output = join(directory, 'cached.json');
  const startDate = Date.parse('2026-09-03T08:00:00Z');
  const live = {
    liveId: 'live-checkpoint', title: '测试直播', isFinish: true, isFull: true, isMerged: true,
    startDate, stopDate: Date.parse('2026-09-03T09:00:00Z'),
  };
  // [channel, live, extra] with extra = [baseTimestamp, actors, emoticons, records] and
  // records = [deltaMs, type, actorIndex, uploadAccountId, subtype, payload].
  const archive = encodeMsgpack([
    [1891335475, '小松绿Viridis', 1727071052],
    [live.liveId, live.title, 'cover.jpg', startDate, live.stopDate, true, true, true, 7],
    [startDate + 500, [['uid-1', '观众甲']], [], [
      [0, 1, 1, 0, 1, ['【第一句足够长的歌词】']],
      [1_000, 1, 0, 0, 1, ['普通弹幕']],
      [0, 1, 0, 0, 1, ['普通弹幕']],
      [1_000, 1, 0, 0, 3, ['粉丝团灯牌']],
      [1_000, 1, 1, 0, 1, ['【第二句足够长的歌词】']],
      [1_000, 1, 0, 0, 9, ['录制开始']],
    ]],
  ]);
  try {
    let failedCalls = 0;
    await assert.rejects(fetchLiveDanmaku({
      liveId: live.liveId,
      live,
      output,
      fetcher: async () => { failedCalls += 1; throw new Error('simulated interruption'); },
    }), /simulated interruption/u);
    assert.equal(failedCalls, 1);
    await assert.rejects(readFile(output, 'utf8'), /ENOENT/u);

    const urls = [];
    const fetched = await fetchLiveDanmaku({
      liveId: live.liveId,
      live,
      output,
      fetcher: async url => { urls.push(url); return archive; },
    });
    assert.equal(urls.length, 1);
    assert.match(urls[0], /\/api\/v3\/lives\/live-checkpoint\/full\?include=extra&includeEnter=false$/u);
    assert.equal(fetched.reused, false);
    assert.equal(fetched.result.checkpoint.complete, true);
    assert.equal(fetched.result.checkpoint.nextOffset, 6);
    assert.equal(fetched.result.stats.fetchedRecords, 6);
    assert.equal(fetched.result.stats.textRecords, 3);
    assert.deepEqual(fetched.result.records.map(record => record.text), ['【第一句足够长的歌词】', '普通弹幕', '【第二句足够长的歌词】']);
    assert.deepEqual(fetched.result.records.map(record => record.ts - startDate), [500, 1500, 3500]);
    assert.equal(fetched.result.records[0].userName, '观众甲');
    assert.equal(fetched.result.records[1].offsetMs, 1500);
    assert.equal(fetched.result.source, 'danmakus-live-full-v3');
    assert.equal(JSON.parse(await readFile(output, 'utf8')).stats.textRecords, 3);

    let networkCalls = 0;
    const reused = await fetchLiveDanmaku({
      liveId: live.liveId,
      live,
      output,
      fetcher: async () => { networkCalls += 1; throw new Error('must not fetch'); },
    });
    assert.equal(reused.reused, true);
    assert.equal(networkCalls, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('parseLiveDateFromTitle parses standard, compact 3-digit and fallback pubdate dates', () => {
  assert.equal(parseLiveDateFromTitle('【小松绿Viridis】20261223歌切合集 绿神归来！', 1798040407), '2026-12-23');
  assert.equal(parseLiveDateFromTitle('【小松绿Viridis】2026-12-20 歌切', 1797784399), '2026-12-20');
  assert.equal(parseLiveDateFromTitle('2026年12月4日 唱点忘川风华录', 1796385600), '2026-12-04');
  assert.equal(parseLiveDateFromTitle('【小松绿Viridis】2026 124 歌切合集 唱点忘川风华录', Date.parse('2026-12-04T16:00:00Z') / 1000), '2026-12-04');
  assert.equal(parseLiveDateFromTitle('没有日期的标题', Date.parse('2026-12-23T15:40:07Z') / 1000), '2026-12-23');
});

test('discoverFromCutCollections filters recorded BVIDs, retries fetch-error and surfaces pendingReview', () => {
  const pub = Math.floor(Date.parse('2026-12-20T12:00:00Z') / 1000);
  const archives = [
    { bvid: 'BV1old0000001', title: '【小松绿Viridis】20260901歌切合集', pubdate: Math.floor(Date.parse('2026-09-01T12:00:00Z') / 1000) },
    { bvid: 'BV1state00001', title: '【小松绿Viridis】20261204歌切合集', pubdate: pub },
    { bvid: 'BV1replay0001', title: '【小松绿Viridis】20261205歌切合集', pubdate: pub },
    { bvid: 'BV1cutlink001', title: '【小松绿Viridis】20261206歌切合集', pubdate: pub },
    { bvid: 'BV1cutidx0001', title: '【小松绿Viridis】20261207歌切合集', pubdate: pub },
    { bvid: 'BV1review0001', title: '【小松绿Viridis】20261218歌切合集', pubdate: pub },
    { bvid: 'BV1retry00001', title: '【小松绿Viridis】20261220歌切合集', pubdate: pub },
    { bvid: 'BV1brandnew01', title: '【小松绿Viridis】20261223歌切合集', pubdate: pub + 86_400 },
  ];
  const state = {
    baselineDate: '2026-09-03',
    processedLives: [
      { liveId: 'cut-2026-12-04-BV1state00001', decision: 'imported' },
      { liveId: 'cut-2026-12-18-BV1review0001', decision: 'review-needed' },
      { liveId: 'cut-2026-12-20-BV1retry00001', decision: 'fetch-error' },
    ],
  };
  const segmentsDocument = {
    segments: [
      segment('2026-12-05', '歌甲', { replay_id: 'BV1replay0001' }),
      segment('2026-12-06', '歌乙', { replay_id: 'live:abc', cut_link: 'https://www.bilibili.com/video/BV1cutlink001/?p=2' }),
    ],
  };
  const cutsDocument = {
    items: [
      { clip_bvid: 'BV1cutidx0001', clip_url: 'https://www.bilibili.com/video/BV1cutidx0001/?p=1' },
    ],
  };
  const found = discoverFromCutCollections({ archives, state, segmentsDocument, cutsDocument });
  assert.deepEqual(found.unrecorded.map(item => item.bvid), ['BV1retry00001', 'BV1brandnew01']);
  assert.deepEqual(found.pendingReview.map(item => item.liveId), ['cut-2026-12-18-BV1review0001']);
});

test('buildCutCollectionCandidate extracts stream title, preserves numeric song names and builds page URLs', () => {
  assert.equal(suggestSongNameFromPart('1 迂回步／南北'), '迂回步／南北');
  assert.equal(suggestSongNameFromPart('1 5201314'), '5201314');
  assert.equal(suggestSongNameFromPart('5201314（原创版）'), '5201314（原创版）');
  assert.equal(suggestSongNameFromPart('18岁'), '18岁');

  assert.equal(
    extractLiveTitle({
      collectionTitle: '【小松绿Viridis】20261223歌切合集 绿神归来！',
      desc: '20261223 平静的夜晚\n小松绿Viridis',
      officialReplays: [{ title: '【直播回放】别的标题 2026年12月23日20点场' }],
    }),
    '平静的夜晚',
  );
  assert.equal(
    extractLiveTitle({
      collectionTitle: '【小松绿Viridis】20261223歌切合集 绿神归来！',
      desc: '无日期描述',
      officialReplays: [{ title: '【直播回放】平静的夜晚 2026年12月23日20点场' }],
    }),
    '平静的夜晚',
  );
  assert.equal(
    extractLiveTitle({
      collectionTitle: '【小松绿Viridis】20261223歌切合集 绿神归来！',
      desc: '',
      officialReplays: [],
    }),
    '【小松绿Viridis】20261223歌切合集 绿神归来！',
  );

  const pubdate = Date.parse('2026-12-23T15:40:07Z') / 1000;
  const candidate = buildCutCollectionCandidate({
    archive: { bvid: 'BV1puUXzoEc1', title: '【小松绿Viridis】20261223歌切合集 绿神归来！', pubdate },
    detail: {
      bvid: 'BV1puUXzoEc1',
      title: '【小松绿Viridis】20261223歌切合集 绿神归来！',
      desc: '20261223 平静的夜晚\n小松绿Viridis',
      pubdate,
      owner: { mid: 361336437, name: 'Mintolu' },
      pages: [
        { page: 1, cid: 111, part: '1 5201314', duration: 234 },
        { page: 2, cid: 222, part: '5201314（原创版）', duration: 231 },
      ],
    },
    officialReplays: [
      { bvid: 'BV1A2SszQE8r', title: '【直播回放】平静的夜晚 2026年12月23日20点场', pubdate, date: '2026-12-23' },
    ],
  });
  assert.equal(candidate.schemaVersion, 2);
  assert.equal(candidate.source, 'bilibili-song-cut-collection');
  assert.equal(candidate.live.liveId, 'cut-2026-12-23-BV1puUXzoEc1');
  assert.equal(candidate.live.title, '平静的夜晚');
  assert.equal(candidate.stats.candidateClusters, 2);
  assert.equal(candidate.stats.pageCount, 2);
  assert.equal(candidate.pages[0].suggestedSongName, '5201314');
  assert.equal(candidate.pages[0].cutUrl, 'https://www.bilibili.com/video/BV1puUXzoEc1/?p=1');
  assert.equal(candidate.pages[1].suggestedSongName, '5201314（原创版）');
  assert.equal(candidate.pages[1].cutUrl, 'https://www.bilibili.com/video/BV1puUXzoEc1/?p=2');
});
