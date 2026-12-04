# 小松绿歌单

小松绿的歌切和演唱记录索引。支持查找歌曲和直播场次、在线播放、收藏、评分和画中画歌词。站点还收录白烁制作的二创，并提供按钮墙、烂梗库和 24 点小游戏。

[打开歌单](https://viridis.love/) · [Pages 镜像](https://xsl-songlist.pages.dev/) · [按钮墙](https://viridis.love/buttons/) · [24 点](https://viridis.love/24xsl/)

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| [index.html](index.html)、[js/](js/)、[css/](css/) | 歌单、播放器、评分和画中画歌词 |
| [buttons/](buttons/)、[memes/](memes/)、[24xsl/](24xsl/)、[calc/](calc/) | 按钮墙、烂梗库、24 点和计算工具 |
| [workshop/](workshop/) | 工坊页面及主站歌单镜像 |
| [data/xiaosonglu/](data/xiaosonglu/)、[data/lyrics/](data/lyrics/) | 曲库、演唱历史、音频索引和歌词 |
| [assets/](assets/) | 图标、字体、背景和二创音频 |
| [functions/](functions/)、[workers/listen-room/](workers/listen-room/) | Cloudflare Pages API 和听歌房间 Worker |
| [scripts/](scripts/)、[tools/](tools/)、[xsl-web-tools/](xsl-web-tools/) | 数据构建与校验、音频处理、定时任务和部署 |
| [docs/](docs/) | 维护文档 |

## 本地预览

在仓库根目录运行 `python -m http.server 8000 --bind 127.0.0.1`，然后访问 [本地歌单](http://127.0.0.1:8000/)。评分等 API 需要配置 Pages Functions 与 R2。歌切音频由采集管线存放在本地 `assets/audio/`，克隆后需补齐文件才能完整试听和校验。

## 数据与测试

补录时先确认 B 站合集分 P 与歌曲的对应关系，再通过脚本导入并生成主站与工坊数据。[导入脚本](scripts/import_curated_songs.mjs) · [构建脚本](scripts/build_xiaosonglu_song_data.mjs)

```powershell
node scripts/validate_song_data.mjs
node scripts/validate_lyrics.mjs
$tests = Get-ChildItem -Path scripts/tests/*.test.mjs | ForEach-Object FullName
node --test --test-isolation=none $tests
```

歌词校验会核对本地音频指纹。匹配情况和待复核条目见[歌词报告](data/lyrics/REPORT.md)。

## 部署与维护

部署脚本会组装并校验 Cloudflare Pages 发布目录，并注入本地歌切音频。

```powershell
.\xsl-web-tools\deploy_web.ps1
.\xsl-web-tools\deploy_web.ps1 -Deploy -AllowOAuth -VerifyBaseUrl https://viridis.love
```

- Git 协作、定时任务和生产部署见[维护指南](docs/maintenance.md)。
- V3 歌词对齐和共享校准保护见[歌词对齐](docs/live-lyrics-alignment.md)。
- 访客身份、接口和存储见[歌曲评分](docs/rating-feature.md)。
- 样式约定和回归检查见[界面交接](docs/ui-handoff.md)。
- 独立 Worker 的部署见[听歌房间](workers/listen-room/README.md)。

代码许可见 [LICENSE](LICENSE)。
