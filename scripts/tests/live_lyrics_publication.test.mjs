import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { publicationCandidate, candidateSelection, applyLiveAlignment, currentAlignmentFingerprint } from '../apply_live_lyrics_alignment.mjs';

const source={platform:'netease',id:42,track:{id:42},url:'https://music.163.com/#/song?id=42',lrc:'[00:01]first complete lyric\n[00:10]middle omitted lyric\n[00:20]last complete lyric',lines:[{t:1,text:'first complete lyric'},{t:10,text:'middle omitted lyric'},{t:20,text:'last complete lyric'}]};
function fixture() {
  return {schemaVersion:1,key:'song-1',songId:1,songName:'Fixture',rowKey:'Fixture',derivative:false,
    audio:{url:'assets/audio/fixture.m4a',sha256:crypto.createHash('sha256').update('audio').digest('hex')},
    match:{status:'matched',sourceId:42,sourcePath:'sources/42.json',sourceUrl:source.url,selected:{id:42,titleScore:1,artistMatch:true}},
    alignment:{status:'pending_asr',offsetSeconds:null,humanVerified:false}};
}
function candidate(track) {
  const line=(index,a,b)=>({sourceIndex:index,sourceTime:source.lines[index].t,sourceText:source.lines[index].text,
    sourceTextFull:source.lines[index].text,audioStart:a,audioEnd:b,coarseAsrStart:a,coarseAsrEnd:b,
    coarseBoundaryErrorSeconds:0,asrSimilarity:.95,tokenProbabilityMedian:.9,status:'review_candidate',reasons:[]});
  return {schemaVersion:1,kind:'live_section_alignment_candidates',model:'whisper-medium',key:track.key,
    rowKey:track.rowKey,audioSha256:track.audio.sha256,sourceId:track.match.sourceId,humanVerified:false,
    publicationEligible:false,alignmentAlgorithmVersion:2,alignmentGeneratorSha256:currentAlignmentFingerprint(),
    sections:[{discovered:{status:'candidate',distinctTextCount:2},groups:[{lines:[line(0,3,5),line(2,22,24)]}]}]};
}
function files(t,track) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'live-lyrics-publication-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'data/lyrics/tracks'),{recursive:true});
  fs.mkdirSync(path.join(root,'data/lyrics/sources'),{recursive:true});
  fs.writeFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),JSON.stringify(track));
  fs.writeFileSync(path.join(root,'data/lyrics/sources/42.json'),JSON.stringify(source));
  return root;
}
const eligible=async()=>({result:{status:'positively_empty_current',eligible:true}});
const dryRun={dryRun:true,duration:()=>30};

test('only distinct, ordered, known source lines enter a local candidate',()=>{
  const track=fixture(),lines=publicationCandidate(candidate(track),track,source);
  assert.deepEqual(lines.map(line=>line.sourceIndex),[0,2]);
  assert.equal(lines.some(line=>line.sourceIndex===1),false);
  const c=candidate(track);c.sections[0].groups[0].lines[1].audioStart=2.5;c.sections[0].groups[0].lines[1].audioEnd=4;
  assert.throws(()=>publicationCandidate(c,track,source),/order/);
});

test('stale generator evidence and reused ASR occurrences are rejected',()=>{
  const track=fixture(),stale=candidate(track);stale.alignmentGeneratorSha256='0'.repeat(64);
  assert.throws(()=>publicationCandidate(stale,track,source),/identity|contract/);
  const duplicate=candidate(track),second=duplicate.sections[0].groups[0].lines[1];
  second.audioStart=6;second.audioEnd=8;second.coarseAsrStart=3;second.coarseAsrEnd=5;
  assert.throws(()=>publicationCandidate(duplicate,track,source),/ASR occurrence/);
});

test('source index and original text remain bound after metadata filtering',()=>{
  const track=fixture(),c=candidate(track);
  c.sections[0].groups[0].lines[0].sourceIndex=1;
  assert.throws(()=>publicationCandidate(c,track,source),/Source line identity/);
});

test('low-confidence or implausibly long candidates do not get published',()=>{
  const track=fixture(),c=candidate(track);
  c.sections[0].groups[0].lines[0].tokenProbabilityMedian=.1;
  assert.throws(()=>publicationCandidate(c,track,source),/Too few/);
});

test('section mapping excludes candidates rejected by publication confidence',()=>{
  const track=fixture(),c=candidate(track),lines=c.sections[0].groups[0].lines;
  lines.splice(1,0,{...lines[1],sourceIndex:1,sourceTime:source.lines[1].t,sourceText:source.lines[1].text,sourceTextFull:source.lines[1].text,audioStart:12,audioEnd:14,coarseAsrStart:12,coarseAsrEnd:14});
  lines[0].tokenProbabilityMedian=.05;lines[0].reasons=['low_known_text_token_probability'];
  const selected=candidateSelection(c,track,source);
  assert.deepEqual(selected.lines.map(line=>line.sourceIndex),[1,2]);
  assert.deepEqual(selected.sections,[{sourceIndices:[1,2]}]);
});

test('positive empty recheck permits validation without writing in dry-run',async t=>{
  const track=fixture(),root=files(t,track),before=fs.readFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),'utf8');
  const result=await applyLiveAlignment({root,key:track.key,candidate:candidate(track),protection:eligible,...dryRun});
  assert.equal(result.status,'validated_unpublished');assert.equal(result.published,false);
  assert.equal(fs.readFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),'utf8'),before);
});

test('a lyric source changed during public recheck cannot leave a written track',async t=>{
  const track=fixture(),root=files(t,track),before=fs.readFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),'utf8');
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const pending=applyLiveAlignment({root,key:track.key,candidate:candidate(track),protection:async()=>{await gate;return eligible();},...dryRun});
  await new Promise(resolve=>setImmediate(resolve));
  const changed={...source,id:43};fs.writeFileSync(path.join(root,'data/lyrics/sources/42.json'),JSON.stringify(changed));
  release();await assert.rejects(pending,/source changed/i);
  assert.equal(fs.readFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),'utf8'),before);
});

for(const [name,result] of [
  ['zero-offset shared calibration',{status:'protected_shared',eligible:false}],
  ['network/identity failure',{status:'blocked',eligible:false}],
]) test(name+' cannot be overwritten',async t=>{
  const track=fixture(),root=files(t,track),before=fs.readFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),'utf8');
  const output=await applyLiveAlignment({root,key:track.key,candidate:candidate(track),protection:async()=>({result}),...dryRun});
  assert.equal(output.status,'protected_or_recheck_failed');assert.equal(output.published,false);
  assert.equal(fs.readFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),'utf8'),before);
});

test('human verification is never replaced by automatic evidence',async t=>{
  const track=fixture();track.alignment.humanVerified=true;
  const root=files(t,track);
  await assert.rejects(applyLiveAlignment({root,key:track.key,candidate:candidate(track),protection:async()=>{throw Error('must stop before network');},...dryRun}),/not eligible/);
});
