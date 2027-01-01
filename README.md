# Cplayer · CarbonVPlayer

Windows-first desktop music requests, school break scheduling and Bilibili MV playback.

[简体中文](README.zh-CN.md) · [Latest release](https://github.com/DGHH-Skywalker/CPlayer/releases/latest) · [Issues](https://github.com/DGHH-Skywalker/CPlayer/issues)

## Download

Use the Windows x64 **setup** installer, single-file **portable** EXE or unpacked **portable ZIP** from [GitHub Releases](https://github.com/DGHH-Skywalker/CPlayer/releases/latest). Verify the download with `SHA256SUMS.txt` from the same release. Mainland mirror links are listed in each release; they are third-party download proxies.

Current release: [Cplayer v1.5.1](docs/releases/v1.5.1.md), with request confirmations, synchronized BiliSong controls and uninterrupted playback while searching or minimizing the window. Keep the adjacent `UserData` directory when upgrading or moving a portable installation.

## Features

- **Plugin center / NoiseLimiter**: Press Enter five times within 3 seconds in the settings background; dynamic compression with stronger drum suppression at maximum strength, music and Bilibili audio support, JS/ZIP plugins and permission controls
- **BiliSong seeking**: Drag preview, seek on release, buffer display and preserved pause state

- Normal music playback, local library, streaming servers, lyrics and playlists
- Optional campus mode with a search home, FIFO requests, duplicate detection and drag sorting
- Weekly break schedules in Asia/Shanghai, date exceptions and automatic hard stop with queue clearing at class time
- Isolated Bilibili browser, MV theater, fixed local Core, audio coordination and browser-data controls; playing videos continue through search results, page changes and window minimization
- Experimental **哔哩Song**: add the current MV page to the queue, block website continuation and advance to the next queue item
- Independent builds and manual release downloads; official automatic updating is disabled

## Start using it

Open **Settings → 校园点歌** to configure campus mode, actual school times and the browser. No school timetable is preset. Enable **哔哩Song（实验性）** under the Bilibili/MV section, open a video and select **加入队列** on the floating button at the lower right.

See [school scheduling](docs/school-scheduler.md), [Bilibili integration](docs/bilibili-integration.md), [哔哩Song](docs/bilibili-song.md) and [test evidence](docs/testing.md). Physical audio, sleep/resume and real-account checks require an interactive test machine; automated checks do not establish those results.

## Development and releases

Use Node 24.22.1, pnpm 12.15.0 and the Rust toolchain required by the native modules. Dependencies are locked. See [release maintenance](docs/releasing.md).

```bash
rustup toolchain install 1.100.0
pnpm install --frozen-lockfile
pnpm verify:dynamics
pnpm typecheck
pnpm lint
pnpm test
pnpm build:win --x64 --publish never
```

GitHub Actions runs the checks, builds native modules and Windows packages, launches the portable app and publishes versioned releases with source archives, provenance and SHA-256 checksums. A separate Windows workflow checks anonymous video playback with Core enabled, no-login disabled and Core disabled.

## License and attribution

AGPL-3.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE.md). Original contributions retain their authors' copyrights. The bundled Core retains its [MIT license](vendor/bilikit/LICENSE) and [brand asset terms](vendor/bilikit/BRAND-ASSETS.md). Music, videos and platform accounts remain subject to their providers' rules.

[插件中心与 SDK](docs/plugins/center.md) · [NoiseLimiter](docs/noiselimiter.md) · [v1.5.1](docs/releases/v1.5.1.md)

[渐进启动与按需加载](docs/startup-loading.md)：先准备播放与歌词，优先分发历史歌曲恢复，设置和非核心弹窗按点击加载。

DSP 浏览器资源固定分发，应用构建仅校验；修改 DSP 时在 Linux / WSL 安装 `wasm32-unknown-unknown` 后运行 `pnpm build:dynamics`，提交 WASM 和清单。正式 Release 会在 Linux CI 重建核对。

[配置升级与恢复](docs/configuration-upgrade.md)：自动迁移已知旧品牌目录的作息，保留备份；便携升级请保留同级 `UserData`。自动调度独立于校园首页开关，哔哩Song 后台播放不因搜索、切页或隐藏窗口暂停，并显示视频封面。

[Windows field acceptance kit](docs/windows-field-acceptance.md) uses an isolated profile for physical audio, sleep/resume, account and monitor checks. Skipped checks remain unverified.
