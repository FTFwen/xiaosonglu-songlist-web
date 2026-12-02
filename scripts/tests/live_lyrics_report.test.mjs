import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { buildLiveAlignmentReport } from '../report_live_lyrics_alignment.mjs';
import { currentAlignmentFingerprint } from '../apply_live_lyrics_alignment.mjs';

const audioSha256='a'.repeat(64);
function fixture(root) {
  fs.mkdirSync(path.join(root,'data/lyrics/tracks'),{recursive:true});
  fs.mkdirSync(path.join(root,'data/lyrics/sources'),{recursive:true});
  fs.mkdirSync(path.join(root,'.tmp'),{recursive:true});
  const source={lines:[{t:1,text:'first complete lyric'},{t:20,text:'last complete lyric'}]};
  const lines=[1,20].map((t,i)=>({sourceIndex:i,sourceTime:t,sourceText:source.lines[i].text,sourceTextFull:source.lines[i].text,
    audioStart:t+1,audioEnd:t+3,coarseAsrStart:t+1,coarseAsrEnd:t+3,asrSimilarity:.95,tokenProbabilityMedian:.8,coarseBoundaryErrorSeconds:.2,status:'review_candidate',reasons:[]}));
  const candidate={kind:'live_section_alignment_candidates',schemaVersion:1,model:'whisper-medium',humanVerified:false,publicationEligible:false,
    alignmentAlgorithmVersion:2,alignmentGeneratorSha256:currentAlignmentFingerprint(),
    key:'song-1',rowKey:'Fixture',audioSha256,sourceId:42,
    sections:[{discovered:{status:'candidate',distinctTextCount:2},groups:[{status:'accepted',lines}]}]};
  const evidenceSha256=crypto.createHash('sha256').update(JSON.stringify(candidate)).digest('hex');
  const record={key:'song-1',rowKey:'Fixture',audio:{sha256:audioSha256},match:{status:'matched',sourceId:42,sourcePath:'sources/42.json'},
    alignment:{humanVerified:false,status:'asr_local_section_candidate',liveSectionAlignment:{evidenceSha256,lines}}};
  fs.writeFileSync(path.join(root,'data/lyrics/tracks/song-1.json'),JSON.stringify(record));
  fs.writeFileSync(path.join(root,'data/lyrics/sources/42.json'),JSON.stringify(source));
  fs.writeFileSync(path.join(root,'.tmp/candidate.json'),JSON.stringify(candidate));
  const batch={kind:'live_section_batch_unpublished',model:'whisper-medium',publicationPerformed:false,tracks:[
    {key:'song-1',status:'candidates_ready',acceptedLines:2,rejectedLines:0,elapsedSeconds:1,candidatePath:'.tmp/candidate.json'},
    {key:'song-2',status:'review_required',acceptedLines:0,rejectedLines:0,elapsedSeconds:2},
    {key:'song-3',status:'error',error:'missing source',elapsedSeconds:0}
  ]};
  const batchFile=path.join(root,'.tmp/batch.json');fs.writeFileSync(batchFile,JSON.stringify(batch));
  const protectionFile=path.join(root,'.tmp/protection.json');fs.writeFileSync(protectionFile,JSON.stringify({kind:'lyrics-alignment-protection',complete:false,tracks:[
    {key:'song-1',status:'positively_empty_current',eligible:true},{key:'song-2',status:'positively_empty_current',eligible:true},
    {key:'song-3',status:'positively_empty_current',eligible:true},{key:'song-4',status:'protected_shared',eligible:false},
    {key:'song-5',status:'canonical_identity_invalid_or_unavailable',eligible:false}
  ]}));
  return {batchFile,protectionFile};
}

test('report counts actual local candidates and keeps diagnostics distinct from ground truth',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'xsl-live-report-'));
  try {
    const {batchFile,protectionFile}=fixture(root);
    const report=buildLiveAlignmentReport({root,batchFiles:[batchFile],protectionFile});
    assert.equal(report.catalogTracks,1);
    assert.equal(report.attempted.uniqueTracks,3);
    assert.equal(report.attempted.candidatesReady,1);
    assert.equal(report.attempted.reviewRequired,1);
    assert.equal(report.attempted.errors,1);
    assert.equal(report.localCandidates.tracks,1);
    assert.equal(report.localCandidates.lines,2);
    assert.equal(report.protection.protectedShared,1);
    assert.equal(report.protection.blocked,1);
    assert.equal(report.details[0].reportError,undefined);
    assert.equal(report.timing.lineCount,2);
    assert.equal(report.humanVerified,false);
    assert.match(report.timing.caveat,/not measured error/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('supplemental batch replaces the same key without double-counting',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'xsl-live-report-'));
  try {
    const {batchFile,protectionFile}=fixture(root),batch=JSON.parse(fs.readFileSync(batchFile,'utf8'));
    batch.tracks=[batch.tracks[0]];fs.writeFileSync(batchFile,JSON.stringify(batch));
    const retryFile=path.join(root,'.tmp/retry.json');fs.writeFileSync(retryFile,JSON.stringify(batch));
    const report=buildLiveAlignmentReport({root,batchFiles:[batchFile,retryFile],protectionFile});
    assert.equal(report.attempted.uniqueTracks,1);
    assert.equal(report.attempted.candidatesReady,1);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
