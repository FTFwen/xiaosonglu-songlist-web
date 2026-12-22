# DJ.xsl 开发进度与路线图

[返回项目 README](../README.md) · [维护指南](maintenance.md)

## 当前状态与访问方式

- **版本**：`v0.4 冻结全库、双端隔离与 Deemo×Cytus 触控版`（更新日期：2026-12-22）
- **访问地址**：`https://viridis.love/djxsl/`（以及 Pages 镜像 `https://xsl-songlist.pages.dev/djxsl/`）
- **入口策略**：已在主站可打歌卡片上提供「音游」角标、`4B/6B` / `M8` 模式与个人最佳成绩胶囊（`.djxsl-score-pill`）及「去打歌」直达跳转；页面暂保留 `noindex, nofollow` 阶段标记，待线上终验后评估正式放开。
- **数据红线**：DJ.xsl 仅只读消费冻结快照 `djxsl/data/song-snapshot.json` 与 `djxsl/audio-vault/`（主站 `data/xiaosonglu/*.json` 与 `js/data.js` 零改动，不再自动覆盖 DJ.xsl 曲库）。

## 已完成内容

### M0 · 白模原型（v0.1）
- [x] 合规单曲自动筛选、DJMax Respect V 风格游玩引擎、内置波形谱面编辑器、独立子路径部署与预检。

### v0.2 · 音游体验升级与主站歌单联动
- [x] `AudioPreloader` 强制全曲内存 LRU 预缓存与试听淡入淡出。
- [x] `OffsetCalibrator` 120 BPM 延迟校准向导、自定义键位持久化、菱形光波与 `FAST/SLOW` 误差刻度条。
- [x] 主站原版浅色森系毛玻璃主题（`theme-xiaosonglu`、`color-scheme: light`、3 个原生 `<dialog closedby="any">`、无节日皮肤）。
- [x] 与主站中意存档 `/api/fav/<name>` 无损共用（复合语种归一化与 `favoriteMapSignature` 逐字节一致）。

### v0.3 · 多难度谱面、新机制与段位排行榜
- [x] 3 类新音符机制：`catch`（滑键/接音）、`side_hold`（侧轨飞翼长按）、`critical`（黄金重音 `±48ms`、`2.2× Fever`），彻底移除 `mine` 荆棘避障。
- [x] 3 套互补 Python 写谱引擎：`stft-hpss`、`lyrics-melody`、`pattern-grammar`。
- [x] 9 大段位 24 阶排位系统（`新芽 III` → `皆传 · 枼绿神域`）、R2 世界段位榜/单曲榜 API（`functions/api/djxsl/leaderboard.js`，SHA-256 `x-djxsl-visitor` 防冒名）与个人双榜。

### v0.4 · 冻结全库、双端严格隔离、Deemo×Cytus `M8` 与手感终极打磨
- [x] **355 曲冻结快照与本地音频保险库**：
  - 放开 `sing_count === 1` 限制，冻结全部 **355 首完整合规曲目**（`245` 单次 + `110` 多次演唱）至 `djxsl/data/song-snapshot.json` 与 `djxsl/audio-vault/`，仅通过显式 CLI `--update-song` 更新单曲，防止主站更新意外覆盖。
  - `deploy_web.ps1` 预检已排除 `djxsl/audio-vault` 上线体积。
- [x] **手机专属 Deemo × Cytus 横屏 8 轨触控（`M8`）与强制横屏门禁**：
  - `platform: 'mobile'`、`mode: 'M8'`（8 轨无框宽舞台、可变跨度 `span: 1..3` 琴键条、对称 `±0.85` 轨宽热区容差、Cytus 趋近光环、丝带滑键链、**任意时刻同时在线手指数 `<= 2`**、0 侧轨、0 `mine`）。
  - 彻底放弃手机竖屏适配，采用不可关闭的全屏阻塞门禁 `#mobilePortraitGate`（竖屏自动暂停并停试听，横屏自动解锁并重绘，无跳过按钮）；`body[data-platform="mobile"]` 专为手机横屏紧凑布局优化。
- [x] **PC 与手机双端严格隔离（零平台切换按钮）**：
  - 自动按设备识别 `'pc'` / `'mobile'`，不提供任何平台切换按钮；分开清单（`index-pc.json` 842 张 / `index-mobile.json` 838 张）、分开计分与段位键（`djxsl:score:` / `djxsl:profile:v1` vs `djxsl:mscore:` / `djxsl:mprofile:v1`）、分开世界/单曲排行榜。
  - `index.json`（`schemaVersion: 3`）汇总 355 曲双端可用性；32 个 `notesCompact` 分片包（`pc-00..15.json` / `mob-00..15.json`）按需懒加载缓存。
- [x] **Hold / SideHold 提前松手判定修复**：
  - 全按至 `endMs` 或宽限窗内（`endMs - 140ms`）松手保留原判定（`MAX 100%`）；提前松手 PC/M8 `hold` 转为 `BREAK`（回退头部判定、断 Combo、重置 Fever），`side_hold` 转为 `SIDE MISS`（回退 `accSum`、不断 Combo）；`togglePause()` 暂停期间松手绝不误罚。
- [x] **PC 独立左右外侧轨（`L⇧ / R⇧`）视觉重构**：
  - 从「主轨下方半宽叠层」升级为 **最左 `L` + 中间主轨 + 最右 `R` 三段独立轨道**（暖琥珀暗棕底 + `6px` 琥珀金分隔导轨、顶部实时键位提示 + `SIDE`、独立底部 `L⇧/R⇧` 键帽、点击热区与粒子/光波严格对齐外侧轨）。
- [x] **osu!mania Ranked 反 DNA & Hold 占比重构 + 16 张手写 SC 精修**：
  - 全库 `1,664` 张分片谱面达到 **`total_dna_ge6 === 0`、`global_max_dna <= 5`**（左右手均衡 `48.8%–54.1%`）；分难度科学下调 Hold 占比（`pc NORMAL 7.6%` / `pc HARD 11.3%` / `pc MAXIMUM 12.8%`；`mobile NORMAL 7.7%` / `mobile HARD 8.8%` / `mobile MAXIMUM 9.2%`），并精简 PC 外侧轨密度。
  - 保留并精修 **16 张独立纯手写 `SC` 演出谱**（原 4 张 + 新增 6 首最高频曲 `sing_count >= 4` 双端 12 张：`63 世末歌者`、`1 少女レイ`、`67 蝴蝶`、`6 プロポーズ`、`3 人间应又雪`、`258 丑马`）。
  - Live `chart-schema.js` v3 全量校验 `1,680 / 1,680`（`0` 错误、`0` 重叠、`0` `mine`、`M8 <= 2` 手）。
- [x] **v0.4 回归测试与修复**：
  - 修复 `els.npsSvg` 使用 `setAttribute`/`removeAttribute('hidden')` 兼容 SVGElement；
  - 扩充 [djxsl_integration.test.mjs](../scripts/tests/djxsl_integration.test.mjs) 全面覆盖 355 曲快照、32 分片包 + 16 SC 全量校验、Hold 提前松手与暂停保护、PC 外侧轨与 M8 对称热区、反 DNA/Hold 预算审计、双端隔离存档及强制横屏门禁契约。

## 架构与文件说明

| 路径 | 职责 |
| --- | --- |
| `djxsl/index.html` | 单页应用入口（4 视图 + 3 原生 `<dialog>` + `#mobilePortraitGate`），`style.css?v=11` / `js/main.js?v=12` |
| `djxsl/style.css` | `theme-xiaosonglu` 浅色森系毛玻璃 + 手机纯横屏布局与强制横屏门禁样式 |
| `djxsl/data/song-snapshot.json` | 355 首合规曲目冻结快照（`245` 单次 + `110` 多次） |
| `djxsl/audio-vault/` | 本地音频硬链接保险库（防覆盖，排除上线部署） |
| `djxsl/js/chart-schema.js` | Schema v3（`4B/6B/M8`）、`notesCompact` 解包、`detectPlatform`、M8 并发手数校验、快照加载 |
| `djxsl/js/audio-preloader.js` | `AudioPreloader` LRU 预缓存与 `OffsetCalibrator` 校准节拍器 |
| `djxsl/js/game-engine.js` | PC 三段独立外侧轨 / M8 宽屏触控渲染、Hold 提前松手判定、`catch`/`critical` 引擎（`?v=9`） |
| `djxsl/js/chart-editor.js` | 波形编辑画布、放置类型切换（`tap/catch/critical`）、防重叠拖拽 |
| `djxsl/js/dan-rating.js` | 9 大段位 24 阶排位算法、B20 评估与冲段推荐 |
| `djxsl/js/archive-store.js` | 双端隔离存档同步（`djxsl:score/profile` vs `djxsl:mscore/mprofile`）、排行榜上报与双榜查询 |
| `djxsl/js/main.js` | 强制横屏门禁、双端分流、多难度选曲台、排位结算卡与 `#view-rank`（全链路 import `?v=8`、`game-engine.js?v=9`） |
| `djxsl/charts/index.json` | `schemaVersion: 3` 双端曲目可用性总表（355 曲） |
| `djxsl/charts/index-pc.json` / `index-mobile.json` | PC（842 张）与 Mobile（838 张）独立谱面清单 |
| `djxsl/charts/packs/{pc,mob}-00..15.json` | 32 个 `notesCompact` 压缩分片包（1,664 张） |
| `djxsl/charts/sc-*.json` / `mob-sc-*.json` | 16 张独立纯手写 `SC` 演出谱面 |
| `functions/api/djxsl/leaderboard.js` | 双端隔离世界/单曲排行榜 R2 API（SHA-256 防冒名 + ETag 并发重试） |
| `scripts/tests/djxsl_integration.test.mjs` | DJ.xsl v0.4 全链路确定性集成测试套件 |

## 已知限制与后续方向

- [ ] 移动端/平板真机多浏览器手势兼容与触觉反馈（Haptics）体验实测。
- [ ] 谱面变速（SV / BPM Change）与玩家谱面云端分享投稿。
- [ ] 线上排行榜服务端回放/摘要反作弊增强。
- [ ] 完整双端（`viridis.love` 与 `pages.dev`）线上终验后评估移除 `noindex, nofollow`。
