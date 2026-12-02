import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { applyFuzzyBatch, currentAlignmentFingerprint } from '../apply_live_lyrics_alignment.mjs';
import { loadProtectionInventory } from '../export_lyrics_alignment_protection.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fuzzy-publication-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (relative, content) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive:true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  };
  const origin = 'https://fixture.invalid';
  put('scripts/align_live_lyrics_fuzzy.py', '# fake fixture generator\n');
  put('js/app.js', 'const DERIVATIVE_TRACKS = [\n].map(([songName');
  const songs = [1,2,3].map(id => ({ song_id:id, song_name:`Song ${id}`, row_key:`row-${id}` }));
  put('data/xiaosonglu/song_catalog.json', {songs});
  const audios = {}, index = [], entries = [], observations = [];
  for (const { song_id:songId, song_name:songName, row_key:rowKey } of songs) {
    const key = `song-${songId}`, sourceId = 40 + songId, audioSha256 = 'a'.repeat(64);
    const url = `assets/audio/${songId}.m4a`, sourcePath = `sources/${sourceId}.json`;
    const sourceUrl = `https://music.163.com/#/song?id=${sourceId}`;
    const source = {platform:'netease',id:sourceId,track:{id:sourceId},url:sourceUrl,
      lrc:'[00:01]lyric text',lines:Array.from({length:6},(_,i)=>({t:1+i*4,text:`lyric text ${i}`}))};
    const sourceRaw = JSON.stringify(source);
    put(`data/lyrics/${sourcePath}`, sourceRaw);
    put(`data/lyrics/tracks/${key}.json`, {schemaVersion:1,key,songId,songName,rowKey,
      audio:{url,sha256:audioSha256},match:{status:'matched',sourceId,sourcePath,sourceUrl,
        selected:{id:sourceId,titleScore:1,artistMatch:true}},alignment:{status:'pending_asr',offsetSeconds:null,humanVerified:false}});
    audios[rowKey] = url;
    index.push({key,songId,songName,path:`tracks/${key}.json`,matchStatus:'matched',alignmentStatus:'pending_asr',sourceId,audioSha256});
    const identity = { key,rowKey,sourceId,audioSha256 };
    const lines = source.lines.slice(0,5).map(({t,text},sourceIndex)=>({sourceIndex,sourceTime:t,sourceText:text,
      audioStart:t+2,audioEnd:t+(sourceIndex===1?2.05:3),kind:sourceIndex===1?'interpolated':'observed',similarity:sourceIndex===1?null:.9}));
    entries.push({key,candidate:{...identity,kind:'live_fuzzy_alignment_candidates',schemaVersion:1,
      alignmentAlgorithmVersion:3,alignmentGeneratorSha256:currentAlignmentFingerprint(root,3),
      sourceSha256:createHash('sha256').update(sourceRaw).digest('hex'),model:'whisper-medium',humanVerified:false,
      publicationEligible:false,durationSeconds:30,sections:[{score:5,observedCount:4,sourceStart:0,sourceEnd:4,lines}]}});
    observations.push({...identity, status:'positively_empty_current',eligible:true,protected:false,record:null});
  }
  put('data/xiaosonglu/audio_index.json',{audios});
  put('data/lyrics/index.json',{count:index.length,processed:index.length,tracks:index});
  const inventory = loadProtectionInventory(root);
  const snapshot = {kind:'lyrics-alignment-protection',schemaVersion:1,origin,inventory,tracks:observations};
  const readTrack = key => JSON.parse(fs.readFileSync(path.join(root,`data/lyrics/tracks/${key}.json`)));
  const eligible = key => ({inventorySha256:inventory.sha256,result:observations.find(result=>result.key===key)});
  return {root,origin,entries,snapshot,duration:()=>30,readTrack,put,eligible};
}

test('V3 batch rechecks all tracks before writing and refreshes derived data once', async t => {
  const f = fixture(t);
  const checked = [], refreshed = [];
  const results = await applyFuzzyBatch({...f, protection:async ({key})=>{
    for (const {key} of f.entries) assert.equal(f.readTrack(key).alignment.status,'pending_asr');
    checked.push(key);
    const check = f.eligible(key);
    return key==='song-2' ? {...check,result:{...check.result,status:'protected_shared',eligible:false,
      protected:true,record:{offsetSeconds:0}}} : check;
  }, refresh:script=>{
    refreshed.push(script);
    assert.equal(f.readTrack('song-1').alignment.liveSectionAlignment.lines[1].kind,'interpolated');
    assert.equal(f.readTrack('song-3').alignment.liveSectionAlignment.lines.length,5);
  }});
  assert.deepEqual(checked,['song-1','song-2','song-3']);
  assert.deepEqual(refreshed,['report_song_lyrics.mjs']);
  assert.deepEqual(results.map(item=>item.published),[true,false,true]);
  assert.equal(f.readTrack('song-2').alignment.status,'pending_asr');
});

test('V3 batch rejects unbounded interpolation and rechecks actual source bytes after GET', async t => {
  const f = fixture(t);
  f.entries[0].candidate.sections[0].lines[1].audioStart = 7.5;
  const results = await applyFuzzyBatch({...f, protection:async ({key})=>{
    assert.notEqual(key,'song-1');
    if (key==='song-2') f.put('data/lyrics/sources/42.json','{}');
    return f.eligible(key);
  }, dryRun:true, refresh:()=>assert.fail('dry run must not refresh')});
  assert.match(results[0].error,/interpolation/);
  assert.match(results[1].error,/source changed/i);
  assert.equal(results[2].status,'validated_unpublished');
  for (const {key} of f.entries) assert.equal(f.readTrack(key).alignment.status,'pending_asr');
});

test('V3 batch rejects stale protection inventory before track rechecks', async t => {
  const f = fixture(t);
  const track = f.readTrack('song-1');
  f.put('data/lyrics/tracks/song-1.json', {...track, unrelated:true});
  await assert.rejects(applyFuzzyBatch({...f, protection:()=>assert.fail('stale inventory must stop the batch')}),/inventory/);
});
