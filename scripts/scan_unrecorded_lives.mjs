#!/usr/bin/env node
import { basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { loadIngestionState, upsertLiveState } from './lib/ingestion-state.mjs';
import { fetchJson, isoDateInZone, parseArgs, readJson, withFileLock, writeJsonAtomic } from './lib/io.mjs';

const DEFAULT_SEASON_MID = '361336437'; // Mintolu (formerly 桐人今天睡大觉)
const DEFAULT_SEASON_ID = '9727175'; // 合集·小松绿完整歌切合集
const DEFAULT_REPLAY_MID = '1891335475'; // 小松绿Viridis
const DEFAULT_REPLAY_SERIES_ID = '5157111'; // 直播回放
const DEFAULT_PAGE_SIZE = 30;
const VIEW_REQUEST_DELAY_MS = 350;
const FETCHED_DECISIONS = new Set(['no-songs', 'review-needed', 'imported', 'deferred']);

const BILIBILI_HEADERS = {
  accept: 'application/json',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  referer: 'https://www.bilibili.com/',
};

function formatValidDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return '';
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function daysBetweenIsoDates(left, right) {
  const l = Date.parse(`${left}T00:00:00Z`);
  const r = Date.parse(`${right}T00:00:00Z`);
  if (!Number.isFinite(l) || !Number.isFinite(r)) return Number.POSITIVE_INFINITY;
  return Math.round((l - r) / 86_400_000);
}

export function extractBvid(value) {
  const match = String(value ?? '').match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10,})(?=$|[^0-9A-Za-z])/);
  return match ? match[1] : '';
}

export function parseLiveDateFromTitle(title, fallbackPubdateSec) {
  const text = String(title ?? '');
  const pubNum = Number(fallbackPubdateSec);
  const hasPubdate = Number.isFinite(pubNum) && pubNum > 0;
  const pubDateIso = hasPubdate ? isoDateInZone(pubNum * 1000) : '';

  const compact8 = text.match(/(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/);
  if (compact8) {
    const valid = formatValidDate(compact8[1], compact8[2], compact8[3]);
    if (valid) return valid;
  }

  const separated = text.match(/(?<!\d)(20\d{2})[-./年\s]+(0?[1-9]|1[0-2])[-./月\s]+(0?[1-9]|[12]\d|3[01])日?(?!\d)/);
  if (separated) {
    const valid = formatValidDate(separated[1], separated[2], separated[3]);
    if (valid) return valid;
  }

  const compact3 = text.match(/(?<!\d)(20\d{2})\s+(\d{3})(?!\d)/);
  if (compact3) {
    const year = compact3[1];
    const md = compact3[2];
    const candidates = [
      formatValidDate(year, md.slice(0, 2), md.slice(2)),
      formatValidDate(year, md.slice(0, 1), md.slice(1)),
    ].filter(Boolean);
    const unique = [...new Set(candidates)];
    if (unique.length === 1) return unique[0];
    if (unique.length > 1 && pubDateIso) {
      const scored = unique
        .map(date => {
          const diff = daysBetweenIsoDates(date, pubDateIso);
          return { date, diff, absDiff: Math.abs(diff) };
        })
        .filter(item => item.absDiff <= 14)
        .sort((a, b) => a.absDiff - b.absDiff || (a.diff <= 0 ? -1 : 1) - (b.diff <= 0 ? -1 : 1));
      if (scored.length) return scored[0].date;
    }
    if (unique.length > 0 && !pubDateIso) return unique[0];
  }

  return pubDateIso;
}

export function suggestSongNameFromPart(part) {
  const trimmed = String(part ?? '').trim();
  const match = trimmed.match(/^\d+[\s.、_-]+(.+)$/u);
  return match ? match[1].trim() : trimmed;
}

export function extractLiveTitle({ collectionTitle = '', desc = '', officialReplays = [] }) {
  const firstLine = String(desc ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean) ?? '';
  const descMatch = firstLine.match(/^\s*20\d{2}[-./年\s]*\d{1,2}[-./月\s]*\d{1,2}日?\s+(.+)$/u);
  if (descMatch && descMatch[1].trim()) return descMatch[1].trim();

  if (Array.isArray(officialReplays) && officialReplays.length === 1) {
    const cleaned = String(officialReplays[0]?.title ?? '')
      .replace(/^【直播回放】\s*/u, '')
      .replace(/\s+20\d{2}年\d{1,2}月\d{1,2}日(?:\d{1,2}点场)?\s*$/u, '')
      .trim();
    if (cleaned) return cleaned;
  }

  return String(collectionTitle ?? '').trim();
}

// Preserved for backward compatibility with historical danmaku discovery tests.
export function discoverFromLives({ lives, state, segmentsDocument, since = '' }) {
  const latestSegmentDate = segmentsDocument.segments.map(item => item.replay_date).filter(Boolean).sort().at(-1) ?? '';
  const baselineDate = since || state.baselineDate || latestSegmentDate;
  const byLiveId = new Map(state.processedLives.map(item => [item.liveId, item]));
  const pendingReview = state.processedLives.filter(item => item.decision === 'review-needed' || item.decision === 'deferred');
  const unrecorded = lives
    .filter(live => live.isFinish === true && live.isFull === true && live.isMerged === true)
    .map(live => ({ ...live, date: isoDateInZone(Number(live.startDate)) }))
    // Include the baseline day: liveId, not an exclusive date watermark, decides duplication.
    .filter(live => live.date >= baselineDate && !FETCHED_DECISIONS.has(byLiveId.get(live.liveId)?.decision))
    .sort((left, right) => Number(left.startDate) - Number(right.startDate));
  return { baselineDate, unrecorded, pendingReview };
}

export function discoverFromCutCollections({ archives, state, segmentsDocument, cutsDocument = { items: [] }, since = '' }) {
  const latestSegmentDate = (segmentsDocument?.segments ?? []).map(item => item.replay_date).filter(Boolean).sort().at(-1) ?? '';
  const baselineDate = since || state.baselineDate || latestSegmentDate;
  const processedLives = state?.processedLives ?? [];
  const pendingReview = processedLives.filter(item => item.decision === 'review-needed' || item.decision === 'deferred');

  const processedLiveIds = new Set();
  const recordedBvids = new Set();

  for (const item of processedLives) {
    if (!FETCHED_DECISIONS.has(item.decision)) continue;
    processedLiveIds.add(item.liveId);
    for (const candidate of [extractBvid(item.liveId), extractBvid(item.sourceBvid)]) {
      if (candidate) recordedBvids.add(candidate);
    }
  }
  for (const segment of segmentsDocument?.segments ?? []) {
    for (const candidate of [extractBvid(segment.replay_id), extractBvid(segment.cut_link)]) {
      if (candidate) recordedBvids.add(candidate);
    }
  }
  for (const cut of cutsDocument?.items ?? []) {
    for (const candidate of [extractBvid(cut.clip_bvid), extractBvid(cut.clip_url)]) {
      if (candidate) recordedBvids.add(candidate);
    }
  }

  const unrecorded = [];
  for (const archive of archives ?? []) {
    const bvid = extractBvid(archive?.bvid);
    if (!bvid) continue;
    const pubdate = Number(archive?.pubdate ?? 0);
    const date = parseLiveDateFromTitle(archive?.title, pubdate);
    if (!date || date < baselineDate) continue;
    const liveId = `cut-${date}-${bvid}`;
    if (processedLiveIds.has(liveId) || recordedBvids.has(bvid)) continue;
    unrecorded.push({
      ...archive,
      bvid,
      date,
      liveId,
      startDate: Number.isFinite(pubdate) && pubdate > 0 ? pubdate * 1000 : 0,
      stopDate: Number.isFinite(pubdate) && pubdate > 0 ? pubdate * 1000 : 0,
    });
  }

  unrecorded.sort((left, right) =>
    left.date.localeCompare(right.date)
    || Number(left.pubdate ?? 0) - Number(right.pubdate ?? 0)
    || left.bvid.localeCompare(right.bvid));

  return { baselineDate, unrecorded, pendingReview };
}

export function buildCutCollectionCandidate({ archive = {}, detail = {}, officialReplays = [], seasonId = Number(DEFAULT_SEASON_ID) }) {
  const bvid = extractBvid(detail.bvid ?? archive.bvid);
  const collectionTitle = String(detail.title ?? archive.title ?? '').trim();
  const pubdateSec = Number(detail.pubdate ?? archive.pubdate ?? 0);
  const pubdateMs = Number.isFinite(pubdateSec) && pubdateSec > 0 ? pubdateSec * 1000 : 0;
  const date = archive.date || parseLiveDateFromTitle(collectionTitle, pubdateSec);
  const liveId = archive.liveId || `cut-${date}-${bvid}`;

  const matchedReplays = (officialReplays ?? []).filter(replay => {
    const replayDate = replay?.date || parseLiveDateFromTitle(replay?.title, replay?.pubdate);
    return replayDate === date;
  });

  const liveTitle = extractLiveTitle({
    collectionTitle,
    desc: detail.desc ?? '',
    officialReplays: matchedReplays,
  });

  const rawPages = Array.isArray(detail.pages) ? detail.pages : [];
  const pages = rawPages.map((p, index) => {
    const pageNum = Number(p?.page ?? index + 1);
    const rawPart = String(p?.part ?? '');
    return {
      candidateIndex: index + 1,
      page: pageNum,
      cid: p?.cid ?? null,
      rawPart,
      suggestedSongName: suggestSongNameFromPart(rawPart),
      duration: Number(p?.duration ?? 0),
      cutUrl: `https://www.bilibili.com/video/${bvid}/?p=${pageNum}`,
    };
  });

  return {
    schemaVersion: 2,
    source: 'bilibili-song-cut-collection',
    generatedAt: new Date().toISOString(),
    live: {
      liveId,
      date,
      title: liveTitle,
      startDate: pubdateMs,
      stopDate: pubdateMs,
      replayId: bvid,
      replayTitle: collectionTitle,
      replayUrl: `https://www.bilibili.com/video/${bvid}/`,
      officialReplays: matchedReplays.map(replay => ({
        bvid: extractBvid(replay?.bvid),
        title: String(replay?.title ?? ''),
        date: replay?.date || parseLiveDateFromTitle(replay?.title, replay?.pubdate),
        pubdate: Number(replay?.pubdate ?? 0),
      })),
    },
    collection: {
      seasonId: Number(seasonId),
      bvid,
      title: collectionTitle,
      owner: detail.owner ? { mid: detail.owner.mid ?? null, name: String(detail.owner.name ?? '') } : null,
      pubdate: pubdateSec,
      desc: String(detail.desc ?? ''),
    },
    stats: {
      lyricLines: 0,
      lyricClusters: 0,
      reactionClusters: 0,
      pageCount: pages.length,
      candidateClusters: pages.length,
    },
    pages,
  };
}

async function fetchBilibiliJson(url, fetcher = fetchJson) {
  const payload = await fetcher(url, { headers: BILIBILI_HEADERS });
  if (!payload || payload.code !== 0) {
    const code = payload?.code ?? 'unknown';
    const message = payload?.message ?? 'unexpected response';
    throw new Error(`Bilibili API error for ${url}: code=${code} message=${message}`);
  }
  return payload;
}

async function fetchSeasonArchives({ mid, seasonId, baselineDate = '', fetcher = fetchJson }) {
  const seen = new Set();
  const collected = [];
  for (let page = 1; page <= 50; page += 1) {
    const url = `https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?mid=${encodeURIComponent(mid)}&season_id=${encodeURIComponent(seasonId)}&sort_reverse=true&page_num=${page}&page_size=${DEFAULT_PAGE_SIZE}`;
    const payload = await fetchBilibiliJson(url, fetcher);
    const items = Array.isArray(payload?.data?.archives) ? payload.data.archives : [];
    const total = Number(payload?.data?.page?.total ?? items.length);
    if (items.length === 0) break;
    let allBeforeBaseline = Boolean(baselineDate);
    for (const item of items) {
      const bvid = extractBvid(item?.bvid);
      if (!bvid || seen.has(bvid)) continue;
      seen.add(bvid);
      collected.push(item);
      const itemDate = parseLiveDateFromTitle(item?.title, item?.pubdate);
      if (!baselineDate || !itemDate || itemDate >= baselineDate) allBeforeBaseline = false;
    }
    if (collected.length >= total || allBeforeBaseline) break;
  }
  return collected;
}

async function fetchCollectionDetail(bvid, fetcher = fetchJson) {
  const url = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`;
  const payload = await fetchBilibiliJson(url, fetcher);
  const data = payload?.data;
  if (!data || data.bvid !== bvid) {
    throw new Error(`Bilibili view response mismatch for ${bvid}`);
  }
  return data;
}

async function fetchOfficialReplays({ mid, seriesId, fetcher = fetchJson }) {
  try {
    const url = `https://api.bilibili.com/x/series/archives?mid=${encodeURIComponent(mid)}&series_id=${encodeURIComponent(seriesId)}&sort=desc&pn=1&ps=${DEFAULT_PAGE_SIZE}`;
    const payload = await fetchBilibiliJson(url, fetcher);
    const items = Array.isArray(payload?.data?.archives) ? payload.data.archives : [];
    const replays = items
      .map(item => ({
        bvid: extractBvid(item?.bvid),
        title: String(item?.title ?? ''),
        pubdate: Number(item?.pubdate ?? 0),
        date: parseLiveDateFromTitle(item?.title, item?.pubdate),
      }))
      .filter(item => item.bvid && item.date);
    return { replays, warning: null };
  } catch (error) {
    return { replays: [], warning: error instanceof Error ? error.message : String(error) };
  }
}

async function runScan({ args, root, statePath, segmentsPath, cutsPath }) {
  let state = await loadIngestionState(statePath);
  const segmentsDocument = await readJson(segmentsPath);
  const cutsDocument = await readJson(cutsPath).catch(error => {
    if (error?.code === 'ENOENT') return { items: [] };
    throw error;
  });

  const seasonMid = String(args['season-mid'] ?? DEFAULT_SEASON_MID);
  const seasonId = String(args['season-id'] ?? DEFAULT_SEASON_ID);
  const replayMid = String(args['replay-mid'] ?? DEFAULT_REPLAY_MID);
  const replaySeriesId = String(args['replay-series-id'] ?? DEFAULT_REPLAY_SERIES_ID);
  const since = args.since ? String(args.since) : '';
  const latestSegmentDate = (segmentsDocument?.segments ?? []).map(item => item.replay_date).filter(Boolean).sort().at(-1) ?? '';
  const effectiveBaseline = since || state.baselineDate || latestSegmentDate;

  const [archives, replayRef] = await Promise.all([
    fetchSeasonArchives({ mid: seasonMid, seasonId, baselineDate: effectiveBaseline }),
    fetchOfficialReplays({ mid: replayMid, seriesId: replaySeriesId }),
  ]);

  const found = discoverFromCutCollections({ archives, state, segmentsDocument, cutsDocument, since });
  if (!state.baselineDate) state.baselineDate = found.baselineDate;

  const knownDates = new Set([
    ...(segmentsDocument?.segments ?? []).map(item => item.replay_date).filter(Boolean),
    ...(state.processedLives ?? []).filter(item => FETCHED_DECISIONS.has(item.decision)).map(item => item.date).filter(Boolean),
    ...found.unrecorded.map(item => item.date).filter(Boolean),
  ]);
  const recentOfficialReplaysWithoutCut = replayRef.replays
    .filter(replay => (!latestSegmentDate || replay.date >= latestSegmentDate) && !knownDates.has(replay.date))
    .sort((a, b) => a.date.localeCompare(b.date) || a.bvid.localeCompare(b.bvid));

  const limit = Number(args.limit ?? 10);
  const selected = found.unrecorded.slice(0, limit);
  const scanned = [];
  const failures = [];

  if (args.write === true) {
    for (let index = 0; index < selected.length; index += 1) {
      const item = selected[index];
      const base = {
        liveId: item.liveId,
        date: item.date,
        title: String(item.title ?? ''),
        startDate: Number(item.startDate ?? 0),
        stopDate: Number(item.stopDate ?? 0),
      };
      try {
        if (index > 0) await delay(VIEW_REQUEST_DELAY_MS);
        const detail = await fetchCollectionDetail(item.bvid);
        const candidate = buildCutCollectionCandidate({
          archive: item,
          detail,
          officialReplays: replayRef.replays,
          seasonId: Number(seasonId),
        });
        const candidatePath = resolve(root, 'data/xiaosonglu', `_candidate_${item.date}_${item.bvid}.json`);
        await writeJsonAtomic(candidatePath, candidate);
        const pageCount = candidate.pages.length;
        const entry = {
          ...base,
          title: candidate.live.title || base.title,
          startDate: candidate.live.startDate || base.startDate,
          stopDate: candidate.live.stopDate || base.stopDate,
          source: 'bilibili-song-cut-collection',
          sourceBvid: item.bvid,
          candidateFile: basename(candidatePath),
          fetchComplete: true,
          pageCount,
          lyricLineCount: 0,
          candidateClusterCount: pageCount,
          decision: pageCount > 0 ? 'review-needed' : 'no-songs',
          importedSongKeys: [],
          notes: pageCount > 0
            ? `来源 B 站歌切合集 ${item.bvid}，共 ${pageCount} 个分 P，待人工/Agent 复核歌名、标签与音轨后入库。`
            : `来源 B 站歌切合集 ${item.bvid}，未发现分 P，自动标记为无歌。`,
        };
        const updated = await upsertLiveState(statePath, state, entry, { write: true });
        state = updated.state;
        scanned.push(updated.entry);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const current = state.processedLives.find(existing => existing.liveId === item.liveId) ?? {};
        const updated = await upsertLiveState(statePath, state, {
          ...current,
          ...base,
          source: 'bilibili-song-cut-collection',
          sourceBvid: item.bvid,
          decision: 'fetch-error',
          notes: `可重试歌切合集拉取失败：${message}`,
        }, { write: true });
        state = updated.state;
        failures.push({ liveId: item.liveId, bvid: item.bvid, error: message });
      }
    }
  }

  const currentPending = state.processedLives.filter(item => item.decision === 'review-needed' || item.decision === 'deferred');
  console.log(JSON.stringify({
    ok: failures.length === 0,
    mode: args.write ? 'write' : 'discover-only',
    source: 'bilibili-song-cut-collection',
    season: { mid: seasonMid, seasonId, archiveCount: archives.length },
    replayReferenceWarning: replayRef.warning,
    recentOfficialReplaysWithoutCut,
    baselineDate: found.baselineDate,
    discoveredCount: found.unrecorded.length,
    selectedCount: selected.length,
    discovered: found.unrecorded.map(item => ({
      liveId: item.liveId,
      bvid: item.bvid,
      date: item.date,
      title: item.title,
      startDate: item.startDate,
    })),
    scanned,
    failures,
    pendingReview: currentPending,
    statePath,
  }, null, 2));
  if (failures.length) process.exitCode = 2;
  else if (currentPending.length) process.exitCode = 3;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolve(String(args.root ?? '.'));
  const statePath = resolve(root, String(args.state ?? 'data/xiaosonglu/ingestion_state.json'));
  const segmentsPath = resolve(root, 'data/xiaosonglu/replay_song_segments.json');
  const cutsPath = resolve(root, 'data/xiaosonglu/song_cut_index.json');
  if (args.write === true) {
    const lockPath = resolve(root, 'data/xiaosonglu/_ingestion_scan.lock');
    await withFileLock(lockPath, () => runScan({ args, root, statePath, segmentsPath, cutsPath }));
  } else {
    await runScan({ args, root, statePath, segmentsPath, cutsPath });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(`[scan-unrecorded-lives] ${error.stack ?? error}`);
    process.exitCode = 1;
  });
}
