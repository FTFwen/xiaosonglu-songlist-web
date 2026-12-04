# 现场歌切局部歌词对齐

这套流程解决的是“同一首歌的现场版与平台歌词存在漏唱、重复、半句截断和局部速度变化”，不是继续调大全曲 offset。输出始终是 `humanVerified: false` 的自动候选。

## 处理顺序

1. 对完整现场音频运行 Whisper medium，保留逐词 ASR 证据。
2. 按原歌词顺序寻找连续短句，允许漏句、重复段和只唱到一句的某个前缀。
3. 对候选段使用已知歌词做局部 Whisper DTW 强制对齐；不会给未观察到的歌词补时间。
4. 用能量、能量变化和频谱 flux 在粗边界附近做保守修正。当前没有人声分离，`mixtureOnly` 限制必须保留，不能选择混合音轨的最大峰值冒充人声起点。
5. 对低置信度、顺序倒退、重复占用同一次 ASR、过长/过短行、异常长停顿和算法指纹不符的结果拒绝发布。

## 保护边界

- `scripts/export_lyrics_alignment_protection.mjs` 通过公开 API 逐首读取共享校准。只有明确返回 `record: null` 且当前音频、歌词源身份完整的歌曲才 eligible。
- 共享记录存在（包括 offset 为 0）、人工标记、网络失败或身份不完整都 fail closed。
- `scripts/apply_live_lyrics_alignment.mjs` 在每次写入前重新做公开检查，同时比较等待前后的 track/source 字节；不会上传或删除共享 R2 校准。
- `scripts/reconcile_live_lyrics_alignment.mjs` 只撤销有确切证据的旧机器局部字段，保留原全局 offset/timeline；人工或不明记录不处理。
- 前端只有成功取得共享 `record: null` 且本地候选身份、版本、代码指纹、源行和音频边界全部有效时，才使用局部行时间。共享记录优先；读取失败回退完整歌词和原有全局规则。

## V3 与旧版批处理

当前新歌管线使用 V3。`scripts/new_song_live_alignment.mjs` 调用 `scripts/align_live_lyrics_fuzzy.py`，在需要时生成逐词转写。中文对齐可使用 `pypinyin` 的模糊音节匹配。发布通过 `scripts/apply_live_lyrics_alignment.mjs --version=3 --inventory=<保护快照>`，并再次检查线上共享校准和曲目身份。

下面保留 V2 的历史批处理步骤。

以下命令都只处理本机文件，最后一条 apply 也只写本地 track，不写共享校准：

```powershell
node scripts/export_lyrics_alignment_protection.mjs --output=.tmp/lyrics-protection.json
# 上一步若因 protected/blocked 而返回非零，先检查 JSON；不能把不完整快照当成全库许可。

python scripts/run_live_lyrics_batch.py `
  --protection=.tmp/lyrics-protection.json `
  --threads=16 `
  --output=.tmp/live-lyrics-alignment/batch-summary.json

# 先用少数 key 演练，再扩大范围。
node scripts/apply_live_lyrics_alignment.mjs --keys=song-18,song-87 --dry-run
node scripts/apply_live_lyrics_alignment.mjs --keys=song-18,song-87

node scripts/report_live_lyrics_alignment.mjs `
  --batches=.tmp/live-lyrics-alignment/batch-summary.json `
  --protection=.tmp/lyrics-protection.json
```

批量 `--force-alignment` 只重建局部候选，仍可复用身份、语言和代码指纹完全一致的整曲 ASR。旧 ASR 只有在已知 medium、相同身份、相同明确语言及 `conditionOnPreviousText=false` 时才可迁移；旧局部候选不迁移。

## 新歌自动化

`xsl-web-tools/run_scheduled_song_pipeline.ps1` 默认启用 `-LiveLyricAlignment`，可显式传 `$false` 关闭。顺序是：

1. 只读发现 HEAD 中不存在的新 normal song 记录。
2. 正常完成首次构建、校验、部署和线上身份验证。
3. 对发现的新歌生成候选并逐首保护检查后应用。
4. 只有本地候选或安全退场确实发生变化时才第二次部署；无新歌不加载 Whisper，pending review 或无部署模式不执行 ASR/apply。

公开保护检查固定使用 `https://viridis.love`。其他 VerifyBaseUrl 与该功能组合会明确拒绝，避免检查一个站点却发布到另一个身份空间。

## 验证与报告

```powershell
$tests = Get-ChildItem -Path scripts/tests/*.test.mjs | ForEach-Object FullName
node --test --test-isolation=none $tests
python -m unittest discover -s scripts/tests -p 'test_live_lyrics*.py' -v
node scripts/validate_lyrics.mjs
```

PowerShell 中应显式收集 `Get-ChildItem -Path scripts/tests/*.test.mjs`，不要执行下划线辅助脚本或把通配符交给 `-LiteralPath`。

报告里的 source-start delta、ASR/DTW disagreement 和 token probability 是诊断量，不是人工标注的 ground-truth 误差。没有可靠候选的歌曲留在 review queue。

## 修改算法时

V2 的指纹依赖 `live_lyrics_segments.py` 与 `align_live_lyrics_sections.py`，V3 的指纹依赖 `align_live_lyrics_fuzzy.py`。修改算法时同步检查缓存、Node 校验和 `js/lyrics-pip.js` 中的指纹约束。失效的机器候选应重建或退场。
