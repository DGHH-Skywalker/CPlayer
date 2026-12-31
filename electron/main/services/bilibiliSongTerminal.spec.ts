import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BilibiliSongEvent } from "@shared/types/bilibili";
import type { SchoolConfig } from "@shared/types/school";
import { createBilibiliSong } from "@shared/bilibiliSong";

const mocks = vi.hoisted(() => ({
  foreground: false,
  minimized: false,
  cssFullscreen: undefined as ((active: boolean) => void) | undefined,
  throttling: vi.fn(),
  protected: true,
  dynamicsEnabled: true,
  protectionChanged: undefined as ((value: boolean) => void) | undefined,
  allowed: true,
  generation: 1,
  browserConfig: undefined as SchoolConfig["bilibili"] | undefined,
  execute: vi.fn(),
  metadata: vi.fn(),
  pageMetadata: vi.fn(),
  artwork: vi.fn(),
  loadGate: undefined as Promise<void> | undefined,
  main: undefined as { emit(name: string): boolean } | undefined,
  mediaReport: undefined as ((playing: boolean) => void) | undefined,
  send: vi.fn(),
  mute: vi.fn(),
  report: undefined as ((event: unknown) => void) | undefined,
  contents: undefined as
    { emit(name: string, ...args: unknown[]): boolean; url: string; closed: boolean } | undefined,
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class Contents extends EventEmitter {
    url = "about:blank";
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    getURL = () => this.url;
    getTitle = () => "Fixture";
    getUserAgent = () => "Chromium";
    setUserAgent = vi.fn();
    setBackgroundThrottling = mocks.throttling;
    setWindowOpenHandler = vi.fn();
    isLoading = () => false;
    closed = false;
    isDestroyed = () => this.closed;
    reload = vi.fn();
    close = vi.fn(() => {
      this.closed = true;
    });
    executeJavaScript = mocks.execute;
    mainFrame = { framesInSubtree: [{ executeJavaScript: mocks.execute }] };
    setAudioMuted = mocks.mute;
    /** 只记录导航，不创建远程页面 */
    async loadURL(url: string): Promise<void> {
      this.url = url;
      if (url === "about:blank" && mocks.loadGate) await mocks.loadGate;
    }
  }
  return {
    app: { once: vi.fn() },
    clipboard: { writeText: vi.fn() },
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        clearData: vi.fn(),
      }),
    },
    WebContentsView: class {
      webContents = new Contents();
      /** 让测试通过进程退出事件触发真实管理器的错误路径 */
      constructor() {
        mocks.contents = this.webContents;
      }
      setVisible = vi.fn();
      setBounds = vi.fn();
      getBounds = () => ({ x: 0, y: 0, width: 800, height: 500 });
    },
  };
});
vi.mock("@main/window", async () => {
  const { EventEmitter } = await import("node:events");
  const main = Object.assign(new EventEmitter(), {
    isVisible: () => mocks.foreground,
    isMinimized: () => mocks.minimized,
    getContentSize: () => [1000, 800],
    webContents: { getZoomFactor: () => 1 },
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  });
  mocks.main = main;
  return { getMainWindow: () => main };
});
vi.mock("@main/utils/broadcast", () => ({ sendToMain: mocks.send }));
vi.mock("@main/utils/logger", () => ({ coreLog: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("@main/store", async () => {
  const { defaultSchoolConfig } = await import("@shared/school/schedule");
  const config = structuredClone(defaultSchoolConfig);
  config.bilibili.enabled = true;
  config.bilibili.biliSongEnabled = true;
  mocks.browserConfig = config.bilibili;
  return {
    store: {
      get: (path: string) =>
        path
          .split(".")
          .slice(1)
          .reduce((value, key) => value?.[key], config as any),
    },
  };
});
vi.mock("./bilibiliSongMetadata", () => ({
  resolveBilibiliSong: mocks.metadata,
  resolveBilibiliArtworkData: mocks.artwork,
  readBilibiliSongFromPage: mocks.pageMetadata,
  clearBilibiliSongMetadataCache: vi.fn(),
}));
vi.mock("./engine", () => ({ getPlayer: () => ({ getVolume: () => 1, getSpeed: () => 1 }) }));
vi.mock("./audioEffects", async () => ({
  audioEffectEvents: new (await import("node:events")).EventEmitter(),
  effectiveDynamics: () => ({ enabled: mocks.dynamicsEnabled }),
}));
vi.mock("./school", async () => ({
  getSchoolScheduler: () => ({ get: () => ({ generation: mocks.generation }) }),
  schoolEvents: new (await import("node:events")).EventEmitter(),
}));
vi.mock("./schoolPlaybackGate", () => ({ schoolAllowsPlayback: () => mocks.allowed }));
vi.mock("./bilikitLoader", () => ({
  BilikitLoader: class {
    loaded = false;
    version = "fixture";
    /** 注入真实主进程门控所读的文档保护状态 */
    get audioProtected(): boolean {
      return mocks.protected;
    }
    /** 保存管理器的媒体与保护回调 */
    constructor(
      _contents: unknown,
      media: (playing: boolean) => void,
      report: (event: unknown) => void,
      protectionChanged: (value: boolean) => void,
      fullscreen: (active: boolean) => void,
    ) {
      mocks.cssFullscreen = fullscreen;
      mocks.mediaReport = media;
      mocks.report = report;
      mocks.protectionChanged = protectionChanged;
    }
    dispose = vi.fn();
    updateAudioEffects = vi.fn(async () => {});
    install = vi.fn(async () => {
      mocks.protectionChanged?.(mocks.protected);
    });
  },
}));
vi.mock("./mvAudioCoordinator", () => ({
  MvAudioCoordinator: class {
    update = vi.fn(async () => {});
    invalidate = vi.fn();
  },
}));
vi.mock("./bilibiliSongButton", () => ({
  BilibiliSongButton: class {
    view = { getBounds: () => ({ x: 0, y: 0, width: 176, height: 44 }) };
    update = vi.fn();
    dispose = vi.fn();
  },
}));
vi.mock("@main/ipc/player", () => ({ stopPlaybackCompletely: vi.fn() }));
vi.mock("./nowPlaying", () => ({ onPlayStateChange: vi.fn(), onPosition: vi.fn() }));
vi.mock("./media", () => ({ setMetadata: vi.fn(), setPlayState: vi.fn(), setTimeline: vi.fn() }));

/** 只读取真正发给前端的曲目事件，不混入浏览器状态 */
const events = (): BilibiliSongEvent[] =>
  mocks.send.mock.calls
    .filter(([channel]) => channel === "bilibili:song")
    .map(([, value]) => value);
const track = createBilibiliSong("https://www.bilibili.com/video/BV1wHWe68Eh3/", "Fixture");
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.foreground = mocks.minimized = false;
  mocks.protected = true;
  mocks.dynamicsEnabled = true;
  mocks.allowed = true;
  mocks.generation = 1;
  if (mocks.browserConfig)
    Object.assign(mocks.browserConfig, {
      enabled: true,
      biliSongEnabled: true,
      coreEnabled: true,
      noLogin: true,
      audioPolicy: "pause-music",
    });
  mocks.loadGate = undefined;
  mocks.metadata.mockImplementation(async (track) => track);
  mocks.pageMetadata.mockResolvedValue(track);
  mocks.artwork.mockResolvedValue(undefined);
  mocks.execute.mockResolvedValue(undefined);
});

afterEach(async () => {
  (await import("./school")).schoolEvents.removeAllListeners();
  (await import("./audioEffects")).audioEffectEvents.removeAllListeners();
});

describe("网页曲目终态与定位竞争", () => {
  it.each(["ended", "error", "stopped"] as const)(
    "在途定位前的 %s 不能被旧定位标识丢弃",
    async (state) => {
      const browser = await import("./bilibiliBrowser");
      await browser.playBilibiliSong(track, "owner", false);
      const execution = Promise.withResolvers<void>();
      mocks.execute.mockReturnValueOnce(execution.promise);
      const seeking = browser.controlBilibiliSong("seek", "owner", 200, "new-seek");
      mocks.report!({ token: "owner", state, position: 1000, duration: 1000, seekId: "" });
      expect(events().at(-1)).toMatchObject({
        state,
        token: "owner",
        seekId: "new-seek",
        seekOrder: 1,
      });
      expect(mocks.mute).toHaveBeenLastCalledWith(true);
      const transport = (await import("./bilibiliSongTransport")).biliSongTransport;
      if (state === "stopped") expect(transport.current).toBe(null);
      else expect(transport.current?.state).toBe(state);
      const count = events().length;
      mocks.report!({
        token: "owner",
        state: "playing",
        position: 200,
        duration: 1000,
        seekId: "new-seek",
      });
      expect(events()).toHaveLength(count);
      execution.resolve();
      await seeking;
    },
  );
  it("定位尚未确认时网页进程崩溃仍报告错误", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", false);
    const execution = Promise.withResolvers<void>();
    mocks.execute.mockReturnValueOnce(execution.promise);
    const seeking = browser.controlBilibiliSong("seek", "owner", 200, "new-seek");
    mocks.contents!.emit("render-process-gone", {}, { reason: "crashed" });
    expect(events().at(-1)).toMatchObject({ state: "error", seekId: "new-seek" });
    execution.resolve();
    await seeking;
  });
  it("旧曲目终态无效，上课后当前曲目只能停止而不能推进", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", false);
    mocks.send.mockClear();
    mocks.report!({ token: "old-owner", state: "ended", position: 1000, duration: 1000 });
    expect(events()).toHaveLength(0);
    mocks.allowed = false;
    mocks.report!({ token: "owner", state: "ended", position: 1000, duration: 1000 });
    expect(events()).toHaveLength(1);
    expect(events()[0].state).toBe("stopped");
  });
});

describe("CDP 失效时主进程保持音频保护", () => {
  it("未注册保护时新网页和自动播放始终静音并暂停", async () => {
    mocks.protected = false;
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    expect(mocks.mute.mock.calls[0]).toEqual([true]);
    expect(mocks.mute.mock.calls.every(([muted]) => muted === true)).toBe(true);
    mocks.contents!.emit("media-started-playing");
    await vi.waitFor(() =>
      expect(mocks.execute).toHaveBeenCalledWith(expect.stringContaining("v.pause()")),
    );
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
  });
  it("调试器失去连接立即静音，Core 关闭但保护已注册时仍允许音频", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    expect(mocks.mute).toHaveBeenLastCalledWith(false);
    mocks.protected = false;
    mocks.protectionChanged!(false);
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
    mocks.protected = true;
    mocks.protectionChanged!(true);
    expect(mocks.mute).toHaveBeenLastCalledWith(false);
  });
  it("片尾主动静音不能被迟到的保护注册成功回调解除", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", false);
    mocks.report!({ token: "owner", state: "ended", position: 1000, duration: 1000 });
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
    mocks.protectionChanged!(true);
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
  });
  it("用户关闭NoiseLimiter后没有CDP保护仍可使用普通网页音频", async () => {
    mocks.protected = false;
    mocks.dynamicsEnabled = false;
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    expect(mocks.mute).toHaveBeenLastCalledWith(false);
  });
});

describe("后台歌曲和浏览视图生命周期隔离", () => {
  it("普通浏览导航、刷新、hide和主窗口隐藏都不暂停或销毁后台歌曲", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    const background = mocks.contents!;
    const report = mocks.report!;
    report({ token: "owner", state: "playing", position: 250, duration: 10000 });
    await browser.bilibiliCommand("show");
    const normal = mocks.contents!;
    expect(normal).not.toBe(background);
    await browser.bilibiliCommand("navigate", "https://search.bilibili.com/all?keyword=test");
    await browser.bilibiliCommand("reload");
    await browser.bilibiliCommand("hide");
    mocks.main!.emit("hide");
    mocks.main!.emit("minimize");
    await Promise.resolve();
    expect(background.url).toBe(track.bilibili!.url);
    expect(background.closed).toBe(false);
    expect((await import("./bilibiliSongTransport")).biliSongTransport.current).toMatchObject({
      token: "owner",
      state: "playing",
    });
    expect(
      mocks.execute.mock.calls.some(([source]) =>
        source.includes('__carbonvSongControl?.("pause"'),
      ),
    ).toBe(false);
    browser.onSchoolCutoff();
    expect(background.closed).toBe(true);
  });
  it("加载期间显式暂停不能被元数据或页面就绪重新开始", async () => {
    const browser = await import("./bilibiliBrowser");
    const gate = Promise.withResolvers<void>();
    mocks.loadGate = gate.promise;
    const starting = browser.playBilibiliSong(track, "owner", true);
    await vi.waitFor(() => expect(mocks.contents?.url).toBe("about:blank"));
    await browser.controlBilibiliSong("pause", "owner");
    gate.resolve();
    await starting;
    mocks.report!({
      token: "owner",
      state: "paused",
      position: 0,
      duration: 10000,
      reason: "metadata",
    });
    expect(
      mocks.execute.mock.calls.some(([source]) => source.includes('__carbonvSongControl?.("play"')),
    ).toBe(false);
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
  });
  it("加载未完成时上课同步销毁，下一课间的迟到响应不能复用旧载体", async () => {
    const browser = await import("./bilibiliBrowser");
    const gate = Promise.withResolvers<void>();
    mocks.loadGate = gate.promise;
    const starting = browser.playBilibiliSong(track, "owner", true);
    await vi.waitFor(() => expect(mocks.contents?.url).toBe("about:blank"));
    const background = mocks.contents!;
    mocks.allowed = false;
    mocks.generation++;
    browser.onSchoolCutoff();
    expect(background.closed).toBe(true);
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
    mocks.allowed = true;
    gate.resolve();
    await starting;
    expect(background.url).toBe("about:blank");
    expect((await import("./bilibiliSongTransport")).biliSongTransport.current).toBeNull();
  });
  it("旧文档的媒体和保护回调不能暂停或解除新歌曲的控制", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "old", true);
    const oldMedia = mocks.mediaReport!;
    const oldProtection = mocks.protectionChanged!;
    await browser.playBilibiliSong(track, "next", true);
    mocks.execute.mockClear();
    mocks.mute.mockClear();
    oldMedia(false);
    oldProtection(false);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.mute).not.toHaveBeenCalled();
    expect((await import("./bilibiliSongTransport")).biliSongTransport.current?.token).toBe("next");
  });
  it("片尾之后的封面补齐不复活状态，清空前未完成的元数据也不再广播", async () => {
    const browser = await import("./bilibiliBrowser");
    const metadata = Promise.withResolvers<typeof track>();
    mocks.metadata.mockReturnValueOnce(metadata.promise);
    await browser.playBilibiliSong(track, "owner", true);
    await browser.controlBilibiliSong("stop", "owner");
    mocks.send.mockClear();
    metadata.resolve({ ...track, cover: "https://i0.hdslb.com/bfs/archive/late.jpg" });
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("用户暂停后保护注册恢复也保持静音，音量变速不改变播放意图", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    await browser.controlBilibiliSong("pause", "owner");
    const transport = (await import("./bilibiliSongTransport")).biliSongTransport;
    transport.setVolume?.(0.3);
    transport.setSpeed?.(1.25);
    mocks.protectionChanged!(true);
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
    expect(mocks.execute.mock.calls.some(([source]) => source.includes('"volume",0.3'))).toBe(true);
    expect(mocks.execute.mock.calls.some(([source]) => source.includes('"speed",1.25'))).toBe(true);
  });
});

describe("普通设置更新与课间代次", () => {
  it("仍允许播放时续接同一个后台载体，暂停与恢复保持可操作", async () => {
    const browser = await import("./bilibiliBrowser");
    const { schoolEvents } = await import("./school");
    await browser.playBilibiliSong(track, "owner", true);
    const background = mocks.contents!;
    mocks.generation++;
    schoolEvents.emit("configured");
    await browser.controlBilibiliSong("pause", "owner");
    await browser.controlBilibiliSong("play", "owner");
    expect(background.closed).toBe(false);
    expect(
      mocks.execute.mock.calls.some(([code]) => code.includes('__carbonvSongControl?.("play"')),
    ).toBe(true);
  });
  it("截止删除的所有者不会被下节课间的configured重新激活", async () => {
    const browser = await import("./bilibiliBrowser");
    const { schoolEvents } = await import("./school");
    await browser.playBilibiliSong(track, "owner", true);
    const background = mocks.contents!;
    mocks.allowed = false;
    mocks.generation++;
    schoolEvents.emit("cutoff");
    expect(background.closed).toBe(true);
    mocks.allowed = true;
    mocks.generation++;
    schoolEvents.emit("configured");
    await browser.controlBilibiliSong("play", "owner");
    expect((await import("./bilibiliSongTransport")).biliSongTransport.current).toBeNull();
  });
});

describe("后台播放条的静音和停止", () => {
  it("从零音量恢复不能继续保留整页静音", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    const transport = (await import("./bilibiliSongTransport")).biliSongTransport;
    transport.setVolume?.(0);
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
    transport.setVolume?.(0.3);
    expect(mocks.mute).toHaveBeenLastCalledWith(false);
    await browser.controlBilibiliSong("pause", "owner");
    transport.setVolume?.(0.4);
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
  });
  it("停止向前端与主进程发布stopped及零进度", async () => {
    const browser = await import("./bilibiliBrowser");
    const media = await import("./media");
    const nowPlaying = await import("./nowPlaying");
    await browser.playBilibiliSong(track, "owner", true);
    mocks.report!({ token: "owner", state: "playing", position: 5000, duration: 10000 });
    await browser.controlBilibiliSong("stop", "owner");
    expect(events().at(-1)).toMatchObject({ state: "stopped", position: 0 });
    expect(nowPlaying.onPlayStateChange).toHaveBeenLastCalledWith("stopped");
    expect(media.setPlayState).toHaveBeenLastCalledWith({ status: "Paused" });
  });
});

describe("同一视频两次元数据的图片竞争", () => {
  it("初始旧封面晚到不能盖过已补齐的新标题和封面", async () => {
    const first = Promise.withResolvers<Buffer>();
    const second = Promise.withResolvers<Buffer>();
    mocks.artwork.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const updated = {
      ...track,
      title: "新资料",
      cover: "https://i0.hdslb.com/bfs/archive/new.jpg",
    };
    mocks.metadata.mockResolvedValueOnce(updated);
    const browser = await import("./bilibiliBrowser");
    const media = await import("./media");
    await browser.playBilibiliSong(
      { ...track, title: "旧资料", cover: "https://i0.hdslb.com/bfs/archive/old.jpg" },
      "owner",
      true,
    );
    await vi.waitFor(() => expect(mocks.artwork).toHaveBeenCalledTimes(2));
    second.resolve(Buffer.from("new"));
    await Promise.resolve();
    expect(media.setMetadata).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "新资料", coverData: Buffer.from("new") }),
    );
    first.resolve(Buffer.from("old"));
    await Promise.resolve();
    expect(media.setMetadata).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "新资料", coverData: Buffer.from("new") }),
    );
  });
});

it("即使调用方重用token，旧文档的崩溃与媒体报告也不影响新所有者", async () => {
  const browser = await import("./bilibiliBrowser");
  await browser.playBilibiliSong(track, "reused", true);
  const oldContents = mocks.contents!;
  const oldReport = mocks.report!;
  await browser.playBilibiliSong(track, "reused", true);
  const currentContents = mocks.contents!;
  mocks.send.mockClear();
  oldReport({ token: "reused", state: "error", position: 0, duration: 0 });
  oldContents.emit("render-process-gone", {}, { reason: "crashed" });
  expect(currentContents.closed).toBe(false);
  expect(events()).toHaveLength(0);
  expect((await import("./bilibiliSongTransport")).biliSongTransport.current?.state).toBe(
    "loading",
  );
});

describe("显式网页脚本开关", () => {
  it("Core设置变化停止旧脚本，重播才采用新设置，普通配置续接不停止", async () => {
    const browser = await import("./bilibiliBrowser");
    const { schoolEvents } = await import("./school");
    await browser.playBilibiliSong(track, "owner", true);
    const background = mocks.contents!;
    mocks.browserConfig!.coreEnabled = false;
    mocks.generation++;
    schoolEvents.emit("configured");
    expect(background.closed).toBe(true);
    expect((await import("./bilibiliSongTransport")).biliSongTransport.current).toBeNull();
    await browser.controlBilibiliSong("play", "owner");
    expect(background.closed).toBe(true);
    await browser.playBilibiliSong(track, "fresh", true);
    expect(mocks.contents!.closed).toBe(false);
  });
  it("临时关闭Core也作废当前后台脚本，不清除当前队列请求", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    const background = mocks.contents!;
    await browser.bilibiliCommand("disable-core");
    expect(background.closed).toBe(true);
    expect((await import("./bilibiliSongTransport")).biliSongTransport.current).toBeNull();
    expect(events().at(-1)).toMatchObject({ state: "stopped", token: "owner" });
  });
});

describe("重定向新文档的启动意图", () => {
  it("新文档ready在当前允许且用户要播放时重新下发play", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    mocks.execute.mockClear();
    mocks.contents!.emit("dom-ready");
    expect(
      mocks.execute.mock.calls.some(([code]) => code.includes('__carbonvSongControl?.("play"')),
    ).toBe(true);
    await browser.controlBilibiliSong("pause", "owner");
    mocks.execute.mockClear();
    mocks.contents!.emit("dom-ready");
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("上课后旧文档ready不能重新开始", async () => {
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    const old = mocks.contents!;
    browser.onSchoolCutoff();
    mocks.execute.mockClear();
    old.emit("dom-ready");
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});

describe("后台文档元数据回退", () => {
  it("旧队列的接口资料不足时读取真实页面，迟到接口不能移除封面", async () => {
    const api = Promise.withResolvers<typeof track>();
    mocks.metadata.mockReturnValueOnce(api.promise);
    const updated = {
      ...track,
      title: "页面标题",
      cover: "https://i0.hdslb.com/bfs/archive/real.jpg",
    };
    mocks.pageMetadata.mockResolvedValueOnce(updated);
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", true);
    mocks.contents!.emit("dom-ready");
    await vi.waitFor(() =>
      expect(mocks.send).toHaveBeenCalledWith(
        "bilibili:song-metadata",
        expect.objectContaining({ track: updated }),
      ),
    );
    mocks.send.mockClear();
    api.resolve(track);
    await Promise.resolve();
    expect(
      mocks.send.mock.calls.filter(([channel]) => channel === "bilibili:song-metadata"),
    ).toHaveLength(0);
  });
  it("上课作废在途页面资料，即使重用同一个token也不能覆盖新曲目", async () => {
    const page = Promise.withResolvers<typeof track>();
    mocks.pageMetadata.mockReturnValueOnce(page.promise);
    const browser = await import("./bilibiliBrowser");
    await browser.playBilibiliSong(track, "owner", false);
    mocks.contents!.emit("did-finish-load");
    browser.onSchoolCutoff();
    await browser.playBilibiliSong(track, "owner", false);
    mocks.send.mockClear();
    page.resolve({ ...track, title: "迟到的旧标题" });
    await Promise.resolve();
    expect(
      mocks.send.mock.calls.filter(([channel]) => channel === "bilibili:song-metadata"),
    ).toHaveLength(0);
  });
});

describe("前台视频与应用播放条", () => {
  it("普通网页从搜索详情进入后台、最小化和还原时均不发暂停，上课仍强停", async () => {
    mocks.foreground = true;
    const browser = await import("./bilibiliBrowser");
    await browser.bilibiliCommand("show");
    mocks.mediaReport!(true);
    await browser.bilibiliCommand("occlude");
    await browser.bilibiliCommand("hide");
    mocks.minimized = true;
    mocks.main!.emit("minimize");
    mocks.mediaReport!(true);
    expect(mocks.throttling).toHaveBeenLastCalledWith(false);
    expect(browser.getBilibiliState()).toMatchObject({ visible: false, mediaPlaying: true });
    mocks.minimized = false;
    mocks.main!.emit("restore");
    await browser.bilibiliCommand("show");
    expect(mocks.execute).not.toHaveBeenCalled();
    mocks.allowed = false;
    browser.onSchoolCutoff();
    expect(mocks.mute).toHaveBeenLastCalledWith(true);
    expect(mocks.execute).toHaveBeenCalledWith(expect.stringContaining("v.pause()"));
  });

  it("同一视频分 P 复用队列页，其他分 P 保持独立，原生与网页全屏均隐藏按钮", async () => {
    mocks.foreground = true;
    const browser = await import("./bilibiliBrowser");
    await browser.bilibiliCommand("show");
    const normal = mocks.contents!;
    normal.url = track.bilibili!.url + "?p=2";
    await browser.playBilibiliSong(track, "owner", true);
    const song = mocks.contents!;
    song.emit("dom-ready");
    expect(browser.getBilibiliState().songVisible).toBe(false);
    normal.url = track.bilibili!.url + "?share=1";
    normal.emit("did-navigate-in-page", {}, normal.url, true);
    expect(browser.getBilibiliState()).toMatchObject({
      songVisible: true,
      url: track.bilibili!.url,
    });
    expect(browser.getBilibiliState().buttonBounds).not.toBeNull();
    normal.emit("enter-html-full-screen");
    expect(browser.getBilibiliState().buttonBounds).not.toBeNull();
    song.emit("enter-html-full-screen");
    expect(browser.getBilibiliState().buttonBounds).toBeNull();
    song.emit("leave-html-full-screen");
    expect(browser.getBilibiliState().buttonBounds).not.toBeNull();
    mocks.cssFullscreen!(true);
    expect(browser.getBilibiliState().buttonBounds).toBeNull();
    mocks.cssFullscreen!(false);
    expect(browser.getBilibiliState().buttonBounds).not.toBeNull();
    await browser.controlBilibiliSong("stop", "owner");
    expect(browser.getBilibiliState().songAvailable).toBe(false);
  });

  it("网页解除暂停必须存在前台输入，最小化和上课会作废该输入", async () => {
    mocks.foreground = true;
    const browser = await import("./bilibiliBrowser");
    await browser.bilibiliCommand("show");
    await browser.playBilibiliSong(track, "owner", false);
    const song = mocks.contents!;
    song.emit("dom-ready");
    await browser.bilibiliCommand("song-surface", true);
    const resume = {
      token: "owner",
      state: "paused",
      reason: "page-play",
      position: 1000,
      duration: 10000,
    };
    mocks.execute.mockClear();
    mocks.report!(resume);
    expect(mocks.execute).not.toHaveBeenCalled();
    song.emit("before-mouse-event", {}, { type: "mouseDown" });
    mocks.report!(resume);
    expect(mocks.execute).toHaveBeenCalledWith(
      expect.stringContaining('__carbonvSongControl?.("play"'),
      true,
    );
    await browser.controlBilibiliSong("pause", "owner");
    song.emit("before-input-event", {}, { type: "keyDown" });
    mocks.minimized = true;
    mocks.main!.emit("minimize");
    mocks.execute.mockClear();
    mocks.report!(resume);
    expect(mocks.execute).not.toHaveBeenCalled();
    mocks.allowed = false;
    browser.onSchoolCutoff();
    mocks.report!(resume);
    expect(song.closed).toBe(true);
    expect(events().at(-1)?.state).toBe("stopped");
  });
});
