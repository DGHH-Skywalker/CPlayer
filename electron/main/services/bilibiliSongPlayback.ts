import { prepareBilibiliSession, setBackgroundBilibiliContents } from "./bilibiliSession";
import { WebContentsView, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { effectiveDynamics } from "./audioEffects";
import { BilikitLoader } from "./bilikitLoader";
import { parseBilibiliSong } from "@shared/bilibiliSong";
import { sanitizeTimeRanges } from "@shared/bilibiliTimeline";
import type { BilibiliSongEvent } from "@shared/types/bilibili";
import type { Track } from "@shared/types/player";
import type { SchoolConfig } from "@shared/types/school";
import { coreLog } from "@main/utils/logger";

interface SongOwner {
  event: BilibiliSongEvent;
  track: Track;
  generation: number;
  wantsPlay: boolean;
  seekId?: string;
  seekOrder: number;
  abort: AbortController;
  metadataRevision: number;
  pageRead: number;
}
interface SongPlaybackOptions {
  allowed(): boolean;
  generation(): number;
  config(): SchoolConfig["bilibili"];
  temporaryDisabled(): boolean;
  beforeStart(): void;
  surface?(view: WebContentsView | null): void;
  openLink?(url: string): void;
  webFullscreen?(contents: WebContents, active: boolean): void;
  emit(event: BilibiliSongEvent): void;
  volume(): number;
  speed(): number;
  metadata?(track: Track, signal: AbortSignal): Promise<Track>;
  pageMetadata?(contents: WebContents, signal: AbortSignal): Promise<Track>;
  onMetadata?(track: Track, token: string, signal: AbortSignal): void;
}

/** 队列拥有的独立后台文档，不与浏览窗口、路由或主窗口可见性共享生命周期 */
export class BilibiliSongPlayback {
  private view: WebContentsView | null = null;
  private loader: BilikitLoader | null = null;
  private owner: SongOwner | null = null;
  private volume = 1;
  private speed = 1;
  private presented = false;
  private inputUntil = 0;

  /**
   * 注入校园闸门和应用事件出口，远程文档不持有这些能力
   * @param options - 主进程的配置、权限与状态桥
   */
  constructor(private options: SongPlaybackOptions) {}

  /**
   * 只有前台显示的队列网页可以接收用户操作与视频全屏请求
   * @param visible - 同一播放文档是否正在主窗口中显示
   */
  setPresented(visible: boolean): void {
    this.presented = visible;
    if (!visible) this.inputUntil = 0;
    const wc = this.view?.webContents;
    if (wc && !wc.isDestroyed()) setBackgroundBilibiliContents(visible ? null : wc.id);
  }

  /** 当前队列项的非敏感状态 */
  get current(): BilibiliSongEvent | null {
    return this.owner?.event ?? null;
  }

  /**
   * 判断异步任务是否仍属于允许播放的同一个课间和队列项
   * @param owner - 任务发起时的所有者
   */
  private isCurrent(owner: SongOwner): boolean {
    return (
      this.owner === owner &&
      !owner.abort.signal.aborted &&
      this.options.allowed() &&
      owner.generation === this.options.generation()
    );
  }

  /** 关闭文档先同步静音，再释放 CDP 与 Chromium 媒体资源 */
  private releaseView(): void {
    const view = this.view;
    this.view = null;
    if (view && !view.webContents.isDestroyed()) view.webContents.setAudioMuted(true);
    this.presented = false;
    this.inputUntil = 0;
    if (view) this.options.surface?.(null);
    setBackgroundBilibiliContents(null);
    this.loader?.dispose();
    this.loader = null;
    if (view && !view.webContents.isDestroyed())
      view.webContents.close({ waitForBeforeUnload: false });
  }

  /** 音频保护、校园闸门和显式播放意图共同决定是否解除静音 */
  private applyMute(): void {
    const owner = this.owner;
    const wc = this.view?.webContents;
    if (!owner || !wc || wc.isDestroyed()) return;
    const protectedAudio = !effectiveDynamics().enabled || !!this.loader?.audioProtected;
    const terminal = ["ended", "stopped", "error"].includes(owner.event.state);
    wc.setAudioMuted(
      !this.isCurrent(owner) ||
        !owner.wantsPlay ||
        this.volume === 0 ||
        terminal ||
        !protectedAudio,
    );
    if (!protectedAudio || !this.isCurrent(owner)) void this.pauseDocument();
  }

  /** 文档故障或闸门关闭时暂停所有媒体，不能保留未受保护的原声 */
  private async pauseDocument(): Promise<void> {
    const wc = this.view?.webContents;
    if (!wc || wc.isDestroyed()) return;
    await Promise.allSettled(
      wc.mainFrame.framesInSubtree.map((frame) =>
        frame.executeJavaScript("document.querySelectorAll('video,audio').forEach(v => v.pause())"),
      ),
    );
  }

  /**
   * 绑定有限的媒体事件，单视频终态只发布一次
   * @param input - 主世界经 CDP 校验后上报的纯数据
   */
  private report(input: unknown): void {
    const owner = this.owner;
    if (!owner || !input || typeof input !== "object") return;
    const event = input as BilibiliSongEvent;
    const terminal = ["ended", "error", "stopped"].includes(event.state);
    if (
      event.token !== owner.event.token ||
      ["ended", "error", "stopped"].includes(owner.event.state) ||
      !["playing", "paused", "loading", "ended", "error", "stopped"].includes(event.state) ||
      !Number.isFinite(event.position) ||
      !Number.isFinite(event.duration) ||
      (!terminal && owner.seekId !== undefined && event.seekId !== owner.seekId)
    )
      return;
    if (!this.isCurrent(owner)) {
      this.stop(owner.event.token);
      return;
    }
    const fromPage = this.presented && performance.now() < this.inputUntil;
    if (event.reason === "page-play" || event.reason === "page-pause") {
      if (!fromPage || terminal) return;
      if (event.state !== "paused") return;
      this.inputUntil = 0;
      owner.wantsPlay = event.reason === "page-play";
      this.applyMute();
      if (owner.wantsPlay) {
        void this.execute("play", owner);
        return;
      }
    }
    const parameters = event.reason === "page-parameters" && fromPage && !terminal;
    if (event.reason === "page-parameters" && !parameters) return;
    if (event.state === "playing" && !owner.wantsPlay) {
      this.applyMute();
      void this.execute("pause", owner);
      return;
    }
    owner.event = {
      token: owner.event.token,
      trackId: owner.track.id,
      volume:
        parameters && Number.isFinite(event.volume) && event.volume! >= 0 && event.volume! <= 1
          ? event.volume
          : undefined,
      speed:
        parameters && Number.isFinite(event.speed) && event.speed! >= 0.5 && event.speed! <= 2
          ? event.speed
          : undefined,
      state: event.state,
      position: Math.max(0, event.position),
      duration: Math.max(0, event.duration),
      seekId: owner.seekId,
      seekOrder: owner.seekOrder,
      seekPhase: ["seeking", "seeked", "failed"].includes(event.seekPhase ?? "")
        ? event.seekPhase
        : undefined,
      paused: event.paused === true,
      buffering: event.buffering === true,
      buffered: sanitizeTimeRanges(event.buffered, Math.max(0, event.duration)),
      seekable: sanitizeTimeRanges(event.seekable, Math.max(0, event.duration)),
    };
    if (terminal) {
      owner.wantsPlay = false;
      owner.abort.abort();
      this.releaseView();
    }
    this.options.emit(owner.event);
    if (!terminal && event.reason === "metadata" && this.view)
      void this.readPageMetadata(owner, this.view.webContents);
    if (!terminal && event.reason === "metadata" && !event.seekPhase && owner.wantsPlay)
      void this.execute("play", owner).catch((error) =>
        coreLog.warn("后台哔哩Song 重建恢复失败", error),
      );
  }

  /**
   * 播放单个队列项，元数据并行补齐，不阻塞音频加载
   * @param track - 已规范化的网页曲目
   * @param token - 当前队列播放标识
   * @param autoPlay - 是否立即播放
   */
  async play(track: Track, token: string, autoPlay: boolean): Promise<void> {
    const config = this.options.config();
    if (!config.enabled || !config.biliSongEnabled || !this.options.allowed())
      throw new Error("当前不允许播放哔哩Song");
    if (
      typeof token !== "string" ||
      !token ||
      token.length > 100 ||
      track.source !== "bilibili" ||
      parseBilibiliSong(track.bilibili?.url ?? "").id !== track.id
    )
      throw new Error("哔哩Song 参数无效");
    this.stop();
    this.options.beforeStart();
    if (!this.options.allowed()) return;
    const owner: SongOwner = {
      track,
      generation: this.options.generation(),
      wantsPlay: autoPlay,
      seekOrder: 0,
      abort: new AbortController(),
      metadataRevision: 0,
      pageRead: 0,
      event: { token, trackId: track.id, state: "loading", position: 0, duration: track.duration },
    };
    this.owner = owner;
    this.volume = this.options.volume();
    this.speed = this.options.speed();
    this.options.emit(owner.event);
    const dedicated = await prepareBilibiliSession(config.retainLogin);
    if (!this.isCurrent(owner)) return;
    this.options.onMetadata?.(track, token, owner.abort.signal);
    if (this.options.metadata)
      void this.options
        .metadata(track, owner.abort.signal)
        .then((next) => {
          if (!this.isCurrent(owner) || owner.metadataRevision !== 0) return;
          owner.track = next;
          this.options.onMetadata?.(next, token, owner.abort.signal);
        })
        .catch((error) => {
          if (!owner.abort.signal.aborted) coreLog.warn("哔哩Song 元数据补齐失败", error);
        });
    const view = new WebContentsView({
      webPreferences: {
        session: dedicated,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    this.view = view;
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    const wc = view.webContents;
    setBackgroundBilibiliContents(wc.id);
    wc.setAudioMuted(true);
    wc.setBackgroundThrottling(false);
    wc.setUserAgent(
      wc
        .getUserAgent()
        .replace(/\s(?:Electron|Cplayer|carbonv_player|CarbonVPlayer)\/[^\s]+/gi, ""),
    );
    /** 由 Electron 记录真实输入，网页自行合成的点击不能解除应用暂停 */
    const noteInput = (): void => {
      if (this.presented && this.isCurrent(owner)) this.inputUntil = performance.now() + 1000;
    };
    wc.on("before-mouse-event", (_event, input) => {
      if (["mouseDown", "mouseUp", "mouseWheel"].includes(input.type)) noteInput();
    });
    wc.on("before-input-event", (_event, input) => {
      if (input.type === "keyDown") noteInput();
    });
    /** 仅将前台用户打开的链接交给普通浏览页，后台续播导航仍被阻断 */
    const openLink = (url: string): void => {
      if (this.isCurrent(owner) && this.presented && performance.now() < this.inputUntil)
        this.options.openLink?.(url);
    };
    wc.setWindowOpenHandler(({ url }) => {
      openLink(url);
      return { action: "deny" };
    });
    /** 单视频载体不接收普通网页导航或分 P 自动续播 */
    const guardNavigation = (event: Electron.Event, url: string): void => {
      let same = false;
      try {
        same = this.isCurrent(owner) && parseBilibiliSong(url).id === owner.track.id;
      } catch {
        /* 非视频地址不允许进入音频载体 */
      }
      if (!same) {
        event.preventDefault();
        openLink(url);
      }
    };
    wc.on("will-navigate", guardNavigation);
    wc.on("will-redirect", (event, url, _inPlace, isMainFrame) => {
      if (isMainFrame) guardNavigation(event, url);
    });
    wc.on("will-attach-webview", (event) => event.preventDefault());
    wc.on("dom-ready", () => {
      if (this.isCurrent(owner) && wc.getURL() !== "about:blank") this.options.surface?.(view);
      if (this.isCurrent(owner) && owner.wantsPlay) void this.execute("play", owner);
      void this.readPageMetadata(owner, wc);
    });
    wc.on("did-finish-load", () => void this.readPageMetadata(owner, wc));
    wc.on("media-started-playing", () => {
      this.applyMute();
      if (this.owner === owner && !owner.wantsPlay) void this.execute("pause", owner);
    });
    wc.on("render-process-gone", (_event, details) => {
      if (this.owner !== owner) return;
      this.report({
        token,
        state: "error",
        position: owner.event.position,
        duration: owner.event.duration,
        error: details.reason,
      });
    });
    wc.on("did-fail-load", (_event, code, message, _url, isMainFrame) => {
      if (this.owner === owner && isMainFrame && code !== -3)
        this.report({
          token,
          state: "error",
          position: owner.event.position,
          duration: owner.event.duration,
          error: message,
        });
    });
    try {
      await wc.loadURL("about:blank");
      if (!this.isCurrent(owner)) return;
      const loader = new BilikitLoader(
        wc,
        () => {
          if (this.owner !== owner) return;
          this.applyMute();
          if (!this.isCurrent(owner) || !owner.wantsPlay) void this.pauseDocument();
        },
        (input) => {
          if (this.owner === owner) this.report(input);
        },
        () => {
          if (this.owner === owner) this.applyMute();
        },
        (active) => {
          if (this.isCurrent(owner)) this.options.webFullscreen?.(wc, active);
        },
      );
      this.loader = loader;
      await loader.install(
        config.coreEnabled && !this.options.temporaryDisabled(),
        config.noLogin,
        {
          token,
          url: track.bilibili!.url,
          autoPlay: false,
          volume: this.volume,
          speed: this.speed,
        },
      );
      if (!this.isCurrent(owner)) return;
      this.applyMute();
      await wc.loadURL(track.bilibili!.url);
      if (this.isCurrent(owner) && owner.wantsPlay) await this.execute("play", owner);
    } catch (error) {
      if (!this.isCurrent(owner)) return;
      if (
        (error as { code?: string }).code === "ERR_ABORTED" &&
        !wc.isDestroyed() &&
        parseBilibiliSong(wc.getURL()).id === track.id
      )
        return;
      this.report({
        token,
        state: "error",
        position: owner.event.position,
        duration: owner.event.duration,
      });
      throw error;
    }
  }

  /**
   * 公开接口受限时从实际播放文档补齐封面，迟到资料不能覆盖新文档或新课间
   * @param owner - 当前播放任务
   * @param contents - 任务独占的无特权文档
   */
  private async readPageMetadata(owner: SongOwner, contents: WebContents): Promise<void> {
    if (
      !this.options.pageMetadata ||
      !this.isCurrent(owner) ||
      contents.isDestroyed() ||
      contents.getURL() === "about:blank"
    )
      return;
    try {
      if (parseBilibiliSong(contents.getURL()).id !== owner.track.id) return;
      const revision = ++owner.pageRead;
      const track = await this.options.pageMetadata(contents, owner.abort.signal);
      if (
        !this.isCurrent(owner) ||
        this.view?.webContents !== contents ||
        owner.pageRead !== revision ||
        track.id !== owner.track.id ||
        (owner.track.cover && !track.cover) ||
        JSON.stringify(track) === JSON.stringify(owner.track)
      )
        return;
      owner.metadataRevision++;
      owner.track = track;
      this.options.onMetadata?.(track, owner.event.token, owner.abort.signal);
    } catch (error) {
      if (!owner.abort.signal.aborted && !contents.isDestroyed())
        coreLog.warn("后台哔哩Song 页面元数据补齐失败", error);
    }
  }

  /**
   * 仅向当前文档下发有限的媒体命令
   * @param command - 播放意图或数值控制
   * @param owner - 当前操作所属队列项
   * @param value - 毫秒进度、音量或速度
   */
  private async execute(command: string, owner: SongOwner, value = 0): Promise<void> {
    if (!this.isCurrent(owner) || !this.view || this.view.webContents.isDestroyed()) return;
    const token = JSON.stringify(owner.event.token);
    const setup =
      command === "play"
        ? `window.__carbonvSongControl?.('volume',${JSON.stringify(this.volume)},${token});window.__carbonvSongControl?.('speed',${JSON.stringify(this.speed)},${token});`
        : "";
    await this.view.webContents
      .executeJavaScript(
        `${setup}window.__carbonvSongControl?.(${JSON.stringify(command)},${JSON.stringify(value)},${token},${JSON.stringify(owner.seekId ?? "")})`,
        true,
      )
      .catch(() => {});
  }

  /**
   * 控制后台队列项，不依赖任何页面或主窗口状态
   * @param command - 播放、暂停、停止、定位与位置查询
   * @param token - 必须匹配当前队列项
   * @param position - 毫秒位置
   * @param seekId - 定位握手标识
   */
  async control(
    command: "play" | "pause" | "stop" | "seek" | "inspect",
    token: string,
    position?: number,
    seekId?: string,
  ): Promise<{ seekId?: string; seekOrder?: number } | void> {
    if (!["play", "pause", "stop", "seek", "inspect"].includes(command))
      throw new Error("无效网页播放操作");
    const owner = this.owner;
    if (!owner || owner.event.token !== token) return;
    if (command === "stop") {
      this.stop(token);
      return;
    }
    if (["ended", "error", "stopped"].includes(owner.event.state)) return;
    if (!this.isCurrent(owner)) throw new Error("校园播放已锁定");
    if (command === "seek") {
      if (!Number.isFinite(position) || position! < 0) throw new Error("进度无效");
      if (seekId !== undefined && (typeof seekId !== "string" || !seekId || seekId.length > 64))
        throw new Error("定位请求无效");
      owner.seekId = seekId ?? randomUUID();
      owner.seekOrder++;
    }
    if (command === "inspect" && seekId !== owner.seekId) return;
    if (command === "play" || command === "pause") {
      this.inputUntil = 0;
      owner.wantsPlay = command === "play";
    }
    this.applyMute();
    const result = { seekId: owner.seekId, seekOrder: owner.seekOrder };
    await this.execute(command, owner, position ?? 0);
    return result;
  }

  /**
   * 同步静音、作废任务和销毁后台文档，空状态也释放残留资源
   * @param token - 指定时仅停止匹配的队列项
   */
  stop(token?: string): void {
    const owner = this.owner;
    if (token !== undefined && owner?.event.token !== token) return;
    this.owner = null;
    owner?.abort.abort();
    this.releaseView();
    if (owner) this.options.emit({ ...owner.event, state: "stopped", position: 0 });
  }

  /**
   * 音量与原生底栏共享实际增益，暂停时修改不会恢复播放
   * @param volume - 0 至 1 的实际增益
   */
  setVolume(volume: number): void {
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) return;
    this.volume = volume;
    this.applyMute();
    if (this.owner) void this.execute("volume", this.owner, volume);
  }

  /**
   * 转发播放器速度设置，不改变播放意图
   * @param speed - 播放速度
   */
  setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) return;
    this.speed = speed;
    if (this.owner) void this.execute("speed", this.owner, speed);
  }

  /** 普通设置更新续接仍存活的播放代次，截止已销毁的任务绝不恢复 */
  reconcileSchoolState(): void {
    const owner = this.owner;
    if (!owner || owner.abort.signal.aborted) return;
    if (!this.options.allowed()) {
      this.stop(owner.event.token);
      return;
    }
    owner.generation = this.options.generation();
    this.applyMute();
  }

  /** 音效参数热更新仍受保护注册与校园闸门控制 */
  async updateAudioEffects(): Promise<void> {
    this.applyMute();
    await this.loader?.updateAudioEffects();
    this.applyMute();
  }
}
