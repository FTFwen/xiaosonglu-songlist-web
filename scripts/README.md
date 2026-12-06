# 小松绿歌单收录工具链

这套脚本替代暂时无法迁入的旧 `scripts/`。它只依赖 Node.js 20+ 的内置模块，按“发现直播 → 抓取弹幕 → 聚类候选 → 人工/Agent 复核 → 安全入库 → 派生数据构建 → 校验”的顺序工作。

## 数据边界

- 唯一事实台账：
  - `data/xiaosonglu/replay_song_segments.json`
  - `data/xiaosonglu/song_cut_index.json`
- 可人工维护的元数据：`song_metadata_overrides.json` 与已有 `song_cut_info.json` 选择。
- 派生产物：`song_catalog.json`、`history_index.json`、`song_details.json`、`song_cut_info.json`、`song_cut_table.csv`、`js/data.js`。
- 扫描状态：`ingestion_state.json`。它按 liveId 记录终态与分页进度，避免每天反复抓取。
- `_danmaku_*`、`_candidate_*` 是本地证据缓存，已被 `.gitignore` 排除。`_danmaku_*` 现在一次取回整场快照后原子落盘（旧的分页 checkpoint 仅在历史缓存里出现）；完整 artifact 会直接复用，不再请求弹幕接口。
- 线上基线：`remote_baseline_manifest.json`。只用 `tools/sync_viridis_baseline.py` 通过 ETag/Last-Modified 条件请求校验，304 不下载正文，规范化 JSON 哈希相同不重写。
- 不需要视频即可完成弹幕证据收录。若人工复核临时下载视频，必须放在已忽略的 `assets/video/`、`assets/videos/` 或 `data/xiaosonglu/videos/`，不得加入 Git。

## 每日扫描

```powershell
# 只发现，不写文件
node scripts/scan_unrecorded_lives.mjs

# 抓取所有未处理的完整合并场次，生成候选并更新状态
node scripts/scan_unrecorded_lives.mjs --write
```

扫描时频道列表每轮只请求一次；基线当天仍会纳入候选，再按 liveId 判断是否已经完成，避免漏掉同日多场。写入模式持有本地锁，同一时刻只有一个扫描器；分页状态先写 evidence artifact、再写 ingestion state。扫描规则：只取 `payloadKind === 1` 的 `payload.rawText`；歌词证据为 `【】［］「」『』` 包围、去标点后长度至少 4 的弹幕；相邻歌词弹幕间隔超过 150 秒时开启新候选段。ASCII `[表情]` 不会被误判为歌词。

弹幕来源说明（2026-11-23 起）：danmakus.com 已经取代旧的 `ukamnads.icu` 分页接口，旧地址 `https://ukamnads.icu/api/v3/lives/<liveId>/danmakus` 现在恒定返回 503。现行取数走单次快照 `https://api.ukamnads.icu/api/v3/lives/<liveId>/full?include=extra&includeEnter=false`，响应是 MessagePack 编码的 `[channel, live, extra]`，其中 `extra = [baseTimestamp, actors, emoticons, records]`，每条 record 为 `[deltaMs, type, actorIndex, uploadAccountId, subtype, payload]`，时间戳按 `deltaMs` 累加得到。只有 `subtype === 1` 是文本弹幕（礼物、舰长、录制开始等都不计入），`scripts/lib/msgpack.mjs` 负责解码（零依赖）。因此一次请求就能拿到整场去重后的完整弹幕，`checkpoint` 恒为 `complete: true`，中断后重跑即可。频道列表接口同步改为 `https://api.ukamnads.icu/api/v2/channel?uId=1891335475`（参数名是 `uId`，不要加 `maxLives`，否则 `hasMoreLives` 会变 true 只返回一页）。

此外还有第二条证据通道「唱歌反应窗口」（2026-09-17 直播实际唱歌但观众未刷括号歌词后引入）：在 420 秒滑动窗口内，若出现至少 1 个唱歌动作关键词（唱歌了/开口/跟唱/安可/点歌等）且去重后动作+好评关键词合计至少 3 种（好听/天籁/原唱/声线等），则生成 `kind: "reaction"` 的候选段供人工复核。单纯的好评刷屏没有动作词不会触发。两个通道都可以用参数收紧或关闭：`--minimum-length`（恢复旧严格长度）、`--reaction-min-patterns`、`--reaction-window-seconds`、`--no-reaction`。

对已扫描但仍在 `review-needed` 的场次，可在其弹幕 artifact 完整时用 `scripts/cluster_lyrics.mjs --input data/xiaosonglu/_danmaku_*.json` 以当前规则重新生成候选文件（artifact 会被直接复用，不会请求弹幕接口），再用 `record_live_review.mjs` 更新复核记录。

零候选场次会自动记为 `no-songs`。有候选的场次记为 `review-needed`，必须结合上下文、可信歌切标题和必要的歌词检索复核；不要仅凭单条歌词臆测歌名。

复核后记录决定：

```powershell
node scripts/record_live_review.mjs `
  --candidate data/xiaosonglu/_candidate_YYYY-MM-DD_xxxxxxxx.json `
  --decision no-songs `
  --notes "说明证据" `
  --write
```

若该直播的事实台账已由其他可靠来源完成收录，可将状态记为 `imported`；多首歌用 `|` 分隔（而不是逗号，真实歌名可能含逗号）：

```powershell
node scripts/record_live_review.mjs `
  --candidate data/xiaosonglu/_candidate_YYYY-MM-DD_xxxxxxxx.json `
  --decision imported `
  --songs "歌曲甲|Fly, My Wings|歌曲乙" `
  --notes "与现有回放 BVID、日期及候选时间窗核对一致" `
  --write
```

程序化调用也可用 `--songs-base64` 传入 UTF-8 JSON 数组的 base64url 编码。

## 录入确认歌曲

先在被忽略的 `_curated_*.json` 中准备复核结果：

```json
{
  "schemaVersion": 1,
  "live": {
    "liveId": "直播 UUID",
    "date": "2026-09-08",
    "title": "直播标题",
    "replayId": "BV...（没有回放 BVID 时可省略）",
    "replayTitle": "回放标题",
    "replayUrl": "https://www.bilibili.com/video/BV.../",
    "replayDateSource": "replay-title"
  },
  "songs": [
    {
      "candidateIndex": 1,
      "segmentIndex": 1,
      "startTime": "00:12:34",
      "endTime": "00:16:20",
      "lyricExcerpt": "【】歌词弹幕命中窗口 00:12:34~00:16:20",
      "songName": "真实曲名",
      "artist": "原唱/作者",
      "artistSearch": "用于搜索的作者文本",
      "language": "中文",
      "typeTags": ["流行"],
      "statusLabels": ["歌回", "自动识别待人工复核"],
      "songResolutionMethod": "danmaku-lyrics + song-cut-title",
      "remark": "证据与不确定性说明",
      "confidence": 0.85,
      "resolutionCandidates": [
        { "title": "证据标题", "url": "https://...", "snippet": "命中内容" }
      ],
      "cut": {
        "url": "https://www.bilibili.com/video/BV.../",
        "bvid": "BV...",
        "title": "歌切标题",
        "uploader": "UP 主",
        "kind": "single",
        "dateSource": "description-date",
        "songNameSource": "title-song-name",
        "notes": "歌切证据"
      }
    }
  ]
}
```

先做无写入检查，再正式写入：

```powershell
node scripts/import_curated_songs.mjs --input data/xiaosonglu/_curated_YYYY-MM-DD.json
node scripts/import_curated_songs.mjs --input data/xiaosonglu/_curated_YYYY-MM-DD.json --write
```

去重键为 `日期 + NFKC/大小写/空白归一化后的歌曲名`。同一天同一首歌不会重复写入；不同日期复唱会保留。**但不能只因歌切章节同名就直接去重**：curated 批次发现同场同名时，必须逐条核对歌曲本身；若合集标题写错，优先检索其他 UP 主的歌切或直接在 B 站搜索并改正歌名/歌切。只有确认确为复唱时，才在后一个条目加入 `sameNameReview: { decision: "confirmed-repeat", evidenceUrl: "https://...", notes: "..." }`；`evidenceUrl` 必须是独立且可核验的 B 站视频页，不能仍指向正在核对的同一合集/歌切（只换 `?p=`、切换 `www`/`m` 域名或加默认端口都不算；任意 HTTPS 占位链接也不会通过）。导入、下载、音频入库和计划任务都会拦截未经结构化复核的同名项。正式导入会同时重建派生数据，并且只有在每个导入 key 都能从 `replay_song_segments.json` 验证后，才把 liveId 标记为 `imported`。

curated 的每个条目都必须使用带规范 `kind` 与 B 站视频 URL 的嵌套 `cut` 对象；顶层 `cutLink` 等旧写法和无歌切事实会被拒绝，从事实导入到歌切下载/音频入库共用同一契约。独立歌切（`single` / `compilation`）会去掉查询与片段，合集类则只保留精确的 `?p=<segmentIndex>`。

已经落账的错误章节不能靠改名后再按“日期+歌名”去重；应在纠正条目中填写 `factAction: "replace-existing-segment"`、`factReplacementReason`、`previousSongName` 与 `previousCutBvid`。导入器以 replayId+segmentIndex 做乐观锁，只在旧歌曲/旧 BVID 与断言一致时替换，并可从“段落已改、歌切未改”等中断状态幂等恢复；下载、入库和计划预检使用同一条 supersession 规则。

音频替换是显式危险操作：普通条目省略 `audioAction`（等价于 `keep-existing`）；只有人工核验后才可写 `audioAction: "replace-existing"`，并同时提供非空 `audioReplacementReason`、完整 `audioSha256`、`audioBytes` 与固定 `audioTarget`。若目标当前属于另一首误标歌曲，还必须用 `audioPreviousSongName` 确认重分配。下载器以 URL 绑定的 `_source_manifest.json` 拦截陈旧分P文件，入库器校验哈希/大小并使用事务备份，计划任务随后同步权威 baseline；所有音频索引都使用与 baseline 一致的 `?v=<SHA-256 前缀>`，播放器会保留这个不可变缓存键；替换目标还会进入 `verificationTargets`，部署后逐字节在线核验。一次成功后，文件、索引版本和 baseline 全部一致，后续计划任务会幂等跳过。

**同一首歌反复演唱时，音轨默认跟随最新一次演唱**（2026-10-28 起的约定）：`audio_index.json` 仍是“一首歌一个代表音轨”，但被复唱的歌应当用最新那一场的歌切音轨覆盖旧音轨，而不是永久停在首次收录的版本。执行时仍走上面的 `replace-existing` 流程，并满足两个护栏：①`cut` 必须来自该次演唱当天的歌切（`dateSource` 可核验），不得跨日期复用；②歌切时长与该次演唱窗口相差不超过 5%，明显偏短/偏长（半首、拼接、多首连录）时保持原音轨并在汇报里说明。替换成功后旧音轨字节会被覆盖，因此需要保留历史版本时应先把旧文件备份到 `assets/audio/backups/`（该目录被 `.gitignore` 忽略，不影响部署）。

语言标签约定：日语统一使用唯一规范值 `日文`；历史别名 `日语`（包括复合标签中的分段）会在导入、构建和前端缓存读取时归一化为 `日文`。校验器会拒绝事实台账或元数据覆盖中的非规范值，避免筛选器再次生成两个等价标签。

类型标签约定：先查 `data/xiaosonglu/type_tag_registry.json` 和事实台账，优先复用已有且更精准的类别；只有确认没有合适的既有标签时才创建新标签。严禁在 `type` / `typeTags` 中写入 `待复核`、`待审核`、`待确认`、`待核实`、`游戏（待复核出处）` 等无实际分类意义的占位/流程标签——若曲风尚未核实，直接留空（`[]` / `""`）即可。当前批次中的 `虚拟歌手` 已人工改为已有的 `中V`，但 `虚拟歌手` 本身过于宽泛（也可能对应 `Vocaloid`、`日V`、`UTAU`、`Synthesizer V`、`ACE`），后续输入不会被全局静默映射，必须先选定精准类别。`import_curated_songs.mjs` 默认按注册表拦截未审批的新标签和占位标签；要新增类别，先在注册表的 `approvedTags` 与 `approvalLog` 中登记标签和理由，再导入。构建器和校验器也会检查注册表，防止直接编辑事实台账或 overrides 绕过规则。

## 构建与校验

```powershell
node scripts/build_xiaosonglu_song_data.mjs --write
node scripts/build_xiaosonglu_song_data.mjs --check
node scripts/validate_song_data.mjs
node scripts/sync_song_lyrics.mjs
node --test --test-isolation=none scripts/tests/song_pipeline.test.mjs
```

构建器保留已有 `song_id`、目录同次数排序和已人工选定的歌切链接；只为缺少歌切显示信息的新歌补充最佳证据，避免覆盖人工选择。无源数据变化时二次构建应为零文件变化。

站点镜像同步和 Cloudflare Pages 条件化部署见 `xsl-web-tools/README.md`。
