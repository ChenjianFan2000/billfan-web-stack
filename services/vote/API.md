# 投票接口与同步契约

独立进程：`uvicorn services.vote.app:app --host 127.0.0.1 --port 8020 --workers 1`。
时间戳为 Unix 毫秒，片尾 position 与奖种 duration 为秒，字段采用 camelCase。除 raw 图片海报上传外，写入请求使用 JSON。同源 Cookie 与
`Authorization: Bearer <token>` 均可鉴别观众；管理员使用独立 HttpOnly Cookie。

## 观众

- `POST /api/session`：`{tokens?: string[], fingerprint?: "64位小写hex", fingerprintVersion?: "v1", fingerprintQualified?: boolean, identityHint?: string, recoveryCode?: string}`。优先使用显式恢复码，再检查冗余 tokens 与 Cookie；全部失效时，只有独立冗余保存的 `identityHint`（此前返回的 userId）与合格指纹同时匹配，才恢复原身份；否则建立新观众。绝不凭裸指纹自动合并两位新观众。
  返回 `{token,userId,recoveryCode,restored,snapshot}`。`recoveryCode` 是高熵恢复凭证，应只保存在本机或用户自行保存的恢复链接，不发送给其他人。
- `GET /api/snapshot`：返回下述快照。
- `PUT /api/profile`：`{username:string}`，需观众凭证，返回 `{me}`。昵称清理空白后最多20个Unicode字符，必须符合“xxx的xxx”，不得留空。昵称跨场共享；公开弹幕、赛道与获奖展示跟随更新，原始操作保留审计。私有 `me` 含 `nicknameStatus: unset|legacy|active|rejected`、`nicknameReason`、`needsNickname`。发送弹幕和加入抽奖需 active 状态。
- `PUT /api/votes/{contestantId}`：`{voted:boolean,epoch:number,requestId:string}`；每次操作生成新的 requestId，网络重试沿用同一个。返回 `{voted,contestantId,me,revision,replayed?}`。
- `POST /api/messages`：`{text:string,requestId:string}`；返回 `{message,replayed?}`。
- `GET /api/events`：SSE，可使用带 Bearer 的 fetch 流式读取。每次连接先发送 `snapshot`，随后按需发送 `state`、`counts`、`messages` (`{messages:[...]}`)、`message_deleted` (`{id}`)、`me`、`heartbeat` (`{serverTime}`)。`resync` 表示慢客户端或凭证过期，重新建立会话/快照和连接。断线期间以重新取得的快照为准，不重放所有历史弹幕。

```json
{
  "revision": 3,
  "streamId": "每次启动改变的随机标识",
  "serverTime": 1793952000000,
  "title": "旦口喜剧大赛",
  "currentId": "选手ID或null",
  "contestants": [{
    "id": "...", "name": "...", "group": "...", "order": 0,
    "status": "upcoming|performing|performed",
    "voting": "pending|open|locked", "epoch": 1,
    "published": false, "votes": null,
    "adjustments": [{"id":"...","delta":1,"reason":"...","createdAt":0}]
  }],
  "messages": [{"id":"...","text":"...","username":"现场观众","highlight":false,"createdAt":0}],
  "limits": {"voteMs":800,"messageMs":5000,"maxMessageLength":80},
  "me": {"id":"...","username":"","votes":["选手ID"],"bannedUntil":0,"version":1}
}
```

`state` 与快照结构相同但不含 `me`，绝不把一位观众的投票状态广播给其他人。
票数隐藏时 `votes=null`、`adjustments=[]`；公布后只暴露公开调整理由，隐藏调整和原始票数仅管理员可见。
已公布计数最多每 3 秒以紧凑 `counts` 增量推送：
`{revision,streamId,serverTime,counts:[{id,votes}]}`，仅包含已公布选手。
客户端仅对同 streamId、同 revision、更新 serverTime 的计数增量生效；否则等待完整状态或重连。
开票、锁票、切换和公布等所有管理操作立即推送完整状态，不能被旧快照覆盖。
锁票最终由事务内的状态与 epoch 裁决，网页的显示时间不能作为成功依据。
切换选手默认不锁上一位，投票模式下所有 `voting=open` 的普通选手均可继续修改。导师仅在当前上台时可以送出鸡蛋，送达后不可撤回。待机、抽奖、颁奖、片尾曲和结果模式均拒绝新投票。

## 管理员

- `POST /api/admin/session`：`{password:string,remember?:boolean}`，remember=true 设置 30 天 Secure/HttpOnly/SameSite=Strict Cookie，否则 12 小时；返回 `{ok:true,state}`。网页默认勾选“记住我”，重新打开管理页用现有 Cookie 恢复，不保存密码。退出或改密码并重启使相应会话失效。
- `POST /api/admin/logout`：`{}`，清除管理员 Cookie。
- `GET /api/admin/state`：管理员快照。
- `GET /api/admin/events`：初始及更新为 `admin_state`，还有 `heartbeat` / `resync`。完整状态里每位选手附 `rawVotes`、`adjustmentTotal`，所有调整附 `public`，消息附 `userId`、`deleted`；`audit` 为最近 100 条操作记录。
- `GET /api/admin/export`：CSV 结果导出。
- `POST /api/admin/action`：所有操作携带 `{action,expectedRevision,requestId,...}`。成功返回 `{ok:true,state,replayed?}`。普通投票不递增 revision，因此同一 revision 的计数更新也应接收。

| action | 参数 |
| --- | --- |
| `upsert_contestant` | `contestant:{id?:string,name,group,order?:number,role?:"contestant"|"mentor",posterUrl?:string,posterFace?:{x,y,scale},portraitUrl?:string,eggVariants?:string[]}` |
| `import_contestants` | `contestants:[{name,group,order?:number}]`，只追加 |
| `apply_actor_pack` | `packId:"finals-2026",migrateRoles?:boolean`；仅绑定决赛场次，按姓名/显式别名原地匹配；身份转换须明确传 `true` |
| `remove_contestant` | `contestantId`，只允许无投票/调整记录、非当前的选手 |
| `select` | `contestantId`，可加 `lockPrevious:true`；上一位标记已演出 |
| `open` / `lock` | `contestantId` |
| `lock_all` | 无 |
| `set_status` | `contestantId,status` (`upcoming/performing/performed`) |
| `publish` | `contestantIds:string[],visible:boolean` |
| `adjust` | `contestantId,delta:integer,reason:string,public:boolean`；公开必须提供理由 |
| `message` | `text,highlight?:boolean`，默认醒目 |
| `delete_message` | `messageId` |
| `ban` | `userId,seconds`，0 为解禁，最多 7 天 |
| `settings` | `title` |

修改票数不会更改任何观众的原始投票。显示总数为 `max(0, 原始票数 + 调整总数)`，
因此观众后续取消投票仍然允许，总数不会成为负数；新增负调整不能直接造成负数。
所有调整，包括隐藏调整，都保留管理员审计记录。

## 错误

统一返回 `{error:{code,message,retryAfterMs?}}`。
`409 revision_conflict` 另带当前管理员 `state`，请刷新并由管理员重新确认操作。
`409 vote_locked`、`409 stale_epoch` 返回当前公共 `state`；禁止客户端把该请求当作投票成功。
`429 rate_limited` 带 `Retry-After` 及 `retryAfterMs`。同一 requestId 的成功重试不再次写票或改票；
同一 requestId 换用其他内容返回 `409 request_id_conflict`。

## 运行配置

`VOTE_DB_PATH`（默认 `data/vote.sqlite3`）、`VOTE_ADMIN_PASSWORD`（至少 6 字符）、
`VOTE_SECRET_KEY`（至少 32 字符）、`VOTE_COOKIE_SECURE`（默认 true）、
`VOTE_ALLOWED_ORIGINS`（默认 `https://vote.billfan.cn`，逗号分隔）、
`VOTE_FINGERPRINT_RECOVERY`（默认 true）、`VOTE_VOTE_INTERVAL_MS`（默认 800）、
`VOTE_MESSAGE_INTERVAL_MS`（默认 5000）、`VOTE_EVENT_TITLE`。

数据库使用 WAL；单进程锁可阻止误开多个 worker。数据和密钥必须持久保存。
指纹只能辅助恢复：同型号设备可能碰撞，因此没有 identityHint 时不会按指纹合并身份。
跨浏览器、无痕模式和清空全部存储无法保证自动恢复，需要使用用户已保存的恢复链接。
可关闭指纹兜底；正常 token 和恢复码仍可使用。

## 场次与完整导出

现有 /api/session、/api/snapshot、投票、弹幕、昵称、管理状态/操作、SSE 和 CSV 端点均可附加 ?show=<slug>，省略时使用首页当前场次。身份由主库认证，在所选场次自动建立观众成员；身份和昵称共享，票、弹幕、禁言独立。路径 /s/<slug> 和 /s/<slug>/players 提供固定入口。

- GET /api/entry[?show=<slug>]：公开返回 {slug,title,url,activeSlug}，不创建观众。
- GET /api/admin/shows：管理员返回 {shows:[{slug,title,url,createdAt}],activeSlug,revision}。
- POST /api/admin/shows：管理员提交 {action: create|activate,slug?,title?,expectedRevision,requestId}，返回完整目录并附 managedSlug（本次操作场次路径）。create 必填 title，slug 缺省或空白时自动生成 show- 加 8 位随机十六进制字符，成功重试仍返回同一 managedSlug；不自动切首页。activate 必须指定 slug。自填 slug 为 1–48 位小写英文字母、数字、短横线，首位只能字母或数字，保留路径不可用。目录 revision 独立于场内控制 revision。冲突返回 409 show_revision_conflict。
- GET /api/admin/shows/{slug}/qr.png：管理员获取本场 960×1200 PNG 分享卡，含现有 Logo/吉祥物、真实场次名称和固定 HTTPS 地址。H 级纠错和四模块白边，物料位于码区外；返回私密 no-store，未知场次 404，未登录 401。渲染在后台线程执行，最多缓存 64 张，下载时使用前端 download 属性。
- GET /api/admin/export-all?show=<slug>：管理员下载 application/zip，包含 manifest.json、all-data.json 及逐数据集 CSV，全部记录不截断。仅导出业务与观测字段，排除认证凭据。

主页客户端请求附加 entry=root&show=<已解析场次>。首页已切换时，过期场次的观众请求返回 409 show_changed，error.activeSlug 为新场次；SSE 推送 show_changed 并结束旧主页流。固定入口附 entry=direct，保持原场次。管理端流推送 catalog 事件同步目录，各场内 state 和 admin_state 附 show:{slug,title,url}。管理员快照另含 analytics:{audienceCount,currentStageNewAudience,currentStageId}，前台只公开所选场次的公开内容。

导出原始字段采用 SQLite 的 snake_case；时间为 UTC Unix 毫秒。stage_windows/stage_summary 记录每个前台停留区间，actor_summary 汇总重复上台；新入场仅计首次本场持久身份且 source=observed。legacy_unknown 的旧身份不计入新增；升级前历史不可回溯。vote_timing 区分实际投票目标与当时的前台 stage_id，网络和指纹只有 HMAC 聚合。详见 README 的口径说明和每份 manifest 的起始时间及注意事项。

## 现场互动扩展

以下端点同样接受 `?show=<slug>&entry=root|direct`。默认沿用观众或管理员的既有身份。除标注公开的接口外，不能匿名调用。

| 方法及路径 | 请求 / 响应 |
| --- | --- |
| `GET /api/clock`（公开） | 仅 `{serverTime,revision,streamId,mode,activeSlug}`；供时间估计和轻量轮询，不创建观众、不返回名单 |
| `GET /api/screen/assets`（公开） | 本场大屏完整预缓存清单，含文件版本、大小、可用状态及实际播放路径；不创建观众，`no-store` |
| `POST /api/live/raffle/join` | `{roundId}` → `{raffle,me:{roundId,joined,progress,sequence},revision,streamId,serverTime}`；重复加入不会重置进度 |
| `PUT /api/live/raffle/progress` | `{roundId,sequence:int>=1,progress:int>=0}` → `{me:{roundId,joined,progress,sequence},endsAt,revision,streamId,serverTime}` |
| `GET /api/live/raffle/state` | 读取当前公共抽奖状态和个人进度，不自动加入 |
| `GET /api/admin/audience` | `offset`、`limit`（1–200）、`q`、`active`；后台分页昵称与在线名单 |
| `GET /api/admin/raffle/players` | `{roundId,activePlayers:[{id,username,progress,active,lastSeenAt}],selectedUserIds,serverTime,revision,streamId}` |
| `POST /api/admin/posters` | 原始 JPEG/PNG/WebP 字节及对应 Content-Type，最大 3 MiB；返回服务器生成的 `url`、宽高及字节数 |
| `GET /api/admin/actor-packs/finals-2026?show=show-e13d592d` | 只读预检，返回素材摘要、`revision`、逐人匹配、`ready`、`needsRoleMigration` 和 `issues`；不写入图片或场次 |
| `GET /media/posters/<hash>.webp`（公开） | 已重编码的不可变海报，散列文件名，长期缓存 |
| `GET/HEAD /media/<固定文件名>`（公开） | 只允许固定片头、片尾、MP3 及其浏览器兼容副本；正确 MIME、`Content-Length`、`Accept-Ranges: bytes`，Range 返回 206；缺失返回 404 |
| `POST /api/admin/finale/clock-claim` | `{sourceId,takeover?:false,release?:false}`；10秒时钟占用，接管/释放均记录审计 |
| `POST /api/admin/finale/clock` | `{sourceId,revision:finale.revision,position:秒,sampledAt?:Unix毫秒\|null,playing:boolean,ended?:boolean}`；旧控制版本返回409，不递增控制版本 |

`progress` 是累计有效前进次数，不是百分比。只有同一轮次且递增序列可更新；相同序列/相同内容重试返回已确认状态，相同序列不同内容返回409。客户端用 `me.raffle.sequence` 合并，不能只比较 `me.version`，因为进度不逐次写入用户版本。

### 大屏素材预缓存

`GET /api/screen/assets?show=<slug>` 返回 `{version,show:{slug,title},stage:{opening,finale,audio},assets,totalBytes,missing}`。`assets` 各项为 `{url,label,kind,contentType,bytes,version,available,role?,reason?}`，`kind` 为 `video|audio|image|data`；三个固定媒体另有 `role:opening|finale|audio`。清单包含全部打包图片、歌曲节奏 JSON、本场演员海报、独立头像与全部鸡蛋状态图。相同 URL 去重；不会枚举其他场次上传图、未引用文件或私密数据。未知场次返回 404。

`stage`、`live.opening.asset`、`live.finale.asset` 与 `live.audio.asset` 一致：优先使用部署时准备的 `/media/opening.web.mp4`、`/media/ending.mp4` 和原 MP3；尚未准备兼容副本时返回已存在的旧文件路径。旧 MOV 仍可能包含浏览器不支持的 HEVC；下载成功不代表能够解码。部署脚本应先生成 H.264 / AAC MP4，不能只改扩展名。

`version` 是稳定的清单指纹，每项文件版本包含大小、纳秒修改/变更时间，因此同大小替换也使缓存失效；投票、时钟报告和重连不改变文件版本。`available:false` 和 `missing` 明确列出缺失、空文件或不可读取的素材，不能将这类资源计为缓存完成。`totalBytes` 是当前可用文件的总大小。客户端应完整下载并持久保存后才宣布准备完成，播放不依赖 HTTP 的部分缓冲；新版本、换场或追加素材需重新检查清单。

每次进度提交至少间隔700ms，服务器累计上限为自加入以来每秒6步加初始6步余量。服务器按自身结束时间关闭入口；不得把本地预测进度当作最终结果。抽奖进行中在内存接收进度，约3秒批量checkpoint，最终开奖事务落盘。

### 新管理 action

仍调用 `POST /api/admin/action`，都携带 `expectedRevision` 和 `requestId`：

| action | 参数 |
| --- | --- |
| `nickname_review` | `userId,decision:"approve"|"reject",reason?:string`；退回需理由 |
| `live_mode` | `mode:"vote"|"standby"|"opening"|"mentor_result"|"raffle"|"awards"|"finale"`；导师结果额外 `contestantId`，要求导师已锁票且已公布；`awards` 进入颁奖待机 |
| `live_settings` | `eggThresholds:int[]`，1–8个正整数，严格递增 |
| `raffle_prize` | `prize:{id?,name,description,duration:10..600,winnerCount:1..50,rankingBias:0..100}` |
| `raffle_delete_prize` | `prizeId`；不能删除进行中的奖种 |
| `raffle_start` | `prizeId`；创建新轮并切入抽奖，不能重开尚未结束的轮次 |
| `raffle_select` | `userIds:string[]`；完整替换指定名单；新增者需活跃，已指定者可保留；人数不超过奖项名额 |
| `raffle_finish` | `userIds?:string[]`；省略时使用已保存指定名单，传数组时同事务替换指定名单并开奖，空数组清空指定。自然到时由服务器结算 |
| `award_save` | `award:{id?,name,contestantIds:string[],showVotes:boolean}`；创建或完整更新奖种，获奖者从本场演员选择 |
| `award_delete` | `awardId`；删除当前展示的奖种后回到颁奖待机 |
| `award_reorder` | `awardIds:string[]`；提交全部奖种 ID 的排列，不能重复、遗漏或包含未知 ID |
| `award_select` | `awardId`；进入颁奖模式并直接展示指定奖种 |
| `award_next` | 无额外参数；按已保存顺序展示下一奖种，待机时从第一项开始 |
| `award_standby` | 无额外参数；进入颁奖待机并清除当前奖种 |
| `finale_settings` | `settings:{bpm?,rhythm?,hue?,saturation?,density?,speed?,auto?,offsetMs?}` |
| `finale_transport` | `command:"play"|"pause"|"seek"|"reset",position?:秒`；seek必填position |

颁奖奖种与游泳抽奖奖种独立，每场最多 100 个颁奖奖种、每奖最多 50 位获奖演员，演员可为选手或导师。允许暂存没有获奖者的草稿，但展示或切到该奖种返回 `409 award_incomplete`；最后一项之后返回 `409 award_end`，不会循环或自动播放片尾。正在进行的游泳抽奖仍须先结束，才能进入颁奖模式。

颁奖的 `showVotes` 独立于演员 `published`，开启时仅公开该奖种获奖者的当前显示总票数 `max(0, raw_votes + adjustment_total)`；关闭时奖种视图中的 `votes=null`，即使演员已在投票页公布票数也不在颁奖卡片显示。切换颁奖不会修改演员开锁票、公布状态或原始投票。未展示奖种的获奖配置只在管理员状态中出现。删除被颁奖奖种引用的演员会返回 `409 contestant_in_awards`，须先移除奖种中的引用。

`rankingBias` 是有限数字，允许小数，默认 50。0 为完全等概率；0–100 之间按已确认进度的排名连续偏向领先者，同进度者权重相同；100 为严格按进度降序、加入时间升序、身份 ID 升序取前 N 位。开奖先保留已指定者，再按此规则抽取剩余名额且不重复。

兼容旧 `weights:[{minProgress,weight}]` 请求与已存奖种；只提交旧 weights 时沿用原算法，不自动换算为滑条值。旧权重仍需为正且不随进度下降，第一档 `minProgress=0`，最多 12 档。新 UI 保存时显式传 `rankingBias`，进行中轮次使用启动时快照。普通接口不返回指定名单。历史轮次/奖种快照/最终名单可从完整导出取得。

`posterFace` 的 x/y 为海报中裁切中心的百分比（0–100），scale 为 1–8 倍缩放。完整海报与头像裁切独立显示；头像按原图宽高计算，边缘自动限位以避免空白。

`portraitUrl` 是可选的独立头像，留空继续使用海报裁切。`eggVariants` 为空数组、四个旧版 URL 或六个完整 URL，按原貌至最高档依次排列；六图版保留前四张并追加 80、100 票的高档图。所有图片 URL 都必须是本站已存在的 `/media/posters/<sha256>.webp`。省略字段保留原配置，显式 `[]` / `""` 清除。完整海报、头像和鸡蛋状态图随演员公开，但未公布的 `votes` 仍为 `null`，客户端不得据图片推算票数。

素材包预检响应的 `actors` 包含 `id/name/posterName/currentRole/targetRole/roleChanges/rawVotes/adjustmentTotal/variantCount`，`variantCount` 为每人的实际图数（4 或 6）；响应另含 `packId/title/showSlug/digest/actorCount/matchedCount/revision/ready/needsRoleMigration/issues` 和 `eggThresholds:{before:int[],after:int[],changed:boolean}`。预检及应用都要求管理员会话。包内所有姓名及别名须唯一；每人必须恰好匹配一位既有演员，任一缺失或歧义会整体返回 `409 actor_pack_match_failed`，不会新增演员。目标不符返回 `409 actor_pack_show_mismatch`。只有 `migrateRoles:true` 才允许将匹配演员改为导师；普通编辑保留“有投票记录不能改身份”的限制。

`apply_actor_pack` 不修改演员 ID、姓名、组别、顺序、演出状态、开锁票、公布状态、当前演员、投票、票数调整、观众或其他场次。转换角色的演员 `epoch` 加一，使旧规则下已发出的投票请求失效。所有图像先重编码到持久媒体目录，再在一个 revision 检查事务中逐人设置海报、头像、完整状态图及导师身份。当且仅当每人都有六图、清单 `defaultEggThresholds` 为 `[10,30,60,80,100]` 且本场仍为精确旧默认 `[10,30,60]` 时，同一事务把梯度升级到新默认；所有自定义的 1–8 个递增阈值及四图包导入均保持现值。审计记录包含包摘要、旧/新配置、保留的票数和预检相同格式的 `eggThresholds`。相同请求重试不重复应用；不同请求重复导入也不叠加票数、演员或 epoch。新建场次采用新默认，服务启动和部署不会自动执行导入或改写已有梯度。操作与备份命令见 [决赛海报包说明](docs/ACTOR_PACKS.md)。

片尾参数范围：BPM 40–240，rhythm 为 `straight|half|double|swing`，hue 0–360，saturation 0–100，density 10–180，speed 0.1–4，offsetMs −60000–60000。

`auto=true` 时，前端使用本曲 v2 数据里的实际瞬态与四拍色彩编排，`bpm/rhythm/hue` 仅保留为切回手动模式后的设置；`saturation/density/speed/offsetMs` 仍生效。歌曲采样时间为共享媒体位置减去 `offsetMs/1000`，正偏移让星海延后。这些视觉参数不会更改 MV 自身的播放速度或音频。

### live 状态与增量事件

普通与管理员状态均包含：

```json
{
  "live": {
    "mode": "vote",
    "resultContestantId": null,
    "eggThresholds": [10,30,60,80,100],
    "prizes": [],
    "raffle": null,
    "awards": {"currentId": null, "currentAward": null},
    "finale": {
      "bpm": 140.95, "rhythm": "straight", "hue": 225,
      "saturation": 78, "density": 70, "speed": 1,
      "auto": true, "offsetMs": 0,
      "playing": false, "requestedPlaying": false,
      "position": 0, "startedAt": 0, "revision": 0,
      "clockSource": "server", "screenSeenAt": 0, "clockStale": false
    }
  }
}
```

`raffle` 非空时包含 `id/roundId,prizeId,prize,status,startedAt,endsAt,participants,peers,winners,finishedAt`。`peers` 最多12人；`winners` 仅结束后出现。管理员版本额外 `selectedUserIds`，完整参赛名单独立获取，不放入公共状态。

`awards` 始终包含 `currentId/currentAward`；颁奖待机时两者为 `null`。正在颁奖时，`currentAward` 为 `{id,name,showVotes,winners:[{id,name,group,role,posterUrl,portraitUrl,posterFace,votes}]}`，只包含当前奖种，不包含原始票、调整明细或其他奖种。离开颁奖模式后公共状态的 `currentId/currentAward` 均为 `null`。管理员版本额外包含按颁奖顺序排列的 `items:[{id,name,contestantIds,showVotes}]`，并保留离开颁奖模式前的 `currentId`。奖种配置和当前选择持久化到本场 `live` 设置，完整 ZIP 导出包含这些设置与操作审计。

新增SSE：

- `raffle`：约1秒一次，`{roundId,participants,peers,status,endsAt,serverTime,revision,streamId}`。
- `raffle_admin`：仅后台，约3秒一次，与后台完整参赛名单接口相同。
- `finale_clock`：播放、缓冲、暂停、结束等关键状态变化立即推送；同状态位置修正仍约 2 秒一次。结构为 `{finale,serverTime,revision,streamId}`。

客户端先验证 `streamId` 和场次控制 `revision`，再验证轮次或 `finale.revision`，最后检查采样时间。旧快照不能覆盖更晚的进度或媒体时间。模式变化继续通过立即发送的 `state/admin_state` 通知。

`finale.position` 是 `startedAt` 时刻的位置；播放时加 `(服务器当前时间-startedAt)/1000`。大屏已准备且未明确 release 时，后台 play/seek 先保留位置，等大屏实际媒体事件再推进手机时钟。10 秒租约过期只允许其他大屏认领，不会因标签页节流自动切回服务器时钟。尚未准备大屏或已经 release 时使用服务器时钟。默认 `offsetMs=0`，无预滚提前量。`requestedPlaying` 是后台的播放意图，`playing` 是视频实际可用状态：视频缓冲会令 playing=false，但不撤销后台播放意图。大屏恢复后可继续播放并报告新的有效时钟，避免缓冲导致循环暂停。大屏失联8秒后冻结，明确释放时恢复服务器时钟。移动端不下载视频或原始音频。

### 大屏播放采样时间

大屏应在读取 `video.currentTime` 时用已校准的服务器时间填写 `sampledAt`，随后发送报告。该可选字段接受非负、有限的 JSON 数值或 `null`，不接受字符串、布尔值或无限值；旧大屏不传此字段时继续沿用原有行为。

服务器在收到报告时计算 `age = 当前服务器时间 - sampledAt`。只有报告实际生效为播放中（后台仍要求播放、报告 `playing=true`、且没有 `ended=true`）并且 `age` 在 **−250 至 2000 毫秒，含边界** 时，才把 `max(age,0)/1000` 加到上报位置，校正为接收时的位置；最终位置仍不超过 14400 秒。负的微小时间差只作时钟估计容差，不把播放位置往回减。过旧或明显超前的时间戳不参与补偿，但合法报告的位置本身仍接收。暂停、缓冲、结束或后台已暂停时不作外推。

`sampledAt` 不改变时钟占用、鉴权、控制版本和频率限制。它补偿的是本次上行报告的传输时间，不是完整网络往返时间，也不能估计现场扬声器的播放延迟；后者通过统一的 `offsetMs` 彩排校准。新大屏会发送此字段，而旧后端禁止未知字段，因此应将后端与静态资源部署为同一 release。

操作说明、部署要求及本机测试范围见 [LIVE_SHOW.md](LIVE_SHOW.md)。
