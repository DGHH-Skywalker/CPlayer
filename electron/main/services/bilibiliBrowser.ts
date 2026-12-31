import { audioEffectEvents, effectiveDynamics } from "./audioEffects";
import { app, session, WebContentsView, clipboard } from "electron";
import { getMainWindow } from "@main/window";
import { sendToMain } from "@main/utils/broadcast";
import { coreLog } from "@main/utils/logger";
import { store } from "@main/store";
import { getPlayer } from "./engine";
import { getPlaybackActivity } from "./playbackActivity";
import { getSchoolScheduler, schoolEvents } from "./school";
import { schoolAllowsPlayback } from "./schoolPlaybackGate";
import { isBilibiliUrl, bilibiliBounds } from "./bilibiliPolicy";
import { BilikitLoader } from "./bilikitLoader";
import { MvAudioCoordinator } from "./mvAudioCoordinator";
import type { BilibiliState } from "@shared/types/bilibili";
import type { Track, PlayerState } from "@shared/types/player";
import { parseBilibiliSong } from "@shared/bilibiliSong";
import { biliSongTransport } from "./bilibiliSongTransport";
import { stopPlaybackCompletely } from "@main/ipc/player";
import { BilibiliSongButton } from "./bilibiliSongButton";
import { BILIBILI_HOME, BILIBILI_PARTITION } from "@shared/constants/bilibili";
import * as nowPlaying from "./nowPlaying";
import * as mediaService from "./media";

export { BILIBILI_PARTITION } from "@shared/constants/bilibili";
import { prepareBilibiliSession } from "./bilibiliSession";
import { BilibiliSongPlayback } from "./bilibiliSongPlayback";
import {
  readBilibiliSongFromPage,
  resolveBilibiliSong,
  resolveBilibiliArtworkData,
  clearBilibiliSongMetadataCache,
} from "./bilibiliSongMetadata";
let metadataRevision = 0;
let view: WebContentsView | null = null;
let loader: BilikitLoader | null = null;
let temporaryDisabled = false;
/** 脚本设置独立于页面导航，普通配置保存不能重置后台歌曲 */
const songScriptKey = (): string => {
  const config = store.get("school.bilibili");
  return JSON.stringify([config.coreEnabled && !temporaryDisabled, config.noLogin]);
};
let lastSongScriptKey = songScriptKey();
let visible = false;
let occluded = false;
let locked = false;
let creating: Promise<void> | null = null;
let lastConfig = "";
let bounds = { x: 0, y: 0, width: 0, height: 0 };
let theater = false;
let htmlFullscreen = false;
let webFullscreen = false;
let songView: WebContentsView | null = null;
let showSong = false;
let songAttached = false;

/** 取当前展示的真实播放文档，工具栏和网页播放器必须控制相同的视频 */
const surface = (): WebContentsView | null => (showSong ? songView : view);

/** 比对视频与分 P，其他视频及搜索页面仍由独立浏览页负责 */
const sameVideo = (): boolean => {
  if (!view || !songView) return false;
  try {
    return parseBilibiliSong(view.webContents.getURL()).id === songPlayer.current?.trackId;
  } catch {
    return false;
  }
};
let removeWindowListeners: (() => void) | null = null;
let visibilityGeneration = 0;
let error: string | null = null;
let mediaPlaying = false;
let cutoffMuted = false;
let audioMuteRequested = true;
let songButton: BilibiliSongButton | null = null;
let lastSongState = "";

/**
 * 所有解除静音请求均检查主文档保护，CDP 失败不能退回未限制原声
 * @param muted - 调用方要求的静音状态
 */
const applyAudioMute = (muted: boolean): void => {
  audioMuteRequested = muted;
  const wc = view?.webContents;
  if (!wc || wc.isDestroyed()) return;
  const noProtection = effectiveDynamics().enabled && !loader?.audioProtected;
  const classLocked =
    !schoolAllowsPlayback() && (cutoffMuted || store.get("school.bilibili.pauseOnClass"));
  wc.setAudioMuted(muted || noProtection || classLocked);
  if (!muted && (noProtection || classLocked)) {
    coordinator.invalidate();
    void pauseMedia();
  }
};

const coordinator = new MvAudioCoordinator({
  isPlaying: () => getPlayer().getStatus().state === "playing",
  isPaused: () => getPlayer().getStatus().state === "paused",
  pause: () => getPlayer().pause(),
  resume: () => getPlayer().play(),
  version: getPlaybackActivity,
  generation: () => getSchoolScheduler().get().generation,
  allowed: schoolAllowsPlayback,
  mute: applyAudioMute,
});

/** 读取专用浏览器状态，绝不包含 Cookie 或账号凭据 */
export const getBilibiliState = (): BilibiliState => ({
  url: surface()?.webContents.getURL() ?? BILIBILI_HOME,
  title: surface()?.webContents.getTitle() ?? "哔哩哔哩",
  loading: surface()?.webContents.isLoading() ?? false,
  error,
  canGoBack: view?.webContents.navigationHistory.canGoBack() ?? false,
  canGoForward: view?.webContents.navigationHistory.canGoForward() ?? false,
  visible,
  occluded,
  mediaPlaying: showSong ? songPlayer.current?.state === "playing" : mediaPlaying,
  songAvailable: !!songView,
  songVisible: showSong,
  temporaryDisabled,
  coreLoaded: loader?.loaded ?? false,
  coreVersion: loader?.version ?? "0.5.35",
  partition: BILIBILI_PARTITION,
  bounds: surface()?.getBounds() ?? { x: 0, y: 0, width: 0, height: 0 },
  buttonBounds: songButton?.view.getBounds() ?? null,
});

/** 将非敏感浏览器状态发给主窗口 */
const publish = (): void => {
  updateSongButton();
  sendToMain("bilibili:state", getBilibiliState());
};

/** 原生悬浮按钮必须跟随网页边界和课间状态，远程网页不获得入队 IPC */
const updateSongButton = (): void => {
  if (!view) return;
  const main = getMainWindow();
  if (
    !visible ||
    occluded ||
    htmlFullscreen ||
    webFullscreen ||
    !store.get("school.bilibili.biliSongEnabled") ||
    !main?.isVisible() ||
    main.isMinimized()
  ) {
    songButton?.dispose();
    songButton = null;
    return;
  }
  if (!songButton)
    songButton = new BilibiliSongButton(main, () => {
      try {
        if (!visible || occluded || locked || !schoolAllowsPlayback()) return;
        const source = surface();
        const generation = visibilityGeneration;
        void currentBilibiliSong()
          .then((track) => {
            if (
              source !== surface() ||
              htmlFullscreen ||
              webFullscreen ||
              generation !== visibilityGeneration ||
              !visible ||
              occluded ||
              locked ||
              !schoolAllowsPlayback()
            )
              return;
            sendToMain("bilibili:request", { track });
          })
          .catch((error) => {
            if (source === surface() && generation === visibilityGeneration && !locked)
              sendToMain("bilibili:request", { error: String(error) });
          });
      } catch (error) {
        sendToMain("bilibili:request", { error: String(error) });
      }
    });
  let video = false;
  try {
    parseBilibiliSong(surface()!.webContents.getURL());
    video = true;
  } catch {
    /* 搜索等非视频页禁用入队 */
  }
  songButton.update(
    surface()!.getBounds(),
    visible && store.get("school.bilibili.biliSongEnabled"),
    video && schoolAllowsPlayback(),
  );
};

/** 独立音频载体与普通浏览器共享 Session，始终由队列和校园闸门控制 */
const songPlayer = new BilibiliSongPlayback({
  allowed: schoolAllowsPlayback,
  generation: () => getSchoolScheduler().get().generation,
  config: () => store.get("school.bilibili"),
  temporaryDisabled: () => temporaryDisabled,
  webFullscreen: (wc, active) => reportWebFullscreen(wc, active),
  surface: (next) => {
    if (songView === next) return;
    if (showSong) {
      htmlFullscreen = false;
      webFullscreen = false;
    }
    if (songView && songAttached) getMainWindow()?.contentView.removeChildView(songView);
    songAttached = false;
    songView = next;
    if (next) observeFullscreen(next);
    showSong = false;
    selectSurface(sameVideo());
    publish();
  },
  openLink: (url) => {
    if (!showSong || !visible || !view || locked) return;
    if (!isBilibiliUrl(url)) {
      error = "已阻止非 B 站链接";
      publish();
      return;
    }
    selectSurface(false);
    void view.webContents.loadURL(url).catch((e) => {
      error = String(e);
      publish();
    });
  },
  beforeStart: () => {
    stopPlaybackCompletely();
    coordinator.invalidate();
    const parallel = store.get("school.bilibili.audioPolicy") === "parallel";
    applyAudioMute(!parallel);
    if (!parallel) void pauseMedia();
  },
  volume: () => getPlayer().getVolume(),
  speed: () => getPlayer().getSpeed(),
  metadata: resolveBilibiliSong,
  pageMetadata: readBilibiliSongFromPage,
  onMetadata: (track, token, signal) => {
    if (signal.aborted || !schoolAllowsPlayback()) return;
    const revision = ++metadataRevision;
    sendToMain("bilibili:song-metadata", {
      token,
      generation: getSchoolScheduler().get().generation,
      track,
    });
    const metadata = {
      title: track.title,
      artists: track.artists.map((artist) => artist.name),
      album: track.album?.name ?? "",
      durationMs: track.duration,
      coverUrl: track.cover,
    };
    mediaService.setMetadata(metadata);
    void resolveBilibiliArtworkData(track, signal).then((coverData) => {
      if (
        !coverData ||
        revision !== metadataRevision ||
        signal.aborted ||
        songPlayer.current?.token !== token ||
        !schoolAllowsPlayback()
      )
        return;
      mediaService.setMetadata({ ...metadata, coverData });
    });
  },
  emit: (event) => {
    biliSongTransport.current = event.state === "stopped" ? null : event;
    const stateKey = `${event.token}/${event.state}/${event.seekId ?? ""}/${event.seekPhase ?? ""}/${event.buffering ?? false}`;
    const main = getMainWindow();
    if (stateKey !== lastSongState || (main?.isVisible() && !main.isMinimized()))
      sendToMain("bilibili:song", event);
    if (showSong && stateKey !== lastSongState) publish();
    lastSongState = stateKey;
    const playbackState: PlayerState =
      event.state === "ended" || event.state === "error" ? "stopped" : event.state;
    nowPlaying.onPlayStateChange(playbackState);
    nowPlaying.onPosition(event.position, event.state === "playing");
    mediaService.setPlayState({ status: playbackState === "playing" ? "Playing" : "Paused" });
    mediaService.setTimeline({ currentMs: event.position, totalMs: event.duration });
  },
});

/** 读取浏览页面为独立曲目，补齐封面和公开元数据 */
export const currentBilibiliSong = async (): Promise<Track> => {
  if (!store.get("school.bilibili.biliSongEnabled")) throw new Error("请先启用实验性哔哩Song");
  if (!view) throw new Error("请先打开 B 站视频页");
  return readBilibiliSongFromPage(surface()!.webContents);
};

/**
 * 后台启动队列拥有的单个视频，不导航或修改普通浏览页面
 * @param track - 规范化网页曲目
 * @param token - 当前队列任务标识
 * @param autoPlay - 是否立即开始
 */
export const playBilibiliSong = async (
  track: Track,
  token: string,
  autoPlay: boolean,
): Promise<void> => {
  if (locked) throw new Error("正在清理浏览器数据");
  await songPlayer.play(track, token, autoPlay);
};

/**
 * 转发独立后台载体的播放和精确定位操作
 * @param command - 有限媒体控制命令
 * @param token - 当前队列任务标识
 * @param position - 毫秒进度
 * @param seekId - 定位握手标识
 */
export const controlBilibiliSong = (
  command: "play" | "pause" | "stop" | "seek" | "inspect",
  token: string,
  position?: number,
  seekId?: string,
): Promise<{ seekId?: string; seekOrder?: number } | void> =>
  songPlayer.control(command, token, position, seekId);

biliSongTransport.control = async (command, position) => {
  const current = songPlayer.current;
  if (current) await songPlayer.control(command, current.token, position);
};
biliSongTransport.setVolume = (volume) => songPlayer.setVolume(volume);
biliSongTransport.setSpeed = (speed) => songPlayer.setSpeed(speed);

/** 暂停普通浏览页所有媒体，用于音频交接、上课和销毁 */
const pauseMedia = async (): Promise<void> => {
  if (!view || view.webContents.isDestroyed()) return;
  const frames = view.webContents.mainFrame.framesInSubtree;
  await Promise.allSettled(
    frames.map((frame) =>
      frame.executeJavaScript(
        `document.querySelectorAll('video,audio').forEach(v => v.pause()); if (document.fullscreenElement) document.exitFullscreen().catch(() => {});`,
      ),
    ),
  );
};

/** 画面隐藏与播放意图分离，播放中先禁用 Chromium 后台节流，再收起画面 */
const applyViewBounds = (): void => {
  const main = getMainWindow();
  if (!view || !main) return;
  const foreground = visible && !occluded && main.isVisible() && !main.isMinimized();
  const empty = { x: 0, y: 0, width: 0, height: 0 };
  const [width, height] = main.getContentSize();
  const rect = !foreground ? empty : htmlFullscreen ? { x: 0, y: 0, width, height } : bounds;
  const keepActive = mediaPlaying || (occluded && !showSong);
  if (keepActive) view.webContents.setBackgroundThrottling(false);
  view.setBounds(showSong ? empty : rect);
  view.setVisible(!showSong && (visible || mediaPlaying));
  if (!keepActive) view.webContents.setBackgroundThrottling(true);
  if (songView) {
    songPlayer.setPresented(showSong && foreground);
    songView.setBounds(showSong ? rect : empty);
    if (showSong && foreground && !songAttached) {
      main.contentView.addChildView(songView);
      songAttached = true;
      if (songButton) main.contentView.addChildView(songButton.view);
    }
  }
};

/**
 * 在浏览和队列之间切换画面，队列始终使用同一媒体元素与时钟
 * @param song - 是否展示队列文档
 */
const selectSurface = (song: boolean): void => {
  const next = song && !!songView;
  if (next !== showSong) {
    if (htmlFullscreen)
      void surface()
        ?.webContents.executeJavaScript("document.exitFullscreen().catch(()=>{})")
        .catch(() => {});
    htmlFullscreen = false;
    webFullscreen = false;
    showSong = next;
    if (next && view) {
      applyAudioMute(true);
      void pauseMedia();
    }
    void applyTheater();
  }
  applyViewBounds();
  updateSongButton();
};

/**
 * 仅当前可见页面能改变全屏布局，退出后恢复原生悬浮控件
 * @param target - 普通网页或队列文档
 */
const observeFullscreen = (target: WebContentsView): void => {
  /**
   * 随视频全屏状态重新计算页面及悬浮按钮布局
   * @param active - Chromium 已确认的 HTML 全屏状态
   */
  const change = (active: boolean): void => {
    if (surface() !== target) return;
    htmlFullscreen = active;
    applyViewBounds();
    publish();
  };
  target.webContents.on("enter-html-full-screen", () => change(true));
  target.webContents.on("leave-html-full-screen", () => change(false));
};

/**
 * 响应站点 CSS 网页全屏，隐藏的文档不能干扰当前页面
 * @param contents - 报告全屏状态的文档
 * @param active - 网页播放器是否全屏
 */
const reportWebFullscreen = (contents: Electron.WebContents, active: boolean): void => {
  if (surface()?.webContents !== contents || webFullscreen === active) return;
  webFullscreen = active;
  publish();
};

/** 更新剧场样式，使用原生网页播放器和弹幕 */
const applyTheater = async (): Promise<void> => {
  const target = surface();
  if (!target) return;
  await target.webContents
    .executeJavaScript(
      `(() => {
    let s = document.getElementById('carbonv-theater');
    if (!${theater}) { s?.remove(); return; }
    if (!s) { s = document.createElement('style'); s.id = 'carbonv-theater'; document.head.appendChild(s); }
    s.textContent = '.bili-header,.bili-header__bar,.right-container,.ad-report {display:none!important} .left-container {width:100%!important} .video-container-v1 {max-width:none!important;width:100%!important} #bilibili-player,.bpx-player-container {width:100%!important;min-height:70vh}';
  })();`,
    )
    .catch(() => {});
};

/**
 * 创建单个专用会话视图，新窗口请求复用当前视图并共享历史
 * @returns 首次导航任务
 */
const create = async (): Promise<void> => {
  if (view) return;
  if (creating) return creating;
  creating = (async () => {
    const main = getMainWindow();
    if (!main) throw new Error("主窗口尚未就绪");
    const dedicated = await prepareBilibiliSession(store.get("school.bilibili.retainLogin"));
    view = new WebContentsView({
      webPreferences: {
        session: dedicated,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    const wc = view.webContents;
    audioMuteRequested = true;
    wc.setAudioMuted(true);
    // 使用标准桌面浏览器标识，保留 Chromium 版本以兼容站点播放器
    wc.setUserAgent(
      wc
        .getUserAgent()
        .replace(/\s(?:Electron|Cplayer|carbonv_player|CarbonVPlayer)\/[^\s]+/gi, ""),
    );
    main.contentView.addChildView(view);
    /** 窗口可见性只控制布局，恢复时立即补送隐藏期间跳过的时间轴 */
    const onVisibility = (): void => {
      applyViewBounds();
      updateSongButton();
      if (main.isVisible() && !main.isMinimized() && songPlayer.current)
        sendToMain("bilibili:song", { ...songPlayer.current, volume: undefined, speed: undefined });
    };
    const onClosed = (): void => destroy();
    main.on("hide", onVisibility);
    main.on("minimize", onVisibility);
    main.on("show", onVisibility);
    main.on("restore", onVisibility);
    main.once("closed", onClosed);
    removeWindowListeners = () => {
      main.removeListener("hide", onVisibility);
      main.removeListener("minimize", onVisibility);
      main.removeListener("show", onVisibility);
      main.removeListener("restore", onVisibility);
      main.removeListener("closed", onClosed);
    };
    view.setVisible(false);
    wc.setWindowOpenHandler(({ url }) => {
      if (isBilibiliUrl(url))
        void wc.loadURL(url).catch((e) => {
          error = String(e);
          publish();
        });
      else {
        error = "已阻止非 B 站链接";
        publish();
      }
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      if (!isBilibiliUrl(url)) {
        event.preventDefault();
        error = "已阻止非 B 站导航";
        publish();
      }
    });
    wc.on("will-redirect", (event, url, _inPlace, isMainFrame) => {
      if (isMainFrame && !isBilibiliUrl(url)) {
        event.preventDefault();
        error = "已阻止外部重定向";
        publish();
      }
    });
    wc.on("will-attach-webview", (event) => event.preventDefault());
    wc.on("did-start-loading", publish);
    wc.on("did-stop-loading", () => {
      void applyTheater();
      publish();
    });
    wc.on("did-navigate", () => {
      webFullscreen = false;
      selectSurface(sameVideo());
      publish();
    });
    wc.on("did-navigate-in-page", (_event, _url, mainFrame) => {
      if (!mainFrame) return;
      selectSurface(sameVideo());
      void applyTheater();
      publish();
    });
    wc.on("page-title-updated", publish);
    wc.on("did-fail-load", (_event, code, message, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        error = message;
        coreLog.warn("B 站加载失败", code, message);
        publish();
      }
    });
    wc.on("render-process-gone", (_event, details) => {
      error = `网页进程退出: ${details.reason}，可重新初始化`;
      coordinator.invalidate();
      mediaPlaying = false;
      publish();
    });
    observeFullscreen(view);
    wc.on("media-started-playing", () => {
      void reportMedia(true);
    });
    wc.on("media-paused", () => {
      void reportMedia(loader?.isMediaPlaying() ?? false);
    });
    // 先建立空白文档的调试目标，远程文档必须等脚本注册完成后才加载
    await wc.loadURL("about:blank");
    loader = new BilikitLoader(
      wc,
      (playing) => {
        if (view?.webContents === wc) void reportMedia(playing);
      },
      () => {},
      (protectedAudio) => {
        if (view?.webContents !== wc) return;
        if (!protectedAudio) coordinator.invalidate();
        applyAudioMute(audioMuteRequested);
        publish();
      },
      (active) => reportWebFullscreen(wc, active),
    );
    const config = store.get("school.bilibili");
    await loader.install(config.coreEnabled && !temporaryDisabled, config.noLogin);
    void wc.loadURL(BILIBILI_HOME).catch((e) => {
      error = String(e);
    });
    publish();
  })().finally(() => {
    creating = null;
  });
  return creating;
};

/**
 * 聚合网页媒体状态，校园锁定优先于 MV 恢复
 * @param playing - 页面是否正在播放
 */
const reportMedia = async (playing: boolean): Promise<void> => {
  const continued = mediaPlaying;
  mediaPlaying = playing;
  if (effectiveDynamics().enabled && !loader?.audioProtected) {
    coordinator.invalidate();
    applyAudioMute(audioMuteRequested);
    if (playing) await pauseMedia();
    mediaPlaying = false;
    publish();
    return;
  }
  if (!schoolAllowsPlayback() && (cutoffMuted || store.get("school.bilibili.pauseOnClass"))) {
    coordinator.invalidate();
    applyAudioMute(audioMuteRequested);
    if (playing) await pauseMedia();
    mediaPlaying = false;
    publish();
    return;
  }
  if (schoolAllowsPlayback()) cutoffMuted = false;
  const hidden = !visible || !getMainWindow()?.isVisible() || getMainWindow()?.isMinimized();
  if (playing && (showSong || (hidden && !continued))) {
    mediaPlaying = false;
    applyAudioMute(true);
    await pauseMedia();
    publish();
    return;
  }
  if (continued !== playing) applyViewBounds();
  if (biliSongTransport.current) {
    applyAudioMute(showSong || store.get("school.bilibili.audioPolicy") !== "parallel");
    publish();
    return;
  } else {
    await coordinator
      .update(playing, store.get("school.bilibili.audioPolicy"))
      .catch((e) => coreLog.warn("MV 协调失败", e));
  }
  publish();
};

/** 上课时作废所有 MV 自动恢复任务，按配置暂停网页 */
export const onSchoolCutoff = (): void => {
  cutoffMuted = !!biliSongTransport.current || store.get("school.bilibili.pauseOnClass");
  coordinator.invalidate();
  updateSongButton();
  songPlayer.stop();
  if (store.get("school.bilibili.pauseOnClass")) {
    applyAudioMute(true);
    void pauseMedia();
  }
};

/** 销毁视图与其注入资源，保留独立会话数据 */
const destroy = (): void => {
  songButton?.dispose();
  songButton = null;
  visibilityGeneration++;
  htmlFullscreen = false;
  webFullscreen = false;
  if (songAttached && songView) getMainWindow()?.contentView.removeChildView(songView);
  songAttached = false;
  showSong = false;
  songPlayer.setPresented(false);
  removeWindowListeners?.();
  removeWindowListeners = null;
  coordinator.invalidate();
  loader?.dispose();
  loader = null;
  if (view) {
    getMainWindow()?.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
    view = null;
  }
  visible = false;
  occluded = false;
  mediaPlaying = false;
};

/** 核心配置变更后重新注册 document-start 脚本并重载 */
export const syncBilibiliConfig = async (): Promise<void> => {
  updateSongButton();
  if (locked) return;
  const config = store.get("school.bilibili");
  const key = JSON.stringify(config);
  if (key === lastConfig) return;
  lastConfig = key;
  const scriptKey = songScriptKey();
  const scriptsChanged = scriptKey !== lastSongScriptKey;
  if (scriptsChanged) songPlayer.stop();
  lastSongScriptKey = scriptKey;
  if (!config.enabled) {
    songPlayer.stop();
    destroy();
    publish();
    return;
  }
  if (!config.biliSongEnabled) songPlayer.stop();
  if (!view || !loader) return;
  if (!scriptsChanged) {
    await reportMedia(mediaPlaying);
    return;
  }
  coordinator.invalidate();
  applyAudioMute(config.audioPolicy === "muted");
  await loader.install(config.coreEnabled && !temporaryDisabled, config.noLogin);
  view.webContents.reload();
};

/**
 * 验证管理命令和边界，所有导航均留在专用视图
 * @param command - 允许的浏览器管理命令
 * @param value - URL、可见性、剧场开关或 CSS 像素边界
 * @returns 非敏感浏览器状态
 */
export const bilibiliCommand = async (command: string, value?: unknown): Promise<BilibiliState> => {
  if (locked) throw new Error("正在清理浏览器数据");
  if (command === "status") return getBilibiliState();
  if (command === "request-result") {
    if (value === "added" || value === "duplicate") songButton?.showResult(value === "added");
    return getBilibiliState();
  }
  if (command === "clear") {
    locked = true;
    try {
      await creating?.catch(() => {});
      songPlayer.stop();
      clearBilibiliSongMetadataCache();
      await pauseMedia();
      destroy();
      const dedicated = session.fromPartition(BILIBILI_PARTITION);
      await dedicated.clearData();
      await dedicated.clearCache();
      await dedicated.clearStorageData();
      if ((await dedicated.cookies.get({})).some((c) => c.name === "SESSDATA"))
        throw new Error("B 站登录数据清理验证失败");
      error = null;
      if (store.get("school.bilibili.enabled")) await create();
      coreLog.info("独立 B 站会话数据清理完成");
    } finally {
      locked = false;
      publish();
    }
    return getBilibiliState();
  }
  if (command === "recreate") {
    locked = true;
    try {
      await creating?.catch(() => {});
      await pauseMedia();
      destroy();
      error = null;
      if (store.get("school.bilibili.enabled")) await create();
    } finally {
      locked = false;
      publish();
    }
    return getBilibiliState();
  }
  if (command === "hide") {
    visibilityGeneration++;
    visible = false;
    occluded = false;
    applyViewBounds();
    updateSongButton();
    publish();
    return getBilibiliState();
  }
  if (!store.get("school.bilibili.enabled")) throw new Error("B 站浏览器已停用");
  if (command === "disable-core") temporaryDisabled = true;
  if (command === "restore-core") temporaryDisabled = false;
  const scriptKey = songScriptKey();
  if (scriptKey !== lastSongScriptKey) songPlayer.stop();
  lastSongScriptKey = scriptKey;
  const visibilityToken = visibilityGeneration;
  await create();
  const wc = view!.webContents;
  switch (command) {
    case "show":
    case "occlude":
      if (visibilityToken !== visibilityGeneration) break;
      visible = true;
      occluded = command === "occlude";
      applyViewBounds();
      break;
    case "song-surface":
      if (value === false && sameVideo()) await wc.loadURL(BILIBILI_HOME);
      selectSurface(value === true);
      break;
    case "bounds": {
      const b = value as typeof bounds;
      if (
        !b ||
        ![b.x, b.y, b.width, b.height].every(Number.isFinite) ||
        b.width < 0 ||
        b.height < 0
      )
        throw new Error("浏览器尺寸无效");
      const main = getMainWindow()!;
      const zoom = main.webContents.getZoomFactor();
      const [width, height] = main.getContentSize();
      bounds = bilibiliBounds(b, zoom, [width, height]);
      applyViewBounds();
      break;
    }
    case "navigate":
      if (typeof value !== "string" || !isBilibiliUrl(value))
        throw new Error("仅允许 HTTPS B 站域名");
      error = null;
      selectSurface(false);
      await wc.loadURL(value);
      break;
    case "back":
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      break;
    case "forward":
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      break;
    case "reload":
      error = null;
      wc.reload();
      break;
    case "copy":
      clipboard.writeText(surface()!.webContents.getURL());
      break;
    case "theater":
      theater = value === true;
      await applyTheater();
      break;
    case "fullscreen":
      await surface()!.webContents.executeJavaScript(
        `document.querySelector('video')?.requestFullscreen()`,
        true,
      );
      break;
    case "disable-core":
    case "restore-core":
      await loader!.install(
        store.get("school.bilibili.coreEnabled") && !temporaryDisabled,
        store.get("school.bilibili.noLogin"),
      );
      wc.reload();
      break;
    case "recreate":
      break;
    default:
      throw new Error("未知浏览器命令");
  }
  publish();
  return getBilibiliState();
};

audioEffectEvents.on("changed", () => {
  void songPlayer
    .updateAudioEffects()
    .catch((error) => coreLog.warn("后台歌曲音效同步失败", error));
  applyAudioMute(audioMuteRequested);
  void loader?.updateAudioEffects().catch((error) => coreLog.warn("浏览器音效同步失败", error));
});

schoolEvents.on("cutoff", onSchoolCutoff);
schoolEvents.on("configured", () => {
  songPlayer.reconcileSchoolState();
  void syncBilibiliConfig().catch((e) => coreLog.warn("浏览器配置同步失败", e));
});

app.once("before-quit", () => {
  songPlayer.stop();
  destroy();
  if (!store.get("school.bilibili.retainLogin"))
    void session.fromPartition(BILIBILI_PARTITION).clearData();
});
