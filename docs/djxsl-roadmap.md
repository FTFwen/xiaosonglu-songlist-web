# DJ.xsl 开发进度与路线图

[返回项目 README](../README.md) · [维护指南](maintenance.md)

## 当前状态与访问方式

- **版本**：`v0.3 多难度谱面、新机制与段位排行榜版`（更新日期：2026-12-22）
- **访问地址**：`https://viridis.love/djxsl/`（以及 Pages 镜像 `https://xsl-songlist.pages.dev/djxsl/`）
- **入口策略**：已在主站可打歌卡片（支持内置谱面与本地非空草稿）上提供「音游」角标、`4B/6B` 模式与个人最佳成绩胶囊（`.djxsl-score-pill`）及「去打歌」直达跳转；页面暂保留 `noindex, nofollow` 阶段标记，待线上终验后评估正式放开。
- **数据红线**：只读消费主站 `data/xiaosonglu/song_catalog.json` 与 `audio_index.json`，以及由本地 `audio_asset_baseline.json` 导出的纯字节清单 `djxsl/data/audio-metrics.json`；**禁止**手动修改 `data/xiaosonglu/*.json` 与 `js/data.js`。

## 已完成内容

### M0 · 白模原型（v0.1）

- [x] **合规单曲自动筛选**：从主站 **473 首**歌曲中自动筛选完整、仅唱过 1 次（`sing_count === 1`）、排除半首/清唱/ED/重唱等标注、具备本地音频且文件大小在合规区间的曲目（当前筛出 **245 首**）。
- [x] **DJMax Respect V 风格游玩引擎**（[game-engine.js](../djxsl/js/game-engine.js)）：支持 `4B`（`DFJK`）/`6B`（`SDFJKL`）+ 左右 `Shift` 侧轨、`MAX 100%~1% / BREAK` 判定、Fever `2X–5X`、1,000,000 分纯准确率计分、`S / A / B / C` 评级、`visibilitychange` 自动暂停与 `2200ms` Lead-in。
- [x] **内置可视化谱面编辑器**（[chart-editor.js](../djxsl/js/chart-editor.js)）：纵向音频波形 + 小节节拍网格 + 段落色块、`1/1 ~ 1/16` 吸附、放置/拖拽拉成 Hold 或 Side Hold、橡皮擦/右键删除、50 步撤销/重做、节拍器与音符提示音、导出/复制/导入 JSON、草稿直进试玩。
- [x] **独立子路径部署与校验**：已接入 [deploy_web.ps1](../xsl-web-tools/deploy_web.ps1) 的 `$overlaySubtrees`、预检与静态哈希校验清单。

### v0.2 · 音游体验升级与主站歌单联动

- [x] **强制全曲内存预缓存与 LRU 管理**（[audio-preloader.js](../djxsl/js/audio-preloader.js)）：流式分块下载合并、`downloading → decoding → ready` 进度条、并发 `inflight` 去重、内存 LRU 淘汰与 `revokeObjectURL` 回收；失败中止开局、`decodeAudioData` 失败保留本地 `blobUrl` 回退；选曲试听淡入淡出并与编辑器共享缓存。
- [x] **彻底去掉 Hold 尾判与判定时钟加固**：所有音符固定只计 **1 个判定单元**，提前松手或越过 `endMs` 均零扣分不断连；`handleLanePress` 使用实时 `getClockMs()`；切歌清空旧缓存、异步切歌竞态保护；修复本地 Blob `<audio>` 曲末 `ended` 收尾段与静音谱面时钟推进；模态 `<dialog open>` / 输入框按键守卫与多指触控独立释放。
- [x] **M1 手感、延迟校准与自定义键位**：`OffsetCalibrator` 120 BPM 校准向导（去极值、5ms 步长推荐值）、自定义 `4B / 6B / Side` 键位映射与持久化、带通滤波噪声瞬态 + 包络鼓体打击音效、菱形光波扩散、Combo 弹性脉冲、`FAST / SLOW` 提示与 ±100ms 误差刻度条、`laneCover` 上挡板与 `bgDim`（默认 `15%`）。
- [x] **主站原版浅色森系毛玻璃主题**（[index.html](../djxsl/index.html)、[style.css](../djxsl/style.css)）：`color-scheme: light`、园艺少女视口锁定背景、橄榄绿森林顶栏、语种徽章、黑胶封套预览台、无节日皮肤引用、3 个原生 `<dialog closedby="any">`、站酷快乐体子集仅用于固定主标题 `DJ.xsl`。
- [x] **中意存档无损共用**（[archive-store.js](../djxsl/js/archive-store.js)）：共用 `/api/fav/<name>`、复合语种归一化与 `favoriteMapSignature` 逐字节一致、`isFullPlay: false` 不写分、ETag 409 重试不重复累加 `playCount`、主站 `clearFavorites` 保留 `djxsl:*`、`songId: 0` 自制谱防串分。

### v0.3 · 多难度谱面、新机制与段位排行榜

- [x] **3 类新音符机制（彻底移除 `mine` 荆棘避障）**：
  - `catch`（滑键 / 接音）：提前按住滑入 `[timeMs - 45, timeMs + 65]` 自动命中 `MAX 100%`（支持相邻异轨 `<= 220ms` 滑轨引导连线），按下窗口 `±130ms`，超过 `+95ms` 未接住判 `BREAK`。
  - `side_hold`（侧轨飞翼长按）：侧轨 `'L'/'R'` 长按光带与粒子喷射，**无尾判**（提前松手/越过 `endMs` 零扣分），完全漏过计 `SIDE MISS` 且 **Combo 不断**。
  - `critical`（黄金重音）：满判窗口放宽至 `±48ms`（显示 `CRITICAL!`），Fever 充能为普通音符的 **`2.2×`**，双层金色扩散光环与和弦打击音。
  - `normalizeChart` 遇遗留 `type: 'mine'` 直接丢弃（不误转 `tap`）；编辑器 `setPlaceNoteType` 支持 `'tap' | 'catch' | 'critical'`（拒绝 `'mine'` 并回退 `'tap'`）；全仓零 `mine` 音符与 UI 残留。
- [x] **3 套互补 Python 写谱引擎与 39 张多难度谱面**（[djxsl_chart_generators.py](../tools/djxsl_chart_generators.py)、[generate_djxsl_chart.py](../tools/generate_djxsl_chart.py)、[charts/index.json](../djxsl/charts/index.json)）：
  - `stft-hpss`（12 张）：Hann 窗 STFT + 48 对数频带滑窗中值谐波/打击乐分离。
  - `lyrics-melody`（12 张）：结合 `data/lyrics/tracks/song-<id>.json` V3 实测人声乐句时间窗引导旋律密度与留白。
  - `pattern-grammar`（11 张）：面向 `4B/6B` 的舒适手型语法（楼梯/翻滚/镜像/防纵连）。
  - **4 张 AI 纯手写 `SC` 演出谱**（`handcrafted: true`，`generator: "ai-handcrafted-mcp"`，0 重叠、0 `mine`）：
    - `sc-437-yoru-ni-kakeru-4b`：《夜に駆ける》`4B SC Lv.14`（定数 `14.6`，`1,729` 物量）
    - `sc-437-yoru-ni-kakeru-6b`：《夜に駆ける》`6B SC Lv.15`（定数 `15.4`，`2,175` 物量）
    - `sc-460-seiza-ni-naretara-4b`：《星座になれたら》`4B SC Lv.13`（定数 `13.5`，`1,489` 物量）
    - `sc-216-aishite-6b`：《愛して愛して愛して》`6B SC Lv.14`（定数 `14.4`，`1,438` 物量）
  - 索引总计 **39 张谱面**（覆盖 12 首合规单曲：`NORMAL: 14`、`HARD: 14`、`MAXIMUM: 7`、`SC: 4`；`4B: 26`、`6B: 13`）。
- [x] **9 大段位 24 阶排位系统**（[dan-rating.js](../djxsl/js/dan-rating.js)）：
  - 段位体系：`新芽 III~I` → `青叶 III~I` → `青松 III~I` → `白银 III~I` → `黄金 III~I` → `铂金 III~I` → `星钻 III~I` → `大师 II~I` → `皆传 · 枼绿神域`（`0–6250+ RP`）。
  - 动态排位资格判定（过简单 `too_easy` 不计分）、开局/选曲双端 `rankedEnabled` 开关、新芽扣分减半保护、自制谱不计排位分、B20 综合实力评估与冲段推荐曲目。
  - 段位档案以扁平 `djxsl:profile:v1` 持久化在主站共用中意存档中，通过 `favoriteMapSignature` 双向无损同步。
- [x] **世界段位榜 / 单曲榜后端与个人双榜**（[leaderboard.js](../functions/api/djxsl/leaderboard.js)、[archive-store.js](../djxsl/js/archive-store.js)）：
  - Cloudflare Pages Function `/api/djxsl/leaderboard` 存储于 R2（`djxsl/lb/v1/`），支持 `world` / `chart` 榜单、`x-djxsl-visitor` SHA-256 归属防冒名（`403 VISITOR_MISMATCH` 且公开响应零泄露 `visitorHash`）及 ETag 乐观并发重试。
  - 前端新增第 4 视图「排行与段位 `#view-rank`」与顶栏段位胶囊 `#danStatusBtn`，提供世界段位榜、单曲世界榜、个人分数榜（支持 `score / rate / potential` 排序与模式/难度筛选）及个人打歌次数榜（跨难度聚合）。
- [x] **主站卡片 `4B/6B` 与成绩胶囊联动**（[index.html](../index.html)、[js/app.js](../js/app.js)）：
  - `window.XSL_DJXSL_ARCHIVE` 暴露 `getDanProfile()` 与 `getSongPlaySummary()`，主站可打歌卡片展示 `.djxsl-score-pill` 最佳成绩与等级（零 `backdrop-filter: blur`）。
  - 版本穿透升级：主站 `js/app.js?v=121`，`djxsl/` 为 `style.css?v=6` / `js/main.js?v=7` 及全链路 ES Module import `?v=6`。
- [x] **v0.3 自动化集成测试套件**（[djxsl_integration.test.mjs](../scripts/tests/djxsl_integration.test.mjs)）：完整校验 39 张谱面与清单 v2、遗留 `mine` 丢弃、`AudioPreloader`/`OffsetCalibrator`、Hold/SideHold 无尾判、`catch`/`critical` 新机制、`ChartEditor` 类型限制、`dan-rating.js`、真实 `leaderboard.js` + `fav/[name].js` 联调（含防冒名 403 与零 `visitorHash` 泄露）、主站桥接与资源版本契约。

## 架构与文件说明

| 路径 | 职责 |
| --- | --- |
| `djxsl/index.html` | 单页应用入口（选曲大厅 / 游玩模式 / 谱面编辑器 / 排行与段位 + 3 个原生 `<dialog>`），`color-scheme: light` |
| `djxsl/style.css` | 对齐主站 `theme-xiaosonglu` 的浅色森系毛玻璃样式，支持 `prefers-reduced-motion: reduce` |
| `djxsl/js/chart-schema.js` | 统一谱面 Schema v2（6 类音符）、遗留 `mine` 丢弃守卫、曲库筛选、清单加载与 NPS 计算 |
| `djxsl/js/audio-preloader.js` | `AudioPreloader` 全曲内存 LRU 预缓存/试听与 `OffsetCalibrator` 延迟校准节拍器 |
| `djxsl/js/game-engine.js` | 下落式音游渲染、实时时钟判定（`tap/hold/side/side_hold/catch/critical`）、Fever 与触控引擎 |
| `djxsl/js/chart-editor.js` | 波形与节拍网格编辑画布、共享预加载缓存、放置类型切换（`tap/catch/critical`）与防重叠拖拽 |
| `djxsl/js/dan-rating.js` | 9 大段位 24 阶算法、排位资格校验、RP 涨跌、B20 评估与冲段推荐（纯函数） |
| `djxsl/js/archive-store.js` | `DJXSLArchiveStore` 云端存档无损复用、段位档案同步、排行榜上报与个人双榜查询 |
| `djxsl/js/main.js` | 视图切换、状态串联、多难度选曲台、排位结算卡与 `#view-rank` 排行视图 |
| `functions/api/djxsl/leaderboard.js` | 世界段位榜与单曲排行榜 R2 API（`x-djxsl-visitor` SHA-256 防冒名 + ETag 重试） |
| `djxsl/charts/index.json` | 多谱面索引清单（`schemaVersion: 2`，含 39 张谱面） |
| `djxsl/charts/gen-*.json` / `sc-*.json` | 35 张多策略生成谱面 + 4 张 AI 手写高难 `SC` 演出谱面 |
| `tools/djxsl_chart_generators.py` | 3 套互补写谱引擎（`stft-hpss` / `lyrics-melody` / `pattern-grammar`） |
| `tools/generate_djxsl_chart.py` | CLI 写谱、`--batch-v03` 批量制谱、`--rebuild-index` 与 `--export-metrics` |
| `scripts/tests/djxsl_integration.test.mjs` | DJ.xsl v0.3 全链路集成测试套件 |

### 谱面 Schema v2 要点

- 顶层字段：`schemaVersion`（`2`）、`id`、`songId`、`songName`、`displaySongName`、`rowKey`、`artist`、`audioUrl`、`mode`（`4B` / `6B`）、`difficulty`（`NORMAL / HARD / MAXIMUM / SC`）、`level`、`constant`、`bpm`、`offsetMs`、`durationMs`、`generator`、`handcrafted`、`chartComment`、`sections`、`notes`。
- 音符类型（6 类）：`tap`、`hold`、`side`、`side_hold`、`catch`、`critical`（遗留 `mine` 规范化时自动丢弃）。
- 约束：同轨音符（含 `hold` 与 `side_hold`）不得重叠（校验最小间隔 `>= 30ms`；编辑器拖拽与落点保护 `±35ms`），`hold` / `side_hold` 仅判定起按（无尾判），侧轨漏按不断连但计入准确率分母。

## 已知限制与待修问题

- [ ] **Hold / SideHold 无尾判规则修正（待下轮迭代）**：无尾判指「一直按住到 Hold 结束不要求松手时机精准，直接算完美」，但若在 Hold 结束前提前松开则应判定为 `MISS / BREAK`（侧轨为 `SIDE MISS`）。

- [ ] **前端草稿算法较简**：编辑器内的「音频能量自动生成草稿」仅作占位参考，精度低于 Python 写谱引擎。
- [ ] **不支持变速（SV / BPM Change）**：当前谱面为固定单一 BPM 与单一 `offsetMs`。
- [ ] **移动端触控体验仍需打磨**：引擎已支持多指 `pointerId` 独立追踪，但竖屏/横屏触控键区布局与视觉反馈仍待优化。
- [ ] **谱面云端分享未开放**：玩家自制谱草稿目前仅保存在本地浏览器或通过 JSON 导入导出流转。
- [ ] **排行榜反作弊待加强**：目前通过 `x-djxsl-visitor` 哈希防冒名覆盖，后续如需公网竞技可增加服务端回放/摘要核验。

## 后续开发里程碑

### M1 · 手感与核心游玩体验打磨（已完成主体）
- [x] 判定偏移校准向导（`OffsetCalibrator` 120 BPM 敲击测试）
- [x] 打击反馈特效强化（菱形光波、Combo 脉冲、Hold/SideHold 光柱、`FAST/SLOW` 提示与误差刻度条）
- [x] 彻底去掉 Hold 与 SideHold 尾判（零误 BREAK）
- [x] 支持玩家自定义 4B / 6B / 侧轨键位映射与持久化
- [x] 轨道上挡板（`laneCover`）与舞台暗化度（`bgDim`）调节
- [ ] 更多简洁音符皮肤与 BGA/封面背景支持

### M2 · 多曲目谱面生态与编辑器增强（主体已完成）
- [x] 建立 `djxsl/charts/index.json` 多谱面清单与 39 张多难度谱面（含 4B/6B × NM/HD/MX/SC）
- [x] 选曲大厅 NPS 密度曲线预览与多难度/定数切换胶囊
- [ ] 编辑器支持框选、复制/粘贴、区间镜像翻转、整段移动与批量量化吸附
- [ ] 增加 **Tap Tempo**（节拍敲击测速）与手动首拍偏移对齐微调辅助线
- [ ] 段落标记（`sections`）可视化添加、重命名与拖拽边界编辑
- [ ] 谱面体检报告（纵连预警、空拍检查）

### M3 · AI 自动写谱质量升级（已完成主体）
- [x] 引入 STFT 谐波/打击乐分离（`stft-hpss`）与实测人声乐句引导（`lyrics-melody`）
- [x] 实现舒适手型语法编排（`pattern-grammar`）与 `NORMAL / HARD / MAXIMUM` 多梯度制谱
- [x] 创作 4 张 AI 纯手写 `SC` 高难演出谱面（《夜に駆ける》4B/6B、《星座になれたら》4B、《愛して愛して愛して》6B）
- [ ] 持续扩充曲库覆盖面与玩家投稿精选谱面

### M4 · 视觉、无障碍与性能打磨（主体已完成）
- [x] 主站原版浅色森系毛玻璃主题与选曲大厅改版
- [x] 音频全曲内存 LRU 预缓存、流式加载进度条与缓存复用
- [x] 原生 `<dialog>` 键盘焦点与 `prefers-reduced-motion: reduce` 精细化
- [ ] 移动端/平板竖横屏触控键区布局完善

### M5 · 社区分享与主站正式上线准备（主体已完成）
- [x] 中意存档复用计分、9 大段位 24 阶排位系统与主站成绩胶囊联动
- [x] R2 世界段位榜 / 单曲排行榜 API 与个人双榜上线代码就绪
- [ ] 排行榜服务端防作弊校验增强
- [ ] 谱面分享/投稿流程（导出校验包、短链或后端存储方案）
- [ ] 完整跨浏览器与移动端真机回归测试（含 `viridis.love` 与 `pages.dev` 双端核验）
- [ ] 评估并移除 `noindex, nofollow`
