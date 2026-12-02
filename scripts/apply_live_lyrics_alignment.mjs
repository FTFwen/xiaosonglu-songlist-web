import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { inspectTrackProtection, loadProtectionInventory } from './export_lyrics_alignment_protection.mjs';
import { validateTrack } from './validate_lyrics.mjs';
import { saveIfChanged } from './match_song_lyrics.mjs';
import { runScript } from './sync_song_lyrics.mjs';
import { currentAlignmentFingerprint, FUZZY_ALIGNMENT_ALGORITHM_VERSION } from './live_lyrics_fingerprint.mjs';
export { currentAlignmentFingerprint } from './live_lyrics_fingerprint.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const KEY=/^(song|derivative)-[1-9]\d{0,14}$/;
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const identity=value=>({key:value.key,rowKey:value.rowKey,audioSha256:value.audioSha256,sourceId:value.sourceId});
const same=(a,b)=>Object.keys(identity(a)).every(key=>identity(a)[key]===identity(b)[key]);
const expectedAlignmentFingerprint=currentAlignmentFingerprint(ROOT);

function selectFuzzyCandidate(candidate,track,source,{sourceBytes,root=ROOT}={}) {
  if(candidate.kind!=='live_fuzzy_alignment_candidates'||candidate.schemaVersion!==1||candidate.model!=='whisper-medium'||
     candidate.alignmentGeneratorSha256!==currentAlignmentFingerprint(root,FUZZY_ALIGNMENT_ALGORITHM_VERSION)||
     candidate.humanVerified!==false||candidate.publicationEligible!==false||
     !same(candidate,{key:track.key,rowKey:track.rowKey,audioSha256:track.audio.sha256,sourceId:track.match.sourceId})) {
    throw Error('V3 candidate identity or unverified evidence contract differs');
  }
  if(!['matched','candidate_review_required'].includes(track.match?.status)||track.alignment?.humanVerified!==false) {
    throw Error('Track identity or local calibration is not eligible');
  }
  if(!Buffer.isBuffer(sourceBytes)||candidate.sourceSha256!==sha(sourceBytes))throw Error('V3 candidate source bytes differ from current source');
  if(!Number.isFinite(candidate.durationSeconds)||candidate.durationSeconds<=0||!Array.isArray(candidate.sections)||!candidate.sections.length) {
    throw Error('V3 candidate requires a positive audio duration and accepted sections');
  }
  const lines=[], sections=[];
  for(const section of candidate.sections) {
    if(!Array.isArray(section?.lines)||!section.lines.length)throw Error('Malformed V3 section lines');
    const sourceIndices=[];
    for(const line of section.lines) {
      const original=source.lines[line?.sourceIndex];
      if(!original||original.t!==line.sourceTime||original.text!==line.sourceText)throw Error('Source line identity differs');
      const {sourceIndex,sourceTime,sourceText,audioStart,audioEnd,similarity,kind}=line;
      sourceIndices.push(sourceIndex);
      lines.push({sourceIndex,sourceTime,sourceText,audioStart,audioEnd,similarity,kind});
    }
    sections.push({sourceIndices});
  }
  return {lines,sections};
}

export function candidateSelection(candidate,track,source,options) {
  if(candidate?.alignmentAlgorithmVersion===FUZZY_ALIGNMENT_ALGORITHM_VERSION) return selectFuzzyCandidate(candidate,track,source,options);
  if(!candidate||candidate.kind!=='live_section_alignment_candidates'||candidate.schemaVersion!==1||
     candidate.model!=='whisper-medium'||candidate.alignmentAlgorithmVersion!==2||
     candidate.alignmentGeneratorSha256!==expectedAlignmentFingerprint||candidate.humanVerified!==false||candidate.publicationEligible!==false||
     !same(candidate,{key:track.key,rowKey:track.rowKey,audioSha256:track.audio.sha256,sourceId:track.match.sourceId})) {
    throw Error('Candidate identity or unverified evidence contract differs');
  }
  if(!['matched','candidate_review_required'].includes(track.match?.status)||track.alignment?.humanVerified!==false) {
    throw Error('Track identity or local calibration is not eligible');
  }
  const lines=[],sections=[],asrOccurrences=new Set();
  for(const section of candidate.sections||[]) {
    const discovered=section.discovered;
    if(!discovered||discovered.status!=='candidate'||discovered.distinctTextCount<2)throw Error('Insufficient distinct lyric context');
    const indices=[];
    for(const group of section.groups||[]) {
      if(group.status==='rejected')continue;
      if(!Array.isArray(group.lines)||group.lines.length<1)throw Error('Malformed forced-alignment group');
      for(const line of group.lines) {
        if(line.status!=='review_candidate'||line.reasons?.length)continue;
        const original=source.lines[line.sourceIndex];
        if(!original||original.t!==line.sourceTime||original.text!==line.sourceTextFull)throw Error('Source line identity differs');
        if(!(line.asrSimilarity>=.78&&line.tokenProbabilityMedian>=.35&&line.coarseBoundaryErrorSeconds<=1.5&&
             line.audioStart>=0&&line.audioEnd>line.audioStart&&line.audioEnd-line.audioStart<=20))continue;
        if(!Number.isFinite(line.coarseAsrStart)||!Number.isFinite(line.coarseAsrEnd)||line.coarseAsrEnd<=line.coarseAsrStart)continue;
        const occurrence=line.coarseAsrStart.toFixed(3)+':'+line.coarseAsrEnd.toFixed(3);
        if(asrOccurrences.has(occurrence))throw Error('One ASR occurrence is claimed by multiple lyric lines');
        if(lines.length&& (line.sourceIndex<=lines.at(-1).sourceIndex||line.audioStart<=lines.at(-1).audioStart))throw Error('Local lyric order is inconsistent');
        asrOccurrences.add(occurrence);
        indices.push(line.sourceIndex);
        lines.push({sourceIndex:line.sourceIndex,sourceTime:line.sourceTime,sourceText:original.text,
          audioStart:Math.round(line.audioStart*1000)/1000,audioEnd:Math.round(line.audioEnd*1000)/1000,
          tokenProbabilityMedian:line.tokenProbabilityMedian});
      }
    }
    if(new Set(indices).size!==indices.length)throw Error('Duplicate local lyric lines');
    if(indices.length)sections.push({sourceIndices:indices});
  }
  if(lines.length<2||new Set(lines.map(x=>x.sourceText)).size<2)throw Error('Too few independently recognized lyric lines');
  return {lines,sections};
}

export function publicationCandidate(candidate,track,source,options) {
  return candidateSelection(candidate,track,source,options).lines;
}

const explicitlyEmpty = result => result?.status === 'positively_empty_current' &&
  result.eligible === true && result.protected === false && result.record === null;

export async function applyFuzzyBatch({root=ROOT,entries,snapshot,origin='https://viridis.love',dryRun=false,
  protection=inspectTrackProtection,duration=probeAudioDuration,refresh=runScript}) {
  if(!Array.isArray(entries)||!entries.length||entries.some(entry=>!KEY.test(entry?.key ?? ''))||
     new Set(entries.map(entry=>entry.key)).size!==entries.length)throw Error('Invalid or duplicate batch keys');
  const inventory=loadProtectionInventory(root);
  if(snapshot?.schemaVersion!==1||snapshot.kind!=='lyrics-alignment-protection'||snapshot.origin!==new URL(origin).origin||
     snapshot.inventory?.sha256!==inventory.sha256||!Array.isArray(snapshot.tracks))throw Error('Protection snapshot does not bind the current local inventory and origin');
  const observed=new Map(snapshot.tracks.map(item=>[item.key,item]));
  if(observed.size!==snapshot.tracks.length)throw Error('Duplicate protection snapshot keys');
  const indexed=new Map(inventory.tracks.map(item=>[item.key,item]));
  const results=new Map(), pending=[];
  for(const {key,candidate} of entries) {
    try {
      const bound=indexed.get(key), initial=observed.get(key);
      if(!bound?.identity||bound.localError||bound.humanVerified||!explicitlyEmpty(initial)||!same(initial,bound.identity)) {
        results.set(key,{key,status:'protected_or_snapshot_ineligible',published:false,protection:initial??null});
        continue;
      }
      const file=path.join(root,bound.path), trackBytes=fs.readFileSync(file);
      if(sha(trackBytes)!==bound.trackSha256)throw Error('Track changed after loading protection inventory');
      const track=JSON.parse(trackBytes.toString('utf8'));
      if(track.match?.sourcePath!==`sources/${bound.identity.sourceId}.json`)throw Error('Selected source path differs from track identity');
      const sourceFile=path.join(root,'data/lyrics',track.match.sourcePath),sourceBytes=fs.readFileSync(sourceFile);
      const source=JSON.parse(sourceBytes.toString('utf8'));
      if(candidate?.alignmentAlgorithmVersion!==FUZZY_ALIGNMENT_ALGORITHM_VERSION)throw Error('V3 fuzzy candidate is missing or uses the wrong version');
      const {lines,sections}=candidateSelection(candidate,track,source,{sourceBytes,root});
      const live={schemaVersion:1,method:'whole-live-asr+fuzzy-ordered-sections',model:candidate.model,
        alignmentAlgorithmVersion:candidate.alignmentAlgorithmVersion,alignmentGeneratorSha256:candidate.alignmentGeneratorSha256,
        ...identity(candidate),sourceSha256:candidate.sourceSha256,durationSeconds:candidate.durationSeconds,
        humanVerified:false,evidenceSha256:sha(JSON.stringify(candidate)),sections,lines,
        caveat:'Automatic local candidate with observed and bounded interpolated lines. A valid shared offset takes precedence.'};
      const audioDurationSeconds=duration(root,track,{allowStaleMetadata:true});
      // ffprobe is rounded to milliseconds by the existing V2 helper.
      for(const line of lines) {
        if(line.audioEnd>audioDurationSeconds&&line.audioEnd-audioDurationSeconds<=.0005) line.audioEnd=audioDurationSeconds;
      }
      const next={...track,alignment:{...track.alignment,audioDurationSeconds,
        status:'asr_local_section_candidate',liveSectionAlignment:live}};
      const errors=validateTrack(next,{expected:bound,source,sourceBytes,root}).filter(issue=>issue.severity==='error');
      if(errors.length)throw Error('Local candidate failed repository validation: '+JSON.stringify(errors));
      pending.push({key,file,trackBytes,sourceFile,sourceBytes,next,bound});
    }catch(error){results.set(key,{key,status:'rejected',published:false,error:error.message});}
  }
  // Check every eligible key while the original index still describes all local records.
  const ready=[];
  for(let index=0;index<pending.length;index+=8) {
    await Promise.all(pending.slice(index,index+8).map(async item=>{
      const {key,bound}=item;
      try {
        const recheck=await protection({root,key,origin});
        if(recheck?.inventorySha256!==inventory.sha256||!explicitlyEmpty(recheck.result)||!same(recheck.result,bound.identity)) {
          results.set(key,{key,status:'protected_or_recheck_failed',published:false,protection:recheck?.result??null});
          return;
        }
        ready.push({...item,protection:recheck.result});
      }catch(error){results.set(key,{key,status:'protected_or_recheck_failed',published:false,error:error.message});}
    }));
  }
  if(ready.length&&loadProtectionInventory(root).sha256!==inventory.sha256)throw Error('Local inventory changed during public calibration rechecks');
  const ordered=entries.map(({key})=>key);
  ready.sort((a,b)=>ordered.indexOf(a.key)-ordered.indexOf(b.key));
  let changed=false;
  try {
    for(const {key,file,trackBytes,sourceFile,sourceBytes,next,protection:recheck} of ready) {
      try {
        if(!fs.readFileSync(file).equals(trackBytes))throw Error('Track changed during public calibration recheck');
        if(!fs.readFileSync(sourceFile).equals(sourceBytes))throw Error('Lyric source changed during public calibration recheck');
        const live=next.alignment.liveSectionAlignment;
        if(!dryRun) {
          changed=saveIfChanged(file,next)||changed;
          if(read(file).alignment?.liveSectionAlignment?.evidenceSha256!==live.evidenceSha256)throw Error('Published candidate readback mismatch');
        }
        results.set(key,{key,status:dryRun?'validated_unpublished':'local_candidate_applied',published:!dryRun,lineCount:live.lines.length,
          observedCount:live.lines.filter(line=>line.kind==='observed').length,protection:recheck});
      }catch(error){results.set(key,{key,status:'rejected',published:false,error:error.message});}
    }
  }finally{
    if(changed)refresh('report_song_lyrics.mjs',root);
  }
  return ordered.map(key=>results.get(key));
}

export function probeAudioDuration(root,track,{allowStaleMetadata=false}={}) {
  const file=path.resolve(root,track.audio.url.split('?')[0]);
  if(!file.startsWith(path.resolve(root)+path.sep)||!fs.statSync(file).isFile())throw Error('Audio file unavailable');
  if(sha(fs.readFileSync(file))!==track.audio.sha256)throw Error('Audio bytes differ from track identity');
  const binary=path.join(root,'tools/ffmpeg',process.platform==='win32'?'ffprobe.exe':'ffprobe');
  const probe=JSON.parse(execFileSync(binary,['-v','error','-show_entries','format=duration','-of','json',file],{encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:1024*1024}));
  const duration=Number(probe.format?.duration);
  if(!Number.isFinite(duration)||duration<=0||duration>6*60*60)throw Error('Invalid probed audio duration');
  if(!allowStaleMetadata&&track.alignment?.audioDurationSeconds!==undefined&&Math.abs(track.alignment.audioDurationSeconds-duration)>.1)throw Error('Audio duration differs from track identity');
  return Math.round(duration*1000)/1000;
}

export async function applyLiveAlignment({root=ROOT,key,candidate,protection=inspectTrackProtection,origin='https://viridis.love',dryRun=false,duration=probeAudioDuration}) {
  if(candidate?.alignmentAlgorithmVersion===FUZZY_ALIGNMENT_ALGORITHM_VERSION) throw Error('V3 requires a protected inventory batch');
  if(!KEY.test(key))throw Error('Invalid track key');
  const file=path.join(root,'data/lyrics/tracks',key+'.json'),track=read(file),originalBytes=fs.readFileSync(file);
  const sourceFile=path.join(root,'data/lyrics',track.match.sourcePath),source=read(sourceFile),sourceBytes=fs.readFileSync(sourceFile);
  const {lines,sections}=candidateSelection(candidate,track,source);
  const recheck=await protection({root,key,origin});
  if(!recheck?.result||recheck.result.status!=='positively_empty_current'||recheck.result.eligible!==true) {
    return {key,status:'protected_or_recheck_failed',published:false,protection:recheck?.result||null};
  }
  // The local inventory may have changed while public GET requests were pending.
  if(!fs.readFileSync(file).equals(originalBytes))throw Error('Track changed during public calibration recheck');
  if(!fs.readFileSync(sourceFile).equals(sourceBytes))throw Error('Lyric source changed during public calibration recheck');
  const current=read(file),currentSource=read(sourceFile);
  publicationCandidate(candidate,current,currentSource);
  const live={schemaVersion:1,method:'whole-live-asr+ordered-sections+bounded-known-text-whisper-dtw+conservative-mixed-audio-boundaries',
    model:'whisper-medium',alignmentAlgorithmVersion:candidate.alignmentAlgorithmVersion,
    alignmentGeneratorSha256:candidate.alignmentGeneratorSha256,...identity(candidate),humanVerified:false,
    evidenceSha256:sha(JSON.stringify(candidate)),sections,
    lines,caveat:'Automatic local candidate only; not human-verified. Unobserved lines are not retimed. Any valid shared offset takes precedence.'};
  const next={...current,alignment:{...current.alignment,audioDurationSeconds:duration(root,current),status:'asr_local_section_candidate',liveSectionAlignment:live}};
  const errors=validateTrack(next,{source:currentSource}).filter(issue=>issue.severity==='error');
  if(errors.length)throw Error('Local candidate failed repository validation: '+JSON.stringify(errors));
  if(dryRun)return {key,status:'validated_unpublished',published:false,lineCount:lines.length};
  saveIfChanged(file,next);
  // Refresh every derived report/index after each individual write, so the next
  // per-key protection check cannot mistake a stale index for a safe snapshot.
  runScript('report_song_lyrics.mjs',root);
  const saved=read(file);
  if(saved.alignment?.liveSectionAlignment?.evidenceSha256!==live.evidenceSha256)throw Error('Published candidate readback mismatch');
  return {key,status:'local_candidate_applied',published:true,lineCount:lines.length,protection:recheck.result};
}

async function main() {
  const args=process.argv.slice(2),root=ROOT;
  const keysArg=args.find(x=>x.startsWith('--keys='));
  const versionArg=args.find(x=>x.startsWith('--version='));
  const inventoryArg=args.find(x=>x.startsWith('--inventory='));
  const fuzzy=versionArg==='--version=3';
  const keys=keysArg?.slice(7).split(',');
  const dryRun=args.includes('--dry-run');
  if(!keys?.length||keys.some(key=>!KEY.test(key))||new Set(args).size!==args.length||
    args.some(x=>![keysArg,versionArg,inventoryArg,'--dry-run'].includes(x))||
    (versionArg!==undefined&&!fuzzy&&versionArg!=='--version=2')||fuzzy!==Boolean(inventoryArg?.slice(12))) {
    throw Error('Usage: node scripts/apply_live_lyrics_alignment.mjs --keys=song-1[,song-2] [--dry-run] [--version=3 --inventory=SNAPSHOT.json]');
  }
  const results=fuzzy?await applyFuzzyBatch({root,dryRun,snapshot:read(path.resolve(inventoryArg.slice(12))),
    entries:keys.map(key=>{
      let candidate;
      try {candidate=read(path.join(root,'.tmp/live-lyrics-alignment',key,'medium-fuzzy-candidates.json'));}catch{}
      return {key,candidate};
    })}):[];
  if(!fuzzy)for(const key of keys) {
    try {
      const candidate=read(path.join(root,'.tmp/live-lyrics-alignment',key,'medium-section-candidates.json'));
      results.push(await applyLiveAlignment({root,key,candidate,dryRun:args.includes('--dry-run')}));
    }catch(error){results.push({key,status:'rejected',published:false,error:error.message});}
    console.log(JSON.stringify(results.at(-1)));
  }
  if(fuzzy)for(const result of results)console.log(JSON.stringify(result));
  const output=path.join(root,'.tmp/live-lyrics-alignment',fuzzy?'fuzzy-publication-summary.json':'publication-summary.json');
  fs.writeFileSync(output,JSON.stringify({generatedAt:new Date().toISOString(),results},null,2)+'\n');
  console.log(JSON.stringify({output,applied:results.filter(x=>x.published).length,total:results.length}));
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.stack);process.exitCode=1;});
