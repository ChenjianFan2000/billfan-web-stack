# vote.billfan.cn 部署记录

部署日期：2026-11-06（Asia/Shanghai）。

- 来源：`ChenjianFan2000/billfan-web-stack`，提交 `9109424f4c3a8696c4331c2d847df66a81941249`。
- 在线地址：`https://vote.billfan.cn/`；选手页 `/players`；管理页 `/admin`。
- 运行版本：`/opt/dankou-vote/releases/20261107T065057-1358861`，由 `/opt/dankou-vote/current` 指向。
- 服务：`dankou-vote.service`，开机启动，监听 `127.0.0.1:8020`。
- Python：独立运行环境 `/var/www/runtimes/cpython-3.14.3-linux-x86_64-gnu`；主站 Python 环境未升级。
- 数据：`/var/lib/dankou-vote/vote.sqlite3`（身份、场次目录和 default 场），其他场次 `/var/lib/dankou-vote/shows/<slug>.sqlite3`；账号 `dankou-vote`。
- 私密管理入口：仅在可信终端执行 `sudo cat /etc/dankou-vote/admin-url.txt`，不要把输出提交到仓库。
- 部署备份：`/var/backups/dankou-vote/20261107T065057-1358861`；上版 `20261106T042721-1341040` 由 `/opt/dankou-vote/previous` 指向。
- 证书：`/etc/letsencrypt/live/vote.billfan.cn/`，本次有效期至 2027-02-04；`certbot-renew.timer` 已启用。
- 续期重载：模板 `deploy/certbot/dankou-vote-nginx`，活动文件 `/etc/letsencrypt/renewal-hooks/deploy/dankou-vote-nginx`。

## 本机部署调整

`scripts/deploy/deploy_vote.sh` 在 Nginx reload 后增加有限次数的 HTTPS 健康重试。Nginx 接受 reload 信号后，新 worker 尚未接管时，请求可能短暂使用旧虚拟主机证书；重试仍验证域名、证书和 API，不跳过 TLS 校验。原脚本保存在 `backups/vote/reload-readiness-fix/deploy_vote.sh.original`。部署时此调整仅保存在服务器，现已纳入下文 GitHub 同步。

后续从此服务器部署时应明确使用独立 Python：

```bash
cd /var/www
PATH=/var/www/runtimes/cpython-3.14.3-linux-x86_64-gnu/bin:$PATH bash scripts/deploy/deploy_vote.sh
bash scripts/deploy/verify_vote.sh
```

## 已执行验收

- 后端接口 21 项、前端状态 12 项、模拟 DOM 7 项通过，共 40 项。
- `verify_vote.sh` 通过：服务、HTTP 跳转、HTTPS、公共 DNS、三个页面、凭证文件权限。
- 实际 HTTPS 管理员登录、SSE 初始推送、退出、未登录 401 检查通过；没有添加选手或投票。
- 12 个公开静态文件经 HTTPS 下载后与运行版本逐个 SHA-256 校验一致；运行服务源码 18 个文件与指定 GitHub 提交一致。
- Nginx、主站和童年站服务正常；两站首页 HTTPS 返回 200；`phase0_verify.sh` 完成，查询公网 IP 的辅助服务不可达。
- 证书续期 hook 语法和执行成功。
- 本机无头 Chrome 启动超时，未取得页面截图；DOM 检查不代表手机视觉验收。正式活动前需使用真实手机演练和按预计观众数量压测。

首次上线选手名单为空；由管理员录入真实选手并开启投票。

## 2026-11-06 昵称功能更新

- 首页弹幕区新增“设置我的昵称”与修改入口；最多 20 个 Unicode 字符，留空恢复“现场观众”。
- 昵称随观众身份保留，新弹幕保存发送时的昵称；漂浮弹幕、消息列表与后台显示昵称。后台禁言继续按原观众身份执行。
- 新增 `PUT /api/profile`，仅修改当前观众；私有 `me` 事件同步同一身份，保留版本和身份切换保护。
- users/messages 的 username 为自动新增列，旧投票、弹幕、选手与凭证保留，数据库按部署脚本在线备份。
- 后端 30 项、前端状态 14 项、DOM 8 项通过，共 52 项。公网另验证昵称保存、SSE 快照、恢复身份和清空；没有向现场发送测试弹幕或投票。
- 静态资源版本号更新为 v=2；公网下载与本次发布文件逐一校验。
- 部署时源码变更仅位于 `/var/www/services/vote` 与相关测试中；现已纳入下文 GitHub 同步，后续更新时需保留昵称功能。
- 修改前文件备份：`/var/www/backups/vote/20261106T035159Z-usernames`。

## 2026-11-06 场次管理与完整导出更新

- 上线时间：2026-11-06 12:27（Asia/Shanghai）；观测起始时间 1793939253950（UTC Unix 毫秒）。
- 管理页顶部可创建和切换管理场次，点击“设为首页场次”才修改首页入口；已打开首页的观众通过 SSE 跟随，固定 /s/<slug>、/s/<slug>/players 入口保持原场次。管理链接和密码保持有效。
- 原有数据留在 default 场；新场投票、弹幕、禁言独立，观众身份和昵称跨场共享。上线验收没有创建演示场次、选手、测试观众、票或弹幕。
- ZIP 含完整 JSON 与 15 个数据集 CSV：演员、观众、弹幕（含删除记录）、当前选择、票数调整、管理与场次审计、观测时间线、前台区间、区间和演员汇总、投票时序、分钟/网络/指纹聚合。
- 每段前台区间按本场首次出现的持久身份统计新入场；重复上台分段，刷新不重复计算。成功请求重试不重复记录。原有 6 个身份标记 legacy_unknown，不推测历史入场；原有 1 条弹幕保留。共用网络或指纹相同只作调查线索。
- 后端 40 项、前端状态 17 项、DOM 10 项通过，共 67 项；新增真实 TCP SSE 测试验证首页跟随与固定链接保持原场，另覆盖跨场身份/禁言/票/弹幕隔离、重复上台边界与导出幂等。
- 在线备份的生产副本升级演练通过：全部既有 contestants/users/votes/messages/adjustments/audit/meta 行的 SHA-256 与升级前一致，旧身份不计入新增。
- 部署备份脚本覆盖主库和所有 shows/*.sqlite3，每份使用在线 SQLite 备份并执行 quick_check；临时双库含 WAL 场景验证通过。回退只切换代码，不自动恢复旧数据库。
- 公网 HTTPS 验收通过：首页、管理页、名单页、default 固定入口/名单、未知场次 404、导出未登录 401、管理员登录/目录/快照/完整 ZIP/SSE/退出；静态文件及服务源码与发布版本匹配。Nginx 模板与活动配置一致，主站和童年站服务正常且 HTTPS 200。
- 修改前源码备份、迁移演练与验收报告：/var/www/backups/vote/20261106T040320Z-shows；发布前主库及配置快照：/var/backups/dankou-vote/20261106T042721-1341040，权限 600/700。
- 部署时变更仅在服务器源码和发布目录，现已纳入下文 GitHub 同步。非视觉 DOM 检查不代表真实手机布局验收。

## 2026-11-07 登录记忆、随机路径与品牌二维码

- 管理员密码按用户指定值更新到服务器私密配置，未写入源码或示例；管理入口文件同步更新。旧密码及旧管理会话失效，观众身份/票/弹幕保留。源码最低密码长度由 16 改为 6，部署脚本校验一致；签名密钥不变。
- 登录页默认勾选“记住我”：成功后用 Secure/HttpOnly/SameSite=Strict Cookie 保持 30 天；取消勾选为 12 小时。退出在服务端撤销；前端不把密码放入 localStorage/sessionStorage。
- 新建场次入口路径选填；服务端生成 show- 加 8 位随机十六进制字符，检查目录与数据库文件避免冲突，同一成功请求重试返回原路径 managedSlug。创建后自动选中对应管理场次。
- 后台展示当前管理场次完整固定网址、复制按钮和 960×1200 PNG 分享卡下载。二维码使用现有旦口 Logo、吉祥物和红黄配色，含真实场次名称/网址，H 级纠错与完整四模块空白边界；品牌物料在码区外。
- 新增管理员 GET /api/admin/shows/{slug}/qr.png；Segno 1.6.6 / Pillow 12.0.0 在本地生成，后台线程渲染，缓存 64 张。字体 Noto Sans SC 与 OFL 授权文件随发布打包，无第三方扫码服务调用。
- Nginx 模板和活动配置将 /api/ 改为 ^~ 前缀，防止 .png 被静态资源正则截获；API 图片响应 no-store，未登录返回 401。verify_vote.sh 增加此项回归验收。
- 44 项后端、17 项前端状态、12 项 DOM 测试通过，共 73 项。覆盖 30 天/12 小时有效期、退出/改密码撤销、随机路径冲突及幂等、复制与换场二维码、实际图像解码；最长路径的分享卡缩至 240 像素宽仍可解码。
- 公网实测指定密码登录、Cookie 30 天有效期、带 Cookie 重新建立客户端进入后台、全部现有场次二维码下载并以原尺寸/360/286 像素解码、完整导出、退出撤销；静态和服务文件匹配运行版本。现有生产仅 default 场，未创建测试场次或观众、演员、票、弹幕。
- 源码备份及验收报告：/var/www/backups/vote/20261107T062857Z-entry-qr。旧私密凭据回退快照：/var/backups/dankou-vote/20261107T065057Z-credential-rotation（root-only）。代码回退至上一版时，上一版要求至少 16 字符，需同时按需恢复旧私密凭据，不能用新短密码启动旧代码；不得恢复旧投票数据库覆盖新数据。
- 主站与童年站服务正常且 HTTPS 200。部署时改动尚未推送 GitHub，现已纳入下文同步；二维码通过实际解码和图像检查，未声称微信手机实机验收。

## 2026-12-10 GitHub 源码同步

- 在独立 Git 工作目录基于远程 main 整理投票站变更；部署的 23 个源文件与当前运行版本逐项校验一致。同步涵盖昵称、场次管理、观测导出、登录记忆、可选随机路径、品牌二维码、部署及验收脚本。
- 补齐字体及授权、完整测试和部署记录，并更新 README 中过期的测试命令与数量。运行时目录、数据库及 WAL、虚拟环境和服务器备份加入忽略规则。
- 上传对象仅为源码、测试、资源及配置模板。实际管理员密码、签名密钥、Cookie、数据库、日志和备份仍保留在服务器。
- 本次上传不重新部署、不重启服务，当前运行版本仍为上文 20261107T065057-1358861。
