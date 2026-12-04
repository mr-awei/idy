# IDY — 抖音作者作品本地播放器

抖音电脑版风格的本地素材播放器，素材目录只读，不污染。

## 当前状态

首个可运行版本已在 `E:\idy` 落地：Electron + SQLite 索引 + 抖音风格 UI。

- 素材扫描：`F:\抖音工具x64\作品\作者作品`，实测 102 位作者 / 54,563 个视频 / 3,061 个图集 / 123 个合集 / 约 402 GB
- 本地库：`E:\idy\data\library.db`（开发版）；安装版在 `%APPDATA%\IDY\data`
- 已实现：推荐/精选网格、作者主页、搜索、全屏播放、图集、小窗、本地评论、点赞/收藏/历史、深浅主题、索引重建
- 封面：优先抖音原封面（`idy://thumb` 首次访问时按 aweme id 拉取详情并缓存），取不到再用 ffmpeg `thumbnail` 滤镜在前 10 秒挑代表帧
- 抖音数据：`src/main/douyin.js` 在隐藏窗口的页内上下文发请求，复用 douyin.com 自己的 cookie/ttwid/`__ac_signature`，无需自算 `a_bogus`；已打通 `aweme/detail`、`user/profile/other`、`aweme/post`，设置页/作者页可一键同步真实的文案、点赞、收藏、粉丝与头像
- 作者资料：扫描时读 `作者信息.txt`（SEC_UID / UID / 抖音号 / 作品数 / 获赞 / 粉丝 / 头像地址 / 签名 / 最后作品ID）；没有信息文件的作者用最近作品 id 反查 SEC_UID，头像按需从 CDN 缓存
- 登录：数据层（`Douyin.loginState()`、`self()`）与 UI 入口均已预留，V1 不启用；点赞/评论目前只写本地库
- 播放内核：首版 Chromium `<video>`；libmpv 作为后续替换点，接口保持不变

## 开发

```powershell
cd E:\idy
npm start          # 启动桌面版
npm run scan       # 只重建索引
npm run dist       # 生成 Windows 安装包到 release\
```

安装包：`release\IDY Setup 0.1.0-dev.exe`，安装时可自选目录，桌面/开始菜单快捷方式为“IDY 抖音本地版”。

## 目录

| 路径 | 用途 |
|---|---|
| `PRD.md` | 当前有效需求文档 v4.1 |
| `docs/TECH-DESIGN.md` | 技术设计 v1.1 |
| `prototype-v2/` | 第二版单页原型 + 截图（仅供比对） |
| `src/main/` | 主进程：窗口、`idy://` 协议、IPC、扫描 |
| `src/renderer/` | 渲染层：抖音风 UI、虚拟网格、播放器、小窗 |
| `data/` | 开发期索引与封面缓存（不提交） |
| `build/` | 安装包图标 |
| `release/` | 安装包输出 |

## 关键约束

- 素材根只读，零写入；程序、索引、缓存、截图均不得落到素材目录
- 导航仅 7 项：精选/推荐/关注/我的/收藏/历史/设置；不做直播、放映厅、短剧、热点、游戏
- 首版含小窗播放、本地评论；账号登录只预留数据层与 UI，V1 不启用
- 数据结构预留采集器升级空间：`work` 表保留 `douyin_id/year/quarter/mix_id`，新字段以加列迁移
