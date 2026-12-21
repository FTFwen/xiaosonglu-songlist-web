# DJ.xsl 开发进度与路线图

[返回项目 README](../README.md) · [维护指南](maintenance.md)

## 当前状态与访问方式

- **版本**：`v0.1 白模原型`（更新日期：2026-12-22）
- **隐藏预览地址**：`https://viridis.love/djxsl`（以及 Pages 镜像 `https://xsl-songlist.pages.dev/djxsl/`）
- **入口策略**：当前为内部试玩原型，已配置 `noindex, nofollow`，**暂不在主站导航、首页或公开文档中添加任何入口**。
- **数据红线**：只读消费主站 `data/xiaosonglu/song_catalog.json` 与 `audio_index.json`，以及由本地 `audio_asset_baseline.json` 导出的纯字节清单 `djxsl/data/audio-metrics.json`；**禁止**手动修改 `data/xiaosonglu/*.json` 与 `js/data.js`。

## 已完成内容（M0 · 白模原型）

- [x] **合规单曲自动筛选**：从主站 **473 首**歌曲中自动筛选完整、仅唱过 1 次（`sing_count === 1`）、排除半首/清唱/ED/重唱等标注、具备本地音频且文件大小在合规区间的曲目（当前筛出 **245 首**）。
- [x] **DJMax Respect V 风格游玩引擎**（[game-engine.js](../djxsl/js/game-engine.js)）：
  - 支持 `4B`（`DFJK`）与 `6B`（`SDFJKL`）主轨 + 左右 `Shift` 侧轨（Side Track 漏按不断 Combo，仅扣准度）。
  - 支持 Tap / Hold（头尾双判） / Side Track 三类音符。
  - `MAX 100%~1% / BREAK` 分级判定、Fever `2X–5X` 倍率（Auto / Space 手动）、1,000,000 分纯准确率计分与 `S / A / B / C` 评级。
  - Web Audio 精准时钟 + `HTMLAudioElement` 回退、低延迟打击音效、`visibilitychange` 自动暂停与 `2200ms` Lead-in 倒计时。
- [x] **内置可视化谱面编辑器**（[chart-editor.js](../djxsl/js/chart-editor.js)）：
  - 纵向音频波形 + 小节节拍网格 + 段落色块（`intro / verse / pre-chorus / chorus / bridge / outro`）。
  - `1/1 ~ 1/16` 节拍吸附、左键放置/拖拽拉成 Hold、右键或橡皮擦删除、50 步撤销/重做（`Ctrl+Z` / `Ctrl+Y`）。
  - 节拍器与音符提示音、前端简易能量生成草稿、`localStorage` 暂存/恢复示例原谱、导出/复制/导入 JSON、携带内存草稿直接进入试玩。
- [x] **Python CLI 自动写谱脚本**（[generate_djxsl_chart.py](../tools/generate_djxsl_chart.py)）：
  - 纯 Python 标准库 + 本机 `ffmpeg`，分析能量包络与自适应起始点，联合 1/2/4/8 拍线性插值自相关锁定 BPM 与 2ms 精度首拍相位，切分段落并生成无同轨重叠谱面。
  - 提供 `--export-metrics` 子命令生成公开音频大小清单 `djxsl/data/audio-metrics.json`（仅含相对路径与字节数，不含内部哈希）。
- [x] **首支示例真实谱面**：[song-437-yoru-ni-kakeru.json](../djxsl/charts/song-437-yoru-ni-kakeru.json) — 《夜に駆ける》（YOASOBI，`song_id: 437`，`BPM 130.0`，`offsetMs: 360.6`，`848` 音符：`686 Tap / 143 Hold / 19 Side`，0 重叠）。
- [x] **独立子路径部署与校验**：已将 `djxsl/` 接入 [deploy_web.ps1](../xsl-web-tools/deploy_web.ps1) 的 `$overlaySubtrees`、本地资源预检与静态哈希校验清单，同步发布至 Cloudflare Pages 与阿里云 ECS（`viridis.love`）。
- [x] **UI 细节初修**：顶部避让式 Toast 提示（不再遮挡编辑器底栏键位字母）、模式下拉框文案精简防换行、返回主站链接改为 `/`。

## 架构与文件说明

| 路径 | 职责 |
| --- | --- |
| `djxsl/index.html` | 单页应用入口（选曲与筛选 / 游玩模式 / 谱面编辑器三视图），`noindex, nofollow` |
| `djxsl/style.css` | 暗色街机谱面区 + 小松绿点缀风格，支持 `prefers-reduced-motion: reduce` |
| `djxsl/js/chart-schema.js` | 统一谱面 JSON Schema（`schemaVersion: 1`）、主站曲库筛选、节拍吸附、校验与导出 |
| `djxsl/js/game-engine.js` | 下落式音游渲染、判定、计分、Fever 与音频时钟引擎 |
| `djxsl/js/chart-editor.js` | 波形与节拍网格编辑画布、历史栈、预览与草稿生成 |
| `djxsl/js/main.js` | 视图切换、状态串联、`localStorage` 草稿管理与事件绑定 |
| `djxsl/charts/*.json` | 正式/示例谱面 JSON 文件 |
| `djxsl/data/audio-metrics.json` | 公开音频大小清单（供筛选器剔除过短/过长音频，避免请求内部 baseline 文件） |
| `tools/generate_djxsl_chart.py` | CLI 自动写谱脚本与 `--export-metrics` 导出工具（仅本地/仓库保留，不上线） |

### 谱面 Schema v1 要点

- 顶层字段：`schemaVersion`、`id`、`songId`、`songName`、`displaySongName`、`artist`、`audioUrl`、`mode`（`4B` / `6B`）、`difficulty`、`level`、`bpm`、`offsetMs`、`durationMs`、`author`、`sections`、`notes`。
- 音符字段：`id`、`timeMs`、`lane`（主轨 `0..3` 或 `0..5`，侧轨 `'L'` / `'R'`）、`type`（`tap` / `hold` / `side`）、`endMs`（仅 `hold`）。
- 约束：同轨音符不得重叠（校验最小间隔 `>= 30ms`），侧轨漏按不断连但计入准确率分母。

## 已知限制与待修问题

- [ ] **单谱面硬编码**：当前仅加载 `charts/song-437-yoru-ni-kakeru.json`，尚未建立 `charts/index.json` 多谱面索引机制。
- [ ] **前端草稿算法较简**：编辑器内的「音频能量自动生成草稿」仅作占位参考，精度低于 Python CLI 写谱脚本。
- [ ] **不支持变速（SV / BPM Change）**：当前谱面为固定单一 BPM 与单一 `offsetMs`。
- [ ] **移动端触控未适配**：游玩区仅支持桌面物理键盘，尚未提供触控轨道与横竖屏布局优化。
- [ ] **无云端谱面分享与成绩同步**：玩家编辑草稿与游玩成绩目前仅保存在本地浏览器，无跨设备持久化或分享链接。
- [ ] **音频解码耗时**：首次在编辑器打开较长曲目时需完整解码 `.m4a` 生成波形，缺少进度指示与缓存复用。

## 后续开发里程碑

### M1 · 手感与核心游玩体验打磨
- [ ] 判定偏移校准向导（Audio / Visual Offset 敲击测试）
- [ ] 打击反馈特效强化（键光、判定文字弹出动画、Hold 持续光柱、Combo 脉冲、Early/Late 提示）
- [ ] Hold 尾判与松手宽容度微调，减少误 BREAK
- [ ] 支持玩家自定义 4B / 6B / 侧轨键位映射与持久化
- [ ] 游玩背景封面/氛围暗化与轨道透明度、挡板（BGA 亮度 / Note Skin）调节

### M2 · 多曲目谱面生态与编辑器增强
- [ ] 建立 `djxsl/charts/index.json` 多谱面清单与曲目多难度切换（`4B/6B` × `NM/HD/MX/SC`）
- [ ] 编辑器支持框选、复制/粘贴、区间镜像翻转、整段移动与批量量化吸附
- [ ] 增加 **Tap Tempo**（节拍敲击测速）与手动首拍偏移对齐微调辅助线
- [ ] 段落标记（`sections`）可视化添加、重命名与拖拽边界编辑
- [ ] 增加音符密度曲线/NPS 预览与谱面体检报告（纵连预警、同轨重叠、空拍检查）

### M3 · AI 自动写谱质量升级
- [ ] 引入更精细的频段/人声鼓点特征（可选本地离线脚本使用分离音轨或频谱通量）
- [ ] 按乐句与副歌结构优化密度曲线、双手平衡度与 4B/6B 舒适手型配置
- [ ] 批量为候选曲库挑选代表性歌曲自动制谱并建立人工复核清单
- [ ] 支持同一曲目一键生成 `NORMAL` / `HARD` / `MAXIMUM` 多梯度谱面

### M4 · 视觉、无障碍与性能打磨
- [ ] 小松绿主题视觉升级与多套简洁音符皮肤
- [ ] 音频解码缓存、加载进度条与大谱面 Canvas 绘制性能优化
- [ ] 移动端/平板触控游玩适配与响应式布局完善
- [ ] `prefers-reduced-motion: reduce` 精细化与键盘焦点/ARIA 无障碍审计

### M5 · 社区分享与主站正式上线准备
- [ ] 谱面分享/投稿流程（导出校验包、可选短链或后端存储方案评估）
- [ ] 本地最佳成绩/Clear 状态记录与可选线上排行榜设计
- [ ] 完整跨浏览器与移动端回归测试（含 `viridis.love` 与 `pages.dev` 双端核验）
- [ ] 移除 `noindex, nofollow` 并在主站导航/子站卡片正式开放入口
