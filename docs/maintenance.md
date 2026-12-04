# 仓库维护指南

[返回项目 README](../README.md)

## Git 协作

从 `main` 拉取最新提交后，先检查 `git status --short`。按改动范围暂存文件，再用 `git diff --cached --stat` 和 `git diff --cached --check` 检查提交。曲库快照通常同时涉及 `data/xiaosonglu/`、`data/lyrics/`、`js/data.js` 和工坊镜像。修改页面引用的 JS 或 CSS 后，检查对应 HTML 的缓存版本号。

歌切音频、下载视频、缓存和凭据留在本机。二创音频随站点版本维护在 `assets/derivative/`。

## 定时更新

| 任务 | 入口 |
| --- | --- |
| 歌切、曲库和新歌歌词 | [run_scheduled_song_pipeline.ps1](../xsl-web-tools/run_scheduled_song_pipeline.ps1) |
| 直播弹幕、梗库及计数 | [run_scheduled_memes_pipeline.ps1](../xsl-web-tools/run_scheduled_memes_pipeline.ps1) |

存在待审歌切时，核实歌曲、来源和合集分 P 后再继续。歌词 V3 随新歌增量处理，人工共享校准优先。

## 生产部署

准备 Git、Node.js、PowerShell 和完整的本地歌切音频。部署凭据用本机环境变量 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`，或用脚本允许的 Wrangler OAuth 登录。Pages 绑定和 Secrets 单独配置。

```powershell
.\xsl-web-tools\deploy_web.ps1
.\xsl-web-tools\deploy_web.ps1 -Deploy -AllowOAuth -VerifyBaseUrl https://viridis.love
```

[部署脚本](../xsl-web-tools/deploy_web.ps1)从 Git HEAD 组装发布目录，然后覆盖指定文件、注入音频并进行校验。新增站点文件时，先纳入 Git 或部署脚本已有的覆盖和验证清单。发布后核对歌曲数量、抽样音频、静态哈希和 API。[生产站](https://viridis.love/) · [Pages 镜像](https://xsl-songlist.pages.dev/)
