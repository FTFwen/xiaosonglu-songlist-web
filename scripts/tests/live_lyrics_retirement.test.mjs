import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { retireStaleLocalAlignments } from '../reconcile_live_lyrics_alignment.mjs';
import { currentAlignmentFingerprint } from '../live_lyrics_fingerprint.mjs';
import { runNewSongLiveAlignment } from '../new_song_live_alignment.mjs';

function rootFixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'live-retire-'));
  fs.mkdirSync(path.join(root,'data/lyrics/tracks'),{recursive:true});fs.mkdirSync(path.join(root,'scripts'),{recursive:true});
  for(const name of ['live_lyrics_segments.py','align_live_lyrics_sections.py','align_live_lyrics_fuzzy.py'])fs.writeFileSync(path.join(root,'scripts',name),'fixture '+name);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;
}
function staleTrack(key='song-1') {
  return {key,derivative:false,alignment:{status:'asr_local_section_candidate',humanVerified:false,offsetSeconds:2,audioDurationSeconds:30,
    liveSectionAlignment:{schemaVersion:1,humanVerified:false,lines:[{sourceText:'old wrong line'}]}}};
}
function write(root,track){fs.writeFileSync(path.join(root,`data/lyrics/tracks/${track.key}.json`),JSON.stringify(track));}

test('retirement removes only stale machine fields and preserves legacy calibration',t=>{
  const root=rootFixture(t),stale=staleTrack();write(root,stale);
  const currentKey='song-2',current=staleTrack(currentKey);current.alignment.liveSectionAlignment={alignmentAlgorithmVersion:2,alignmentGeneratorSha256:currentAlignmentFingerprint(root),humanVerified:false};write(root,current);
  const results=retireStaleLocalAlignments({root});
  assert.equal(results.find(x=>x.key==='song-1').status,'stale_retired');assert.equal(results.find(x=>x.key==='song-2').status,'current');
  const saved=JSON.parse(fs.readFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),'utf8'));
  assert.equal(saved.alignment.liveSectionAlignment,undefined);assert.equal(saved.alignment.audioDurationSeconds,undefined);
  assert.equal(saved.alignment.offsetSeconds,2);assert.equal(saved.alignment.status,'spotcheck_review_required');assert.equal(saved.alignment.humanVerified,false);
});

test('an old local draft plus review-required new batch leaves no old local timing',t=>{
  const root=rootFixture(t);write(root,staleTrack('song-8'));const calls=[];
  const runner=(command,args)=>{
    calls.push([command,...args]);
    if(command==='git'){
      if(args[0]==='rev-parse')return {status:0,stdout:'head\n',stderr:''};
      if(args[0]==='diff')return {status:0,stdout:'data/lyrics/tracks/song-8.json\0',stderr:''};
      if(args[0]==='ls-files')return {status:0,stdout:'',stderr:''};
      if(args[0]==='cat-file')return {status:1,stdout:'',stderr:'absent from HEAD'};
    }
    if(command==='python'&&args[0]==='--version')return {status:0,stdout:'Python 3.11.0',stderr:''};
    if(command==='ffmpeg'||args.includes('--help'))return {status:0,stdout:'',stderr:''};
    if(command==='python'&&args[0]==='scripts/align_live_lyrics_fuzzy.py'){
      const file=path.join(root,'.tmp/live-lyrics-alignment/fuzzy-summary.json');fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,JSON.stringify({schemaVersion:1,kind:'live_section_batch_unpublished',model:'whisper-medium',requested:1,humanVerified:false,publicationPerformed:false,tracks:[{key:'song-8',status:'review_required'}]}));
      return {status:0,stdout:'',stderr:''};
    }
    return {status:0,stdout:'',stderr:''};
  };
  const result=runNewSongLiveAlignment({root,requestedKeys:['song-8'],runner});
  assert.equal(result.retiredStaleCount,1);assert.equal(result.appliedCount,0);assert.equal(result.secondDeploymentRequired,true);
  const saved=JSON.parse(fs.readFileSync(path.join(root,'data/lyrics/tracks/song-8.json'),'utf8'));
  assert.equal(saved.alignment.liveSectionAlignment,undefined);assert.equal(saved.alignment.status,'spotcheck_review_required');
  assert.ok(calls.some(call=>call.join(' ').includes("discover -s scripts/tests -p test*live_lyrics*.py")));
});

test('retirement keeps current V3 and retires stale V3 independently of V2', t => {
  const root = rootFixture(t);
  for (const [key, version, fingerprint] of [
    ['song-1', 2, currentAlignmentFingerprint(root, 2)],
    ['song-2', 3, currentAlignmentFingerprint(root, 3)],
    ['song-3', 3, 'b'.repeat(64)]
  ]) {
    const track = staleTrack(key);
    Object.assign(track.alignment.liveSectionAlignment, {
      alignmentAlgorithmVersion: version, alignmentGeneratorSha256: fingerprint
    });
    write(root, track);
  }
  const results = retireStaleLocalAlignments({ root });
  assert.deepEqual(results.map(result => [result.key, result.status]), [
    ['song-1', 'current'], ['song-2', 'current'], ['song-3', 'stale_retired']
  ]);
});
