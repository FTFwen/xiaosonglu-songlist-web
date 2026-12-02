import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { publicationCandidate } from './apply_live_lyrics_alignment.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const quantile=(values,p)=>{const a=[...values].sort((x,y)=>x-y);return a.length?a[Math.min(a.length-1,Math.floor((a.length-1)*p))]:null;};
const round=x=>x===null?null:Math.round(x*1000)/1000;
const relative=file=>path.relative(ROOT,file).replaceAll('\\','/');

export function buildLiveAlignmentReport({root=ROOT,batchFiles,protectionFile}) {
  if(!batchFiles?.length)throw Error('At least one completed batch summary is required');
  const attempted=new Map();
  for(const file of batchFiles) {
    const batch=read(file);
    if(batch.kind!=='live_section_batch_unpublished'||batch.model!=='whisper-medium'||batch.publicationPerformed!==false||!Array.isArray(batch.tracks))throw Error('Invalid unpublished batch summary: '+file);
    // Later supplemental batches replace, rather than double-count, the same key.
    for(const track of batch.tracks)attempted.set(track.key,{...track,batchFile:relative(file)});
  }
  const tracksDir=path.join(root,'data/lyrics/tracks');
  const records=fs.readdirSync(tracksDir).filter(x=>x.endsWith('.json')).map(name=>read(path.join(tracksDir,name)));
  const local=records.filter(x=>x.alignment?.liveSectionAlignment);
  const appliedKeys=new Set(local.map(x=>x.key));
  const details=[],deltas=[],coarseDisagreements=[],probabilities=[];
  for(const [key,result] of attempted) {
    const record=records.find(x=>x.key===key);
    const detail={key,status:result.status,acceptedLines:result.acceptedLines||0,rejectedLines:result.rejectedLines||0,
      elapsedSeconds:result.elapsedSeconds,error:result.error||null,applied:appliedKeys.has(key)};
    if(result.status==='candidates_ready'&&record) {
      try {
        const candidate=read(path.resolve(root,result.candidatePath));
        const source=read(path.join(root,'data/lyrics',record.match.sourcePath));
        const lines=publicationCandidate(candidate,record,source);
        detail.publishableLines=lines.length;
        if(detail.applied&&record.alignment.liveSectionAlignment.evidenceSha256!==sha(JSON.stringify(candidate)))throw Error('Stored evidence differs from batch candidate');
        for(const section of candidate.sections||[])for(const group of section.groups||[])for(const line of group.lines||[]) {
          if(line.status!=='review_candidate'||line.reasons?.length)continue;
          if(!(line.asrSimilarity>=.78&&line.tokenProbabilityMedian>=.35&&line.coarseBoundaryErrorSeconds<=1.5&&line.audioEnd-line.audioStart<=20))continue;
          deltas.push(line.audioStart-line.sourceTime);
          coarseDisagreements.push(line.coarseBoundaryErrorSeconds);
          probabilities.push(line.tokenProbabilityMedian);
        }
      }catch(error){detail.reportError=error.message;}
    }
    details.push(detail);
  }
  const protection=protectionFile?read(protectionFile):null;
  if(protection&&(protection.kind!=='lyrics-alignment-protection'||!Array.isArray(protection.tracks)))throw Error('Invalid protection snapshot');
  const protectedTracks=(protection?.tracks||[]).filter(x=>x.status?.startsWith('protected_'));
  const blocked=(protection?.tracks||[]).filter(x=>!x.eligible&&!x.status?.startsWith('protected_'));
  const summary={schemaVersion:1,kind:'live_section_alignment_report',model:'whisper-medium',generatedAt:new Date().toISOString(),
    catalogTracks:records.length,
    humanVerified:false,method:'Whole-live ASR, ordered lyric sections, bounded known-text Whisper DTW, conservative mixed-audio boundaries.',
    protection:{snapshot:protectionFile?relative(protectionFile):null,complete:protection?.complete??null,
      protectedShared:protectedTracks.length,protectedLocal:protectedTracks.filter(x=>x.status==='protected_local').length,
      positivelyEmptyAtSnapshot:(protection?.tracks||[]).filter(x=>x.eligible).length,blocked:blocked.length,
      blockedKeys:blocked.map(x=>x.key)},
    attempted:{uniqueTracks:attempted.size,candidatesReady:details.filter(x=>x.status==='candidates_ready').length,
      reviewRequired:details.filter(x=>x.status==='review_required').length,errors:details.filter(x=>x.status==='error').length,
      errorDetails:details.filter(x=>x.error).map(x=>({key:x.key,error:x.error}))},
    localCandidates:{tracks:local.length,lines:local.reduce((n,x)=>n+x.alignment.liveSectionAlignment.lines.length,0),
      keys:local.map(x=>x.key),candidateOnlyTracks:details.filter(x=>x.status==='candidates_ready'&&!x.applied).length},
    timing:{lineCount:deltas.length,sourceStartDeltaSeconds:{min:round(deltas.length?Math.min(...deltas):null),median:round(quantile(deltas,.5)),max:round(deltas.length?Math.max(...deltas):null)},
      absoluteCoarseForcedDisagreementSeconds:{median:round(quantile(coarseDisagreements,.5)),p95:round(quantile(coarseDisagreements,.95)),max:round(coarseDisagreements.length?Math.max(...coarseDisagreements):null)},
      tokenProbabilityMedian:{median:round(quantile(probabilities,.5)),p05:round(quantile(probabilities,.05))},
      caveat:'Source-time deltas and ASR/DTW disagreements are diagnostics, not measured error against human ground truth.'},
    details};
  return summary;
}

function markdown(report) {
  const p=report.protection,a=report.attempted,l=report.localCandidates,t=report.timing;
  return `# 现场歌词局部对齐报告\n\n生成时间：${report.generatedAt}\n\n`+
`本报告记录自动候选，不代表人工听审通过。识别成功的歌词绑定曲目 rowKey、音频 SHA-256 与来源 ID；线上共享校准（包括 0 秒）始终优先。\n\n`+
`## 覆盖\n\n- 完整曲库：${report.catalogTracks} 首；初始公开校准确认为空的处理范围：${p.positivelyEmptyAtSnapshot} 首。\n- 实际尝试：${a.uniqueTracks} 首；产生局部候选：${a.candidatesReady} 首；无可靠候选、保留待复核：${a.reviewRequired} 首；处理错误：${a.errors} 首。\n- 本地已应用：${l.tracks} 首，共 ${l.lines} 句；尚未应用的合格候选：${l.candidateOnlyTracks} 首。\n- 共享校准保护：${p.protectedShared} 首；本地校准保护：${p.protectedLocal} 首；身份/歌词不可用时阻断：${p.blocked} 首。\n\n`+
`## 时间诊断（不是人工误差）\n\n- 候选行起点相对原平台歌词时间：最小 ${t.sourceStartDeltaSeconds.min} 秒，中位 ${t.sourceStartDeltaSeconds.median} 秒，最大 ${t.sourceStartDeltaSeconds.max} 秒。\n- ASR 粗边界与局部强制对齐的分歧：中位 ${t.absoluteCoarseForcedDisagreementSeconds.median} 秒，P95 ${t.absoluteCoarseForcedDisagreementSeconds.p95} 秒，最大 ${t.absoluteCoarseForcedDisagreementSeconds.max} 秒。\n- 词元置信度中位数：${t.tokenProbabilityMedian.median}；较低 5% 分位：${t.tokenProbabilityMedian.p05}。\n\n`+
`## 方法边界\n\n整段 ASR 只负责找有顺序的局部歌词上下文；最终时间来自该段已知歌词的 Whisper DTW，并只在邻近、有统计显著性的混音能量/频谱变化时修正边界。未识别人声分离，不使用原曲旋律匹配，不把漏唱句或未唱出的半句后缀补入。\n\n自动候选仍标记 humanVerified=false；共享/人工校准不被覆盖，GET 失败或身份不一致时拒绝应用。\n`;
}

async function main() {
  const args=process.argv.slice(2),arg=name=>args.find(x=>x.startsWith('--'+name+'='))?.slice(name.length+3);
  const batchFiles=(arg('batches')||'').split(',').filter(Boolean).map(x=>path.resolve(x));
  const protectionFile=arg('protection')?path.resolve(arg('protection')):null;
  const output=path.resolve(arg('output')||'.tmp/live-lyrics-alignment/final-report.json');
  const report=buildLiveAlignmentReport({root:ROOT,batchFiles,protectionFile});
  fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
  const md=arg('markdown');if(md){fs.mkdirSync(path.dirname(md),{recursive:true});fs.writeFileSync(md,markdown(report));}
  console.log(JSON.stringify({output,markdown:md||null,attempted:report.attempted,localCandidates:report.localCandidates},null,2));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.stack);process.exitCode=1;});
