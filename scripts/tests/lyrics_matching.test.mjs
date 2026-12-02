import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { validateTrack, validateRepository, validateEvidence } from '../validate_lyrics.mjs';
import { currentAlignmentFingerprint, LIVE_ALIGNMENT_ALGORITHM_VERSION } from '../live_lyrics_fingerprint.mjs';

const audioBytes=Buffer.from('fixture audio');
const source={platform:'netease',id:42,track:{id:42},url:'https://music.163.com/#/song?id=42',lrc:'[00:01]first\n[00:10]middle\n[00:20]last',lines:[{t:1,text:'first'},{t:10,text:'middle'},{t:20,text:'last'}]};
const hit=(audioSeconds,text)=>({audioSeconds,endSeconds:audioSeconds+1,similarity:.95,meanProbability:.9,recognizedText:text});
function fixture() {
  return {schemaVersion:1,key:'song-1',songId:1,songName:'Fixture',rowKey:'Fixture',derivative:false,audio:{url:'assets/audio/fixture.m4a',sha256:crypto.createHash('sha256').update(audioBytes).digest('hex')},match:{status:'matched',sourceId:42,sourcePath:'sources/42.json',sourceUrl:source.url,selected:{id:42,titleScore:1,artistMatch:true}},alignment:{status:'pending_asr',offsetSeconds:null,humanVerified:false}};
}
const codes=(record,options={})=>validateTrack(record,{source,audioBytes,...options}).map(x=>x.code);
test('pending and unavailable work are valid; readiness is not required',()=>{
  assert.deepEqual(codes(fixture()),[]);
  const r=fixture();r.match={status:'not_found'};r.audio={url:'',sha256:null};r.alignment.status='not_started';
  assert.deepEqual(validateTrack(r),[]);
});
test('optional timeline accepts finite bounded coefficients and retains identity checks',()=>{
  for (const timeline of [{scale:0.97,interceptSeconds:-600},{scale:1.03,interceptSeconds:600}]) {
    const r=fixture();r.alignment.timeline=timeline;
    assert.deepEqual(codes(r),[]);
    assert.ok(codes(r,{audioBytes:Buffer.from('replacement')}).includes('audio_sha256'));
    assert.ok(codes(r,{source:{...source,id:43}}).includes('source_identity'));
  }
  for (const timeline of [null,[],{}, {scale:0.969,interceptSeconds:0}, {scale:1.031,interceptSeconds:0},
    {scale:'1',interceptSeconds:0}, {scale:NaN,interceptSeconds:0}, {scale:1,interceptSeconds:Infinity},
    {scale:1,interceptSeconds:600.001}, {scale:1,interceptSeconds:-600.001}, {scale:1,interceptSeconds:'0'}]) {
    const r=fixture();r.alignment.timeline=timeline;
    assert.deepEqual(codes(r),['timeline_schema']);
  }
});
test('documented alias review preserves raw ranking without allowing unsupported matches',()=>{
  const r=fixture();r.match.selected.titleScore=.7;
  assert.ok(codes(r).includes('matched_evidence'));
  r.match.review={reason:'Confirmed canonical longer title and original artist',evidenceUrl:source.url};
  assert.deepEqual(codes(r),[]);
  delete r.match.review.evidenceUrl;
  assert.ok(codes(r).includes('matched_evidence'));
});
test('current audio URL and actual SHA independently establish identity',()=>{
  const r=fixture();
  assert.ok(codes(r,{expected:{key:r.key,songId:r.songId,songName:r.songName,rowKey:r.rowKey,audioUrl:'assets/audio/new.m4a'}}).includes('audio_identity'));
  assert.ok(codes(r,{audioBytes:Buffer.from('replacement')}).includes('audio_sha256'));
  r.audio.url+='?v=deadbeef';assert.ok(codes(r).includes('audio_version'));
});
test('selected source cannot silently reference another track',()=>{
  const r=fixture();r.match.sourcePath='sources/43.json';assert.ok(codes(r).includes('source_identity'));
  assert.ok(codes(fixture(),{source:{...source,id:43}}).includes('source_identity'));
  assert.ok(codes(fixture(),{source:undefined}).includes('missing_source'));
});
test('unknown status and automatic human verification claims are rejected',()=>{
  const r=fixture();r.alignment.status='verified';r.alignment.humanVerified=true;
  assert.ok(codes(r).includes('alignment_status'));assert.ok(codes(r).includes('verification_claim'));
});
function draft() {
  const r=fixture();r.alignment={status:'asr_consistent_draft',offsetSeconds:2,humanVerified:false,method:'fixture',caveat:'ASR only, not listening verification',sourceFirstLine:source.lines[0],anchorCandidate:hit(3,'first'),checks:source.lines.slice(1).map(x=>({sourceLine:x,candidate:hit(x.t+2,x.text),residualSeconds:0}))};return r;
}
test('consistent draft requires two distinct checks with correct residuals',()=>{
  assert.deepEqual(codes(draft()),[]);
  const duplicate=draft();duplicate.alignment.checks[1]=structuredClone(duplicate.alignment.checks[0]);
  assert.ok(codes(duplicate).includes('independent_spotchecks'));
  const bad=draft();bad.alignment.checks[0].candidate.audioSeconds+=4;bad.alignment.checks[0].candidate.endSeconds+=4;assert.ok(codes(bad).includes('check_residual'));
  const low=draft();low.alignment.anchorCandidate.similarity=.3;assert.ok(codes(low).includes('draft_anchor'));
});
function localDraft() {
  const r=fixture();
  r.alignment={status:'asr_local_section_candidate',offsetSeconds:2,humanVerified:false,audioDurationSeconds:30,
    liveSectionAlignment:{schemaVersion:1,method:'whole-live-asr+known-text-sections',model:'whisper-medium',
      key:r.key,rowKey:r.rowKey,audioSha256:r.audio.sha256,sourceId:r.match.sourceId,humanVerified:false,
      alignmentAlgorithmVersion:LIVE_ALIGNMENT_ALGORITHM_VERSION,alignmentGeneratorSha256:currentAlignmentFingerprint(),
      evidenceSha256:'e'.repeat(64),sections:[{sourceIndices:[0,2]}],lines:[
        {sourceIndex:0,sourceTime:1,sourceText:'first',audioStart:3,audioEnd:4,tokenProbabilityMedian:.9},
        {sourceIndex:2,sourceTime:20,sourceText:'last',audioStart:22,audioEnd:23,tokenProbabilityMedian:.8},
      ]}};
  return r;
}
test('local section candidates bind exact identity and permit an unrelated legacy offset',()=>{
  assert.deepEqual(codes(localDraft()),[]);
  const grouped=localDraft();grouped.alignment.liveSectionAlignment.sections=[{sourceIndices:[0]},{sourceIndices:[2]}];
  grouped.alignment.offsetSeconds=null;assert.deepEqual(codes(grouped),[]);
  for (const mutate of [
    live=>{live.key='song-2';},live=>{live.rowKey='other';},live=>{live.audioSha256='0'.repeat(64);},live=>{live.sourceId=43;},
  ]) {
    const r=localDraft();mutate(r.alignment.liveSectionAlignment);assert.ok(codes(r).includes('local_identity'));
  }
});
test('local section schema, evidence and non-verification claims are mandatory',()=>{
  for (const [mutate,code] of [
    [r=>{r.alignment.liveSectionAlignment.schemaVersion=2;},'local_schema'],
    [r=>{r.alignment.liveSectionAlignment.method=' ';},'local_schema'],
    [r=>{r.alignment.liveSectionAlignment.model='whisper-base';},'local_schema'],
    [r=>{r.alignment.liveSectionAlignment.evidenceSha256='E'.repeat(64);},'local_evidence'],
    [r=>{r.alignment.liveSectionAlignment.humanVerified=true;},'verification_claim'],
    [r=>{delete r.alignment.liveSectionAlignment.alignmentAlgorithmVersion;},'local_generator'],
    [r=>{r.alignment.liveSectionAlignment.alignmentGeneratorSha256='f'.repeat(64);},'local_generator'],
    [r=>{r.alignment.status='asr_consistent_draft';},'local_status'],
    [r=>{delete r.alignment.liveSectionAlignment;},'local_schema'],
  ]) { const r=localDraft();mutate(r);assert.ok(codes(r).includes(code),code); }
});
test('local lines exactly match original source indices, timestamps and text',()=>{
  for (const mutate of [
    line=>{line.sourceText='tampered';},line=>{line.sourceTime=1.001;},line=>{line.sourceIndex=1;},line=>{line.words=[];},
  ]) {
    const r=localDraft();mutate(r.alignment.liveSectionAlignment.lines[0]);
    const result=codes(r);assert.ok(result.includes('local_source_line')||result.includes('local_line_schema'),result.join(','));
  }
  const reordered=localDraft(),live=reordered.alignment.liveSectionAlignment;
  live.lines.reverse();live.sections=[{sourceIndices:[2,0]}];assert.ok(codes(reordered).includes('local_order'));
  const tied=localDraft();tied.alignment.liveSectionAlignment.lines[1].audioStart=3;assert.ok(codes(tied).includes('local_order'));
});
test('local lines enforce confidence, duration and distinct accepted text',()=>{
  const low=localDraft();low.alignment.liveSectionAlignment.lines[0].tokenProbabilityMedian=.099;
  assert.ok(codes(low).includes('local_confidence'));
  const beyond=localDraft();beyond.alignment.liveSectionAlignment.lines[1].audioEnd=30.001;
  assert.ok(codes(beyond).includes('local_audio_bounds'));
  const duration=localDraft();delete duration.alignment.audioDurationSeconds;
  assert.ok(codes(duration).includes('local_audio_duration'));
  const one=localDraft();one.alignment.liveSectionAlignment.lines.pop();
  assert.ok(codes(one).includes('local_lines'));
  const duplicate=localDraft();duplicate.alignment.liveSectionAlignment.lines[1].sourceText='first';
  assert.ok(codes(duplicate).includes('local_lines'));
});
test('local sections cannot fill an unaccepted source line or omit an accepted line',()=>{
  const extra=localDraft();extra.alignment.liveSectionAlignment.sections=[{sourceIndices:[0,1,2]}];
  assert.ok(codes(extra).includes('local_sections'));
  const missing=localDraft();missing.alignment.liveSectionAlignment.sections=[{sourceIndices:[0]},{sourceIndices:[]}];
  const result=codes(missing);assert.ok(result.includes('local_section_schema'));assert.ok(result.includes('local_sections'));
});
test('version review cannot be promoted by successful ASR',()=>{
  const r=draft();r.match.status='version_review_required';assert.ok(codes(r).includes('version_gate'));
});
test('raw ASR evidence binds model, window and audio SHA',()=>{
  const record=fixture(), evidence={audioSha256:record.audio.sha256,model:'whisper-base',start:0,end:35,result:{segments:[]}};
  assert.deepEqual(validateEvidence(evidence,record),[]);
  assert.equal(validateEvidence({...evidence,audioSha256:'0'.repeat(64)},record)[0].code,'evidence_audio_identity');
  assert.equal(validateEvidence({...evidence,end:0},record)[0].code,'evidence_schema');
});
test('repository validator accepts an incomplete scope with zero tracks',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'lyrics-validation-'));
  // Fixture creation only: no repository source or generated lyrics are touched.
  fs.mkdirSync(path.join(temp,'data/xiaosonglu'),{recursive:true});fs.mkdirSync(path.join(temp,'js'));
  fs.writeFileSync(path.join(temp,'data/xiaosonglu/song_catalog.json'),JSON.stringify({songs:[{song_id:1,song_name:'Fixture'}]}));
  fs.writeFileSync(path.join(temp,'data/xiaosonglu/audio_index.json'),JSON.stringify({audios:{}}));
  fs.writeFileSync(path.join(temp,'js/app.js'),'const DERIVATIVE_TRACKS = [\n].map(([songName');
  const report=validateRepository(temp);
  assert.equal(report.expected,1);assert.equal(report.present,0);assert.equal(report.errors,0);assert.deepEqual(report.missing,['song-1']);
});
test('actual Python detector matches a clear anchor and preserves genuine lyric text',()=>{
  const py=String.raw`import ast,difflib,json,re,sys,unicodedata
sys.path.insert(0,".tmp/lyrics-python-deps")
from opencc import OpenCC
_converter=OpenCC("t2s")
p=ast.parse(open(sys.argv[1],encoding='utf-8').read())
selected=[x for x in p.body if isinstance(x,ast.FunctionDef) and x.name in ('detect','is_content') or isinstance(x,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='norm' for t in x.targets)]
exec(compile(ast.Module(body=selected,type_ignores=[]),'<isolated-align-functions>','exec'))
w={'word':'hello world','start':1,'end':5,'probability':.99}
print(json.dumps({'clear':detect({'segments':[{'words':[w]}]},'hello world',0),'long':detect({'segments':[{'words':[{**w,'word':'hello world this is a long recognized segment'}]}]},'hello world',0),'traditional':detect({'segments':[{'words':[{**w,'word':'關心'}]}]},'关心',0),'realLyricKept':is_content({'text':'词不达意的时候我会沉默'}),'creditsExcluded':not any(is_content({'text':v}) for v in ['制作人 : 林忆莲/Jim Lee','小提琴 : 李琪','Lyrics: Example'])}))`;
  const result=spawnSync('python',['-c',py,path.resolve('scripts/align_song_lyrics.py')],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const evidence=JSON.parse(result.stdout);
  assert.equal(evidence.clear.similarity,1);
  assert.equal(evidence.clear.audioSeconds,1);
  assert.equal(evidence.long.similarity,1);
  assert.equal(evidence.traditional.similarity,1*.6);
  assert.equal(evidence.creditsExcluded,true,'Credit timestamps must not become sung anchors');
  assert.equal(evidence.realLyricKept,true,'Metadata filtering must preserve a genuine lyric starting with 词');
});
