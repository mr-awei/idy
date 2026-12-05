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

## 抖音接口矩阵（自检结果）

隐藏窗口页内 fetch 方式验证：所有接口共用 `persist:douyin` 会话，设置页「抖音接口自检」可一键复跑。

| 接口 | 路径 | 状态 | 说明 |
| --- | --- | --- | --- |
| 用户资料 | `/aweme/v1/web/user/profile/other/` | 可用 | 昵称/签名/作品数/获赞/粉丝/关注/抖音号/头像 |
| 作品列表 | `/aweme/v1/web/aweme/post/` | 可用 | 每页 8~18 条，带封面/时长/统计/`mix_info` |
| 作品详情 | `/aweme/v1/web/aweme/detail/` | 可用 | 私密或已删作品返回空体，属正常 |
| 评论列表 | `/aweme/v1/web/comment/list/` | 可用 | 含作者/点赞/回复数，示例作品 2056 条 |
| 相关推荐 | `/aweme/v1/web/aweme/related/` | 可用 | 每页 10 条 |
| 合集列表 | `/aweme/v1/web/mix/aweme/` | 可用 | 需 `mix_id`，可取自 post 返回的 `mix_info.mix_id` |
| 热搜榜 | `/aweme/v1/web/hot/search/list/` | 可用 | 30 条，含热度值 |
| 搜索 | `/aweme/v1/web/general/search/single/` | 需登录 | 未登录返回 `status_code=2483`「请先登录，再继续搜索吧」 |
| 我的资料 | `/aweme/v1/web/user/profile/self/` | 需登录 | 已实现，登录后自动可用 |
| 我的点赞 | `/aweme/v1/web/aweme/favorite/` | 需登录 | 已实现，返回 aweme 列表 |
| 我的收藏 | `/aweme/v1/web/listcollection/` | 需登录 | 已实现，返回 aweme 列表 |
| 我的关注 | `/aweme/v1/web/user/following/list/` | 需登录 | 已实现，返回用户列表 |
| 我的粉丝 | `/aweme/v1/web/user/follower/list/` | 需登录 | 已实现，返回用户列表 |

登录：`我的`页点「登录」弹出 520×760 窗口，加载 douyin.com 后自动唤出扫码弹窗，主进程轮询 `sessionid` cookie，命中即关闭并在页面显示真实昵称与喜欢/关注/粉丝数。登录态与隐藏数据窗口共用 `persist:douyin`，个人接口随即可用。

不走隐藏窗口的替代方案已验证失败：主进程 `session.fetch` 直连返回 `403 Blocked by ArgusSecurityPlugin Uifid Not Found`（`uifid` 由站点 JS 注入，无法自行构造），因此接口层必须保留页内 fetch。

## 已知坑：bitbrowser:// 协议弹窗

抖音网页脚本会周期性把页面跳到 `bitbrowser://cc`（指纹浏览器探测/唤起）。普通 Chrome 静默丢弃，Electron 会转给 Windows ShellExecute，系统在无 handler 时弹出「获取打开此'bitbrowser'链接的应用」。

修法：`main.js` 里对所有 webContents 拦截非 http(s)/file/idy 协议的 `will-navigate`、`will-frame-navigate`、`setWindowOpenHandler`，命中写 `data/nav-block.log`。系统侧可另加静默 handler（`tools/bbhook.vbs`）兜住其它程序，不需要时 `Remove-Item 'HKCU:\Software\Classes\bitbrowser' -Recurse` 删除。

## 作者资料采集（2026-12-05）

设置页「作者资料采集 · 采集/更新」会按 SEC_UID 拉 `user/profile/other`，补齐头像（下载缓存到 `data/cache/avatars`）、简介、抖音号、UID、作品数/获赞/粉丝/关注；缺失 SEC_UID 的作者用最近 5 条本地作品的 aweme id 逐条反查，私密/已删作品拿不到就跳过。

作者姓名永远保持本地目录名：`author.name` 只由扫描写入，抖音改名只更新 `dy_nickname`，作者页标题显示原姓名，副行写「抖音当前昵称：xxx」。

当前覆盖：99/102 位作者有头像文件、简介 96 位；剩下 3 位（49 / Sunshine / 奶瓶不ping）全部作品返回「因作品权限设置，暂时无法查看」，公开接口无法获得身份信息。
