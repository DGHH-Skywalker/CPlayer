# 2026-12-02 上游集成

- Cplayer 基线：`4be8ff9ccbdd599ea709fde69c4fa6b298c75b35`
- 上游：`SPlayer-Dev/SPlayer-Next@4f6dab8e760eed52d4f449e492d5aea8b85c2995`
- 共同基线：`6b26b685f67cfac9d3233747b399255620f45b87`
- 集成分支：`sync/upstream-20261202`，开发包版本 `1.4.3-dev.0`

集成上游 56 个提交，包括失效音源续播/单曲循环、歌词库多目录与格式、桌面歌词竖排、AMLL 新背景、显式内容标识、WASAPI 位深修复、云盘纠错、识曲和下载元信息等改动。

## 冲突处理

| 模块        | 集成结果                                                     |
| ----------- | ------------------------------------------------------------ |
| 原生事件    | 同时验证原生播放代次并隔离后台哔哩Song事件                   |
| 主进程停止  | 共用完整硬停止服务，额外清理过期地址状态                     |
| 外部控制    | 采用上游恢复流程，保留后台歌曲定位和即时停止                 |
| 前端恢复    | 保留上游意图/换源代次，所有迟到回调继续受课间闸门约束        |
| 配置迁移    | 校园版本3保持原含义，歌词库变更使用版本4，避免老用户跳过迁移 |
| Windows输出 | 在现有动态压制之后应用上游有效位深左移补齐                   |
| 桌面歌词    | 合入竖排尺寸并保留Cplayer品牌                                |
| 普通设置    | 重置/恢复同时通知调度器与歌词库                              |

校园作息、特殊日期、停用日期、备份保护、独立 B 站 Session、后台歌曲、封面、插件和 NoiseLimiter 均保留。云盘纠错弹窗按需加载。旧单文件 EXE 继续使用启动器旁的 UserData；ZIP 支持 .portable 标记和同目录数据，不改变安装版默认位置。

## 验证

合并在独立分支审查，Windows 类型、Lint、全量测试、原生模块、真实 Electron / DPI、便携包课间边界和重启验收通过后再推进 dev。本轮 Node 53 项和 Web 118 文件 / 890 项回归已通过；新增回归明确覆盖上课后拒绝换源，以及取址过程中上课时拒绝迟到地址。

最终构建与验收见 [Windows 工作流](https://github.com/DGHH-Skywalker/CPlayer/actions/workflows/carbonv-windows.yml?query=branch%3Async%2Fupstream-20261202)、[跨平台测试](https://github.com/DGHH-Skywalker/CPlayer/actions/workflows/test.yml?query=branch%3Async%2Fupstream-20261202) 和 [真实 B 站四模式](https://github.com/DGHH-Skywalker/CPlayer/actions/workflows/carbonv-browser-acceptance.yml?query=branch%3Async%2Fupstream-20261202)。Windows 产物同时留存 `memory-comparison.json`、`acceptance-result.json` 和构建来源，记录启动60秒内存、后台播放、旧作息迁移、真实课间截止与重启保留。

实体 Windows 扬声器、睡眠/唤醒、真实账号以及 macOS 新识曲权限仍需对应设备和会话，本轮 CI 不能替代这些现场检查。
