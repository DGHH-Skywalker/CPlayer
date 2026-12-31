# Cplayer 修改记录

## 点歌提示和网页播放同步

- 单曲显示歌名，批量显示新增数量，B 站原生按钮回显入队结果。
- 哔哩Song 在相同视频和分 P 下直接显示队列播放器，网页和应用底栏同步暂停、恢复与进度。进入全屏时自动隐藏点歌按钮。
- 普通网页在搜索详情、切页、最小化和隐藏主窗口时保留已有播放。手动暂停、上课截止和队列片尾控制仍生效。

## 2026-11-20 v1.3.2 搜索失焦修复

- Bilibili.vue 将临时弹窗遮挡与页面退出分开，使用 occlude 保持媒体播放，布局 revision 拒绝迟到的显示任务
- bilibiliBrowser.ts 维护临时遮挡状态；仅在可见窗口的弹窗期间保持网页文档可见，恢复画面后启用默认节流；真正隐藏和上课仍暂停
- 新增 5 项页面回归，Electron、真实 B 站和 Windows 实际便携版增加搜索失焦、手动暂停、页面离开及遮挡期间上课检查

## 2026-11-15 v1.3.1 哔哩Song 修复

- `shared/constants/bilibili.ts`：统一搜索首页，浏览器创建与清理后均打开 search.bilibili.com
- `src/pages/Bilibili.vue`：删除返回、点歌、后退、前进、地址栏与标题行，保留刷新、复制、模式与全屏
- `bilibiliSurface.ts`、`MainLayout.vue`：按内容和播放栏实际边界裁剪原生网页，预留底栏动画和浮动布局空间
- `bilibiliSongButton.ts`、浏览器及 preload：本地原生右下角悬浮入队按钮，隔离远程网页，支持缩放和校园闸门
- `bilibiliSongPage.ts`：首脚本前捕获 window 结束、强制关闭循环、识别片尾与中途播放器重建，结束暂停且阻止站点连播
- `src/services/bilibiliSong.ts`：收起音乐全屏，等待网页停止后再返回并切到队列下一项，旧异步回调受代次约束
- 单元、Electron、真实站点及 Windows 便携包检查增加片尾、缩放、底栏和悬浮按钮验收，测试结果见 testing.md

## 2026-11-14 哔哩Song 与继续验收

- 新增 `shared/bilibiliSong.ts`、`bilibiliSongPage.ts`、`bilibiliSongTransport.ts`、`src/services/bilibiliSong.ts` 和测试，实现默认关闭的网页曲目实验功能
- 扩展 Track、浏览器 IPC/preload、播放器、预加载器、外部控制与控制中心；网页结束交接到现有队列，主进程静音及代次检查优先于自动恢复
- Core 在文档根节点出现时提前执行，修复 document-start 访问空 documentElement；受控首个脚本前注入检查通过
- `test-bilibili-live.ts` 提供真实匿名网站验收，已记录 Core + no-login 开启时 1920×1080 解码及进度
- 原生视图边界裁剪到窗口剩余区域，Windows Actions 增加 125% / 150% DPI 和实际便携版音频端点检查，单独保存 acceptance-result.json
- 新增使用与实现说明 `docs/bilibili-song.md`
- `.github/workflows/carbonv-browser-acceptance.yml` 单独执行 Windows 真实匿名视频的增强开启、关闭增强和关闭 Core 三组验收，均成功并保留截图及 JSON

## Phase 0

记录用户 Fork 的实际提交与规范，建立 feat/carbonv-school。独立原始 worktree 验证 53 项 Node / 590 项 Web 测试及类型检查。固定 Core 来源及许可。

## 校园点歌与课间调度

- shared/types/school.ts、shared/school/schedule.ts：跨进程配置、上海日期、每周和特殊日期、跨午夜重叠校验
- electron/main/services/schoolScheduler.ts、school.ts、schoolPlaybackGate.ts：主进程绝对时间状态机、清理确认、持久化代次和原生调用闸门
- ipc/player.ts、services/playerControl.ts、engine.ts：统一完整停止、原生加载和恢复检查
- src/stores/queue.ts：串行快照写入、恢复 revision、可等待且回读验证的清空
- requestPlayback、schoolScheduleBridge、schoolState：统一 FIFO 去重、状态镜像、迟到事件保护
- RequestHome、BreakStatus、BreakScheduleEditor、SchoolControlCenter、SongList、useTrackMenu、useQueuePanel：搜索点歌、明确点歌按钮、独立设置、倒计时、表单校验和可靠空队列停止

## 浏览器、Core、MV

- bilibiliBrowser、bilibiliPolicy、bilikitLoader、trustedSender：独立原生视图、专用 Session、导航白名单、受信 IPC、CDP 主世界提前注入和校验
- mvAudioCoordinator、playbackActivity：三种音频策略及自动恢复所有权
- Bilibili.vue、router、sidebarNav、默认侧栏分组：网页 / 剧场页面和旧侧栏配置补充
- vendor/bilikit：固定脚本、版本清单、MIT 和品牌条款
- scripts/verify-bilikit.mjs、run-electron-smoke.mjs、test-bilibili-electron.ts：资源校验和真实 Electron fixture

## 独立发布

Cplayer 显示名、CarbonVPlayer 全称、carbonv_player 包名、app.carbonv.player 应用标识；保留原作者版权。禁用官方 updater 初始化、弹窗、检查按钮、版本通道、启动插件更新和 Fork 上游发布。独立 Windows Actions 检查并构建 NSIS / portable 产物。

详细修改文件以 git diff 6b26b685..HEAD --stat 为准。验证与未验收项见 testing.md。

## 最终补充

- Home / MusicHome 分离，挂载前同步校园模式，避免校园首页初始化普通推荐请求
- 队列快照逐项解除 Vue 代理，清空落盘后回读；历史恢复和标签恢复校验代次
- 前端拒绝上课后的迟到状态，调度补偿重投未确认事件，已确认事件不误清下一课间
- 标签编辑在开始前固定校园代次和恢复意图，停止等待跨上课边界不恢复旧歌曲
- B 站视图保留 Chromium 版本，使用标准桌面浏览器标识
- 特殊日期的首首自动播放覆盖每周设置；每周冲突验证不受临时停用日期掩盖
- 原生视图监听窗口隐藏、最小化和关闭，滚动时同步边界，视频全屏期间保留正确尺寸
- Windows Actions 保留失败缓存和便携版启动日志；严格 NSIS 默认头图兼容修复

## 实际修改文件

```text
.github/workflows/beta.yml
.github/workflows/carbonv-windows.yml
.github/workflows/dev.yml
.github/workflows/docs.yml
.github/workflows/nightly.yml
.github/workflows/release.yml
.gitignore
.prettierignore
README.md
README.zh-CN.md
build/installer/installer.nsh
build/installer/ui.nsh
build/installer/uninstaller.nsh
docs/architecture.md
docs/bilibili-integration.md
docs/changes.md
docs/school-scheduler.md
docs/technical-baseline.md
docs/testing.md
electron-builder.config.ts
electron/main/apis/common/lyric/ttml.ts
electron/main/apis/musicbrainz.ts
electron/main/core/index.ts
electron/main/ipc/bilibili.ts
electron/main/ipc/config.spec.ts
electron/main/ipc/config.ts
electron/main/ipc/index.ts
electron/main/ipc/player.ts
electron/main/ipc/playerTransition.spec.ts
electron/main/ipc/school.ts
electron/main/ipc/trustedSender.ts
electron/main/plugins/registry.ts
electron/main/server/index.ts
electron/main/services/bilibiliBrowser.ts
electron/main/services/bilibiliPolicy.spec.ts
electron/main/services/bilibiliPolicy.ts
electron/main/services/bilikitLoader.ts
electron/main/services/engine.ts
electron/main/services/mcp/http.ts
electron/main/services/mcp/injector.ts
electron/main/services/mcp/server.ts
electron/main/services/mvAudioCoordinator.spec.ts
electron/main/services/mvAudioCoordinator.ts
electron/main/services/nowPlaying.ts
electron/main/services/playbackActivity.ts
electron/main/services/playerControl.ts
electron/main/services/playerPreloadReset.spec.ts
electron/main/services/school.ts
electron/main/services/schoolPlaybackGate.spec.ts
electron/main/services/schoolPlaybackGate.ts
electron/main/services/schoolScheduler.spec.ts
electron/main/services/schoolScheduler.ts
electron/main/services/streaming/adapters/jellyfin.ts
electron/main/services/streaming/adapters/subsonic.ts
electron/main/services/updater.spec.ts
electron/main/services/updater.ts
electron/main/window/desktopLyric.ts
electron/preload/index.d.ts
electron/preload/index.ts
eslint.config.mjs
index.html
package.json
scripts/run-electron-smoke.mjs
scripts/test-bilibili-electron.ts
scripts/test-packaged-windows.ts
scripts/verify-bilikit.mjs
shared/constants/customBuild.ts
shared/defaults/settings.ts
shared/school/schedule.ts
shared/types/bilibili.ts
shared/types/school.ts
shared/types/settings.ts
src/apis/github.ts
src/components/layout/SideBarLogo.vue
src/components/list/SongList.vue
src/components/school/BreakScheduleEditor.vue
src/components/school/BreakStatus.vue
src/components/settings/custom/AboutSettings.vue
src/components/settings/custom/McpConfigDialog.vue
src/components/settings/custom/SchoolControlCenter.vue
src/composables/useQueuePanel.ts
src/composables/useTrackMenu.ts
src/core/player/events.ts
src/core/player/index.ts
src/core/player/sourceRecovery.spec.ts
src/i18n/locales/en-US.json
src/i18n/locales/zh-CN.json
src/layouts/MainLayout.vue
src/main.ts
src/pages/Bilibili.vue
src/pages/Home.vue
src/pages/MusicHome.vue
src/pages/RequestHome.vue
src/router/index.ts
src/services/requestPlayback.spec.ts
src/services/requestPlayback.ts
src/services/schoolScheduleBridge.spec.ts
src/services/schoolScheduleBridge.ts
src/settings/schema.ts
src/stores/queue.spec.ts
src/stores/queue.ts
src/stores/queuePersistence.spec.ts
src/stores/school.ts
src/types/settings.ts
src/utils/lyric/poster.ts
src/utils/sidebarNav.ts
vendor/bilikit/BRAND-ASSETS.md
vendor/bilikit/LICENSE
vendor/bilikit/bilikit-core.user.js
vendor/bilikit/manifest.json
```

## v1.4.0

新增 API 6 插件中心、五次 Enter 会话入口、JS/ZIP 包、受控文件/设置/浏览器/UI/DSP 接口与 NoiseLimiter；新增共享 Rust/WASM 动态处理和原生双输出集成；重构哔哩Song 定位握手与底栏；补充故障、时序、真实媒体和 Windows 包验收。主要目录为 electron/main/plugins、electron/main/services/audioEffects*、native/noise-dsp、vendor/noiselimiter、src/settings/pluginCenter*、src/services/bilibiliSeek*、src/components/player/BilibiliProgress* 及构建发布脚本。

启动优化进一步将播放准备与路由并行、历史恢复派发先于首页挂载、独立音频配置并行；设置custom和全局工具弹窗真正按需加载；缓存/下载维护与Last.fm/HTTP/MCP分阶段运行，并修复主进程分块后的应用资源路径。详见 [启动与按需加载](startup-loading.md)。

正式 v1.4.0 由 GitHub Actions [45209660238](https://github.com/DGHH-Skywalker/CPlayer/actions/runs/45209660238) 发布，产品提交 `9de6ffd201550ce98fac7c2d7cdb5edef3ccb8e6`。完整检查、8 个发行附件及两个大陆代理 EXE 的摘要核验已完成；实际结果与现场未验证项见 [发布说明](releases/v1.4.0.md) 和 [测试记录](testing.md)。

## v1.4.1

NoiseLimiter 1.1.0 移除模式和基础强度控件，只保留动态压制；Rust/WASM 同步改为四阶相位匹配分频、真正的频段预读、快速峰值检测、较长释放和非线性高强度曲线。100 强度增加 −36 dBFS 全局安全上限，浏览器初始化/故障链也遵守该上限。修复最终限制器释放越过当前所需增益造成声像偏移的问题。

原版 1.0.0 插件按源码摘要本地升级，保留参数、禁用与卸载记录；基础模式旧参数迁移，旧 API 声明统一转换为动态路径。新增可量化鼓点起音/能量、强度递增、立体声、旧模式、实时调强、脚本升级与设置迁移回归，Windows 便携版改验唯一动态曲线和 1.1.0 ZIP。

## v1.4.2

修复自动调度与校园首页开关耦合、截止被保存或展示异常阻断、确认清理失败错误解锁；新增旧品牌作息恢复、版本3备份与损坏文件保护。拆分后台歌曲与普通浏览视图，新增公开元数据/封面与代次受控回写、完整底栏控制和真实后台测试。校园/插件设置统一S组件，新增时间/日期选择器、按日编辑隔离与恢复确认。Windows正式包增加真实分钟边界及迁移/重启验收，真实网页增加封面字节解码与最高强度模式。

正式发布提交 `9418ba597d17037254585c32b1c9716f3ddab763`，[完整文件差异](https://github.com/DGHH-Skywalker/CPlayer/compare/v1.4.1...v1.4.2)。主要改动位于 `electron/main/services/school*.ts`、`electron/main/store/legacySchool.ts` 与 `upgrade.spec.ts`、`src/services/schoolScheduleBridge.ts`、`src/stores/queue.ts`、`bilibiliSongPlayback.ts` / `bilibiliSongMetadata.ts` / `bilibiliSession.ts`、前端 `bilibiliSongMetadata.ts`、`STimePicker.vue` / `SDatePicker.vue`、校园和插件设置组件，以及 Electron、Windows 便携版与发布校验脚本。公开接口受限时从独立后台文档补齐封面，并作废旧任务回写。最终构建、现场限制和附件摘要见 [测试记录](testing.md) 与 [发布说明](releases/v1.4.2.md)。

## v1.5.0

同步上游截至 `4f6dab8e760eed52d4f449e492d5aea8b85c2995` 的 56 个提交，整合过期音源恢复、歌词库多目录、多格式和竖排桌面歌词、AMLL 0.7.2 背景、显式内容标记、WASAPI 有效位宽及云盘元数据匹配。保留校园硬截止、FIFO、后台哔哩Song、NoiseLimiter 与按需加载；歌词迁移使用配置版本 4，兼容校园版本 3 和旧备份导入。

新增免安装 ZIP、独立无损压缩步骤、ZIP 内容与便携标记回归及 Windows 正式包启动后 60 秒内存对比。正式发布附件强制包含 ZIP，并核对来源、校验值及便携程序验收。详见 [集成审查](upstream-sync-2026-12-02.md) 和 [发布说明](releases/v1.5.0.md)。
