# DJ.xsl 开发进度与路线图

[返回项目 README](../README.md) · [维护指南](maintenance.md)

## 当前状态与访问方式

- **版本**：`v0.2 浅色森系多谱面联动版`（更新日期：2026-12-22）
- **访问地址**：`https://viridis.love/djxsl/`（以及 Pages 镜像 `https://xsl-songlist.pages.dev/djxsl/`）
- **入口策略**：已在主站可打歌卡片（支持内置谱面与本地非空草稿）上提供「音游」角标与「去打歌」直达跳转；页面保留 `noindex, nofollow` 阶段标记，待线上回归与排行榜后端完善后评估正式放开。
- **数据红线**：只读消费主站 `data/xiaosonglu/song_catalog.json` 与 `audio_index.json`，以及由本地 `audio_asset_baseline.json` 导出的纯字节清单 `djxsl/data/audio-metrics.json`；**禁止**手动修改 `data/xiaosonglu/*.json` 与 `js/data.js`。

## 已完成内容

### M0 · 白模原型（v0.1）

- [x] **合规单曲自动筛选**：从主站 **473 首**歌曲中自动筛选完整、仅唱过 1 次（`sing_count === 1`）、排除半首/清唱/ED/重唱等标注、具备本地音频且文件大小在合规区间的曲目（当前筛出 **245 首**）。
- [x] **DJMax Respect V 风格游玩引擎**（[game-engine.js](../djxsl/js/game-engine.js)）：支持 `4B`（`DFJK`）/`6B`（`SDFJKL`）+ 左右 `Shift` 侧轨、Tap / Hold / Side 三类音符、`MAX 100%~1% / BREAK` 判定、Fever `2X–5X`、1,000,000 分纯准确率计分、`S / A / B / C` 评级、`visibilitychange` 自动暂停与 `2200ms` Lead-in。
- [x] **内置可视化谱面编辑器**（[chart-editor.js](../djxsl/js/chart-editor.js)）：纵向音频波形 + 小节节拍网格 + 段落色块、`1/1 ~ 1/16` 吸附、放置/拖拽拉成 Hold、橡皮擦/右键删除、50 步撤销/重做、节拍器与音符提示音、导出/复制/导入 JSON、草稿直进试玩。
- [x] **Python CLI 自动写谱脚本**（[generate_djxsl_chart.py](../tools/generate_djxsl_chart.py)）：优先定位仓内 `tools/ffmpeg/ffmpeg.exe`；采用 3 小节滑动均值平滑段落能量并合并最短段落跨度（`>= 4` 小节），消除零碎抖动；支持 `--export-metrics`。
- [x] **独立子路径部署与校验**：已接入 [deploy_web.ps1](../xsl-web-tools/deploy_web.ps1) 的 `$overlaySubtrees`、预检与静态哈希校验清单。

### v0.2 · 音游体验升级与主站歌单联动

- [x] **强制全曲内存预缓存与 LRU 管理**（[audio-preloader.js](../djxsl/js/audio-preloader.js)）：
  - `AudioPreloader` 支持流式分块下载合并、`downloading → decoding → ready` 进度条、并发 `inflight` 去重、内存 LRU 淘汰与 `revokeObjectURL` 回收。
  - 预加载失败时严格中止开局（绝不向 `<audio>` 赋远端 URL 半途硬开）；`decodeAudioData` 失败时保留本地内存 `blobUrl` 回退播放。
  - 支持选曲大厅带淡入淡出与自动停止的音频试听（`startPreview` / `stopPreview`），并与谱面编辑器 `ChartEditor` 共享预加载缓存。
- [x] **彻底去掉 Hold 尾判与判定时钟加固**（[game-engine.js](../djxsl/js/game-engine.js)）：
  - 所有音符（含 Hold）固定只计 **1 个判定单元**；提前松手或按住越过 `endMs` 均零扣分不断连；起按漏过超过 `+165ms` 仅计 1 次 `BREAK`。
  - `handleLanePress` 使用实时亚帧级 `getClockMs()` 而非旧帧 `currentSongMs`；切歌 `setChart` 立即清空旧 `audioBuffer` / `loadedBlobUrl`；`loadAudio` 含异步切歌竞态保护。
  - 修复本地 Blob `<audio>` 曲末 `ended` 收尾段与静音谱面时钟持续推进至 `finishSong()`。
  - 模态 `<dialog open>` 或输入控件聚焦时启用按键守卫，避免误触重开/解除暂停/吞字；支持多指触控独立释放。
- [x] **M1 手感、延迟校准与自定义键位**：
  - `OffsetCalibrator` 120 BPM 校准向导（4 拍预备 + 8 拍采样、去极值、5ms 步长推荐值）。
  - 自定义 `4B / 6B / Side` 键位映射与持久化，底部键帽动态渲染友好短标签。
  - 带通滤波噪声瞬态 + 包络鼓体打击音效（支持 `hitVolume` 调节与主/侧轨区分）。
  - 命中菱形光波扩散、Combo 弹性脉冲缩放、`FAST / SLOW` 实时误差提示与 ±100ms 误差刻度条。
  - 轨道上挡板（`laneCover`）、舞台暗化度（`bgDim`，默认 `15%`）与 `prefers-reduced-motion: reduce` 适配。
- [x] **主站原版浅色森系选曲大厅与编辑器增强**（[index.html](../djxsl/index.html)、[style.css](../djxsl/style.css)、[main.js](../djxsl/js/main.js)）：
  - 严格对齐主站 `:root.theme-xiaosonglu` 原版浅色森系毛玻璃风格（`color-scheme: light`、园艺少女视口锁定背景、橄榄绿森林顶栏、语种徽章、黑胶封套预览台、无节日皮肤引用）。
  - 右栏常驻舞台预览台展示 **NPS 密度曲线 SVG**、音符占比条、多难度胶囊、个人最佳成绩卡与试听按钮；使用 3 个原生 `<dialog closedby="any">` 弹窗。
  - 左侧曲目行清透浅绿渐变且无逐卡 `backdrop-filter: blur`；站酷快乐体精简子集仅用于固定常用字主标题 `DJ.xsl`。
  - 编辑器支持 `setMode`（含撤销历史）、`setLevel`（1..15 钳制）、Hold 回缩 Tap 实时刷新与 `±35ms` 同轨防重叠保护。
- [x] **4 首内置真实谱面与多谱面清单**（[charts/index.json](../djxsl/charts/index.json)）：
  - `song_id: 437` — 《夜に駆ける》（YOASOBI，`4B NORMAL Lv.6`，`BPM 130.0`，`881` 音符：`734 Tap / 141 Hold / 6 Side`）
  - `song_id: 463` — 《夜空中最亮的星》（逃跑计划，`4B NORMAL Lv.5`，`BPM 107.1`，`705` 音符：`613 Tap / 87 Hold / 5 Side`）
  - `song_id: 460` — 《星座になれたら》（結束バンド，`4B HARD Lv.8`，`BPM 123.0`，`897` 音符：`715 Tap / 169 Hold / 13 Side`）
  - `song_id: 358` — 《不可思議のカルテ》（瀬戸麻沙美 ほか，`4B NORMAL Lv.6`，`BPM 95.7`，`598` 音符：`498 Tap / 94 Hold / 6 Side`）
  - 4 张谱面均校验 0 同轨重叠、所有段落跨度 `>= 4` 小节，`audioUrl` 与主站 `audio_index.json` 映射一致。
- [x] **中意存档复用计分与排行榜预留接口**（[archive-store.js](../djxsl/js/archive-store.js)）：
  - 与主站共用 `/api/fav/<name>`（`favorites:shared`、`favorites:currentName`、`favorites:autoSyncEnabled`、`favorites:autoSyncLastAck`），复合语种归一化与 `favoriteMapSignature` 逐字节一致。
  - `isFullPlay: false` 不写分、最高分合并、ETag 409 冲突重试不重复累加 `playCount`、主站 `clearFavorites` 自动保留 `djxsl:*` 记录。
  - 对齐 `DJXSLArchiveStore` 与主站 `window.XSL_DJXSL_ARCHIVE` 查询接口（降序数组、可选 `mode` 过滤、`songId > 0` 防自制谱串分）及 `fetchSongLeaderboard` 预留返回结构。
- [x] **主站可打歌卡片装饰与跳转**（[index.html](../index.html)、[js/app.js](../js/app.js)）：
  - 可打歌卡片（含内置谱面与本地非空草稿）启用 `.song-item.djxsl-playable` 轻盈金色橄榄边框装饰（零 `backdrop-filter: blur`）、`.djxsl-deco-badge`「音游」角标与 `[data-djxsl-link]`「去打歌」直达按钮。
  - 主站静态资源升至 `js/app.js?v=120`，`djxsl/` 升至 `style.css?v=5` / `js/main.js?v=6` 及全链路 ES Module import `?v=5`。
- [x] **自动化集成测试套件**（[djxsl_integration.test.mjs](../scripts/tests/djxsl_integration.test.mjs)）：完整覆盖 4 张谱面与清单校验、`AudioPreloader` / `OffsetCalibrator`、`DJMaxGameEngine` 核心不变量、中意存档跨模块往返与签名一致性以及主站/DJ.xsl 主题与资源版本契约。

## 架构与文件说明

| 路径 | 职责 |
| --- | --- |
| `djxsl/index.html` | 单页应用入口（选曲大厅 / 游玩模式 / 谱面编辑器 + 3 个原生 `<dialog>`），`color-scheme: light` |
| `djxsl/style.css` | 对齐主站 `theme-xiaosonglu` 的浅色森系毛玻璃样式，支持 `prefers-reduced-motion: reduce` |
| `djxsl/js/chart-schema.js` | 统一谱面 JSON Schema（`schemaVersion: 1`）、曲库筛选、清单加载、NPS 密度计算与校验 |
| `djxsl/js/audio-preloader.js` | `AudioPreloader` 全曲内存 LRU 预缓存/试听与 `OffsetCalibrator` 延迟校准节拍器 |
| `djxsl/js/game-engine.js` | 下落式音游渲染、实时时钟判定（Hold 无尾判）、计分、Fever、触控与自定义键位引擎 |
| `djxsl/js/chart-editor.js` | 波形与节拍网格编辑画布、共享预加载缓存、历史栈、防重叠拖拽与草稿生成 |
| `djxsl/js/archive-store.js` | `DJXSLArchiveStore` 云端存档无损复用、成绩合并、ETag 冲突重试与排行榜预留接口 |
| `djxsl/js/main.js` | 视图切换、状态串联、选曲大厅渲染、弹窗控制与设置持久化 |
| `djxsl/charts/index.json` | 多谱面索引清单（当前含 4 首内置真实谱面） |
| `djxsl/charts/*.json` | 正式/内置谱面 JSON 文件 |
| `djxsl/data/audio-metrics.json` | 公开音频大小清单（供筛选器剔除过短/过长音频） |
| `tools/generate_djxsl_chart.py` | CLI 自动写谱脚本（段落平滑合并）与 `--export-metrics` 导出工具 |
| `scripts/tests/djxsl_integration.test.mjs` | DJ.xsl 与主站联动集成测试套件 |

### 谱面 Schema v1 要点

- 顶层字段：`schemaVersion`、`id`、`songId`、`songName`、`displaySongName`、`artist`、`audioUrl`、`mode`（`4B` / `6B`）、`difficulty`、`level`、`bpm`、`offsetMs`、`durationMs`、`author`、`sections`、`notes`。
- 音符字段：`id`、`timeMs`、`lane`（主轨 `0..3` 或 `0..5`，侧轨 `'L'` / `'R'`）、`type`（`tap` / `hold` / `side`）、`endMs`（仅 `hold`）。
- 约束：同轨音符不得重叠（校验最小间隔 `>= 30ms`；编辑器拖拽与落点保护 `±35ms`），Hold 仅判定起按（无尾判），侧轨漏按不断连但计入准确率分母。

## 已知限制与待修问题

- [ ] **前端草稿算法较简**：编辑器内的「音频能量自动生成草稿」仅作占位参考，精度低于 Python CLI 写谱脚本。
- [ ] **不支持变速（SV / BPM Change）**：当前谱面为固定单一 BPM 与单一 `offsetMs`。
- [ ] **移动端触控体验仍需打磨**：引擎已支持多指 `pointerId` 独立追踪，但竖屏/横屏触控键区布局与视觉反馈仍待优化。
- [ ] **线上排行榜后端未实现**：目前仅完成 `fetchSongLeaderboard` 预留契约与个人存档云端同步，尚无全站排行榜服务端存储。
- [ ] **谱面云端分享未开放**：玩家自制谱草稿目前仅保存在本地浏览器或通过 JSON 导入导出流转。

## 后续开发里程碑

### M1 · 手感与核心游玩体验打磨（已完成主体）
- [x] 判定偏移校准向导（`OffsetCalibrator` 120 BPM 敲击测试）
- [x] 打击反馈特效强化（菱形光波、Combo 脉冲、Hold 持续光柱、`FAST/SLOW` 提示与误差刻度条）
- [x] 彻底去掉 Hold 尾判（零误 BREAK）
- [x] 支持玩家自定义 4B / 6B / 侧轨键位映射与持久化
- [x] 轨道上挡板（`laneCover`）与舞台暗化度（`bgDim`）调节
- [ ] 更多简洁音符皮肤与 BGA/封面背景支持

### M2 · 多曲目谱面生态与编辑器增强（部分完成）
- [x] 建立 `djxsl/charts/index.json` 多谱面清单与 4 首内置谱面
- [x] 选曲大厅 NPS 密度曲线预览与多难度切换胶囊
- [ ] 编辑器支持框选、复制/粘贴、区间镜像翻转、整段移动与批量量化吸附
- [ ] 增加 **Tap Tempo**（节拍敲击测速）与手动首拍偏移对齐微调辅助线
- [ ] 段落标记（`sections`）可视化添加、重命名与拖拽边界编辑
- [ ] 谱面体检报告（纵连预警、空拍检查）

### M3 · AI 自动写谱质量升级
- [ ] 引入更精细的频段/人声鼓点特征（可选本地离线脚本使用分离音轨或频谱通量）
- [ ] 按乐句与副歌结构优化密度曲线、双手平衡度与 4B/6B 舒适手型配置
- [ ] 批量为候选曲库挑选代表性歌曲自动制谱并建立人工复核清单
- [ ] 支持同一曲目一键生成 `NORMAL` / `HARD` / `MAXIMUM` 多梯度谱面

### M4 · 视觉、无障碍与性能打磨（主体已完成）
- [x] 主站原版浅色森系毛玻璃主题与选曲大厅改版
- [x] 音频全曲内存 LRU 预缓存、流式加载进度条与缓存复用
- [x] 原生 `<dialog>` 键盘焦点与 `prefers-reduced-motion: reduce` 精细化
- [ ] 移动端/平板竖横屏触控键区布局完善

### M5 · 社区分享与主站正式上线准备
- [x] 中意存档复用计分、个人最佳成绩同步与主站可打歌卡片入口联动
- [ ] 线上排行榜后端与防作弊校验设计
- [ ] 谱面分享/投稿流程（导出校验包、可选短链或后端存储方案评估）
- [ ] 完整跨浏览器与移动端真机回归测试（含 `viridis.love` 与 `pages.dev` 双端核验）
- [ ] 评估并移除 `noindex, nofollow`
