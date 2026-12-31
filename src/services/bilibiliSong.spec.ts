import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSchoolConfig } from "@shared/school/schedule";
import { createBilibiliSong, parseBilibiliSong } from "@shared/bilibiliSong";

const mocks = vi.hoisted(() => ({
  next: vi.fn(),
  volume: vi.fn(),
  speed: vi.fn(),
  playerStop: vi.fn(),
  control: vi.fn(),
  play: vi.fn(),
  stop: vi.fn(),
  navigate: vi.fn(),
  status: {
    currentTrack: null as unknown,
    state: "stopped",
    trackLoading: false,
    position: 0,
    duration: 0,
    playIndex: 0,
    isPlayerExpanded: true,
  },
  media: { track: null as unknown },
  school: { value: { generation: 0, config: {} as typeof defaultSchoolConfig } },
  allowed: true,
}));
vi.mock("./bilibiliSongMetadata", () => ({ applyBilibiliSongMetadata: vi.fn() }));
vi.mock("@/core/player", () => ({
  nextTrack: mocks.next,
  stop: mocks.playerStop,
  setVolume: mocks.volume,
  setSpeed: mocks.speed,
}));
vi.mock("@/stores/queue", () => ({ queueLength: { value: 3 }, queue: { value: [] } }));
vi.mock("@/router", () => ({
  default: { push: mocks.navigate, currentRoute: { value: { path: "/bilibili" } } },
}));
vi.mock("@/stores/status", () => ({ useStatusStore: () => mocks.status }));
vi.mock("@/stores/media", () => ({ useMediaStore: () => mocks.media }));
vi.mock("@/stores/school", () => ({
  schoolState: mocks.school,
  canRequestNow: () => mocks.allowed,
}));
vi.mock("@/composables/useToast", () => ({ toast: { error: vi.fn() } }));
import {
  startBilibiliSong,
  stopBilibiliSong,
  handleBilibiliSongEvent,
  controlBilibiliSong,
  isBilibiliSongActive,
  reconcileBilibiliSchoolState,
} from "./bilibiliSong";

const track = createBilibiliSong(
  "https://www.bilibili.com/video/BV1wHWe68Eh3/?p=2&share=abc",
  "测试 MV",
);
beforeEach(async () => {
  await stopBilibiliSong();
  vi.clearAllMocks();
  mocks.allowed = true;
  mocks.status.playIndex = 0;
  mocks.school.value = { generation: 1, config: structuredClone(defaultSchoolConfig) };
  mocks.school.value.config.bilibili.biliSongEnabled = true;
  mocks.status.currentTrack = track;
  mocks.media.track = track;
  mocks.stop.mockResolvedValue({ success: true });
  Object.assign(window, {
    api: {
      player: { stop: mocks.stop },
      bilibili: {
        playSong: mocks.play,
        controlSong: mocks.control,
        onSong: () => () => {},
        onSongMetadata: () => () => {},
      },
    },
  });
});

describe("哔哩Song 网页队列", () => {
  it("规范化分 P 并去除跟踪参数", () => {
    expect(track.id).toBe("bilibili:BV1wHWe68Eh3:p2");
    expect(track.bilibili?.url).toBe("https://www.bilibili.com/video/BV1wHWe68Eh3/?p=2");
    expect(parseBilibiliSong("https://www.bilibili.com/en/video/BV1wHWe68Eh3/?p=2").id).toBe(
      track.id,
    );
    for (const url of [
      "https://bilibili.com.evil/video/BV1wHWe68Eh3/",
      "https://www.bilibili.com@evil.test/video/BV1wHWe68Eh3/",
      "http://www.bilibili.com/video/BV1wHWe68Eh3/",
      "https://www.bilibili.com/video/BV1wHWe68Eh3/?p=-1",
    ])
      expect(() => parseBilibiliSong(url)).toThrow();
  });
  it("仅当前视频的网页操作可以同步音量和倍速", async () => {
    await startBilibiliSong(track, true);
    const token = mocks.play.mock.calls[0]![1];
    const event = {
      token,
      trackId: track.id,
      state: "playing" as const,
      position: 1250,
      duration: 10000,
      volume: 0.35,
      speed: 1.25,
    };
    await handleBilibiliSongEvent({ ...event, token: "old" });
    expect(mocks.volume).not.toHaveBeenCalled();
    expect(mocks.speed).not.toHaveBeenCalled();
    await handleBilibiliSongEvent(event);
    expect(mocks.volume).toHaveBeenCalledWith(0.35);
    expect(mocks.speed).toHaveBeenCalledWith(1.25);
    expect(mocks.status.position).toBe(1250);
  });
  it("自然结束只推进一次，旧结束事件无效", async () => {
    await startBilibiliSong(track, true);
    const token = mocks.play.mock.calls[0]![1];
    const event = {
      token,
      trackId: track.id,
      state: "ended" as const,
      position: 1000,
      duration: 1000,
    };
    await handleBilibiliSongEvent(event);
    await handleBilibiliSongEvent(event);
    expect(mocks.next).toHaveBeenCalledTimes(1);
    expect(mocks.control).toHaveBeenCalledWith("stop", token);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.status.isPlayerExpanded).toBe(false);
    expect(isBilibiliSongActive()).toBe(false);
  });
  it("启动、手动恢复和结束都不干扰用户正在浏览的页面", async () => {
    await startBilibiliSong(track, true);
    await controlBilibiliSong("pause");
    await controlBilibiliSong("play");
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.control).toHaveBeenCalledWith("play", expect.any(String), undefined);
  });
  it("上课作废视频结束的自动切歌", async () => {
    await startBilibiliSong(track, true);
    const token = mocks.play.mock.calls[0]![1];
    mocks.school.value.generation++;
    mocks.allowed = false;
    await handleBilibiliSongEvent({
      token,
      trackId: track.id,
      state: "ended",
      position: 1000,
      duration: 1000,
    });
    expect(mocks.next).not.toHaveBeenCalled();
  });
  it("网页项位于队尾时停止，避免重新播放同一视频", async () => {
    mocks.status.playIndex = 2;
    await startBilibiliSong(track, true);
    const token = mocks.play.mock.calls[0]![1];
    await handleBilibiliSongEvent({
      token,
      trackId: track.id,
      state: "ended",
      position: 1000,
      duration: 1000,
    });
    expect(mocks.playerStop).toHaveBeenCalledOnce();
    expect(mocks.next).not.toHaveBeenCalled();
  });
  it("切换队列项后旧视频不能改变新曲状态", async () => {
    await startBilibiliSong(track, true);
    const old = mocks.play.mock.calls[0]![1];
    await startBilibiliSong(track, false);
    await handleBilibiliSongEvent({
      token: old,
      trackId: track.id,
      state: "ended",
      position: 1000,
      duration: 1000,
    });
    expect(mocks.next).not.toHaveBeenCalled();
    expect(mocks.control).toHaveBeenCalledWith("stop", old);
  });
  it("默认关闭时不能启动网页曲目", async () => {
    mocks.school.value.config.bilibili.biliSongEnabled = false;
    await expect(startBilibiliSong(track, true)).rejects.toThrow("实验性");
  });
  it("原生停止等待期间取消，不再打开旧 MV", async () => {
    let finish!: (value: { success: boolean }) => void;
    mocks.stop.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const starting = startBilibiliSong(track, true);
    await stopBilibiliSong();
    finish({ success: true });
    await starting;
    expect(mocks.play).not.toHaveBeenCalled();
  });
  it("视频结束的停止等待跨越上课边界，不返回播放新音乐", async () => {
    await startBilibiliSong(track, true);
    const token = mocks.play.mock.calls[0]![1];
    let finish!: () => void;
    mocks.control.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const ending = handleBilibiliSongEvent({
      token,
      trackId: track.id,
      state: "ended",
      position: 1000,
      duration: 1000,
    });
    mocks.school.value.generation++;
    mocks.allowed = false;
    finish();
    await ending;
    expect(mocks.next).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalledWith("/");
  });
});

describe("后台歌曲配置代次续接", () => {
  it("允许状态的普通配置更新后原曲仍可暂停恢复", async () => {
    await startBilibiliSong(track, true);
    const token = mocks.play.mock.calls[0]![1];
    mocks.school.value.generation++;
    reconcileBilibiliSchoolState();
    await controlBilibiliSong("pause");
    await controlBilibiliSong("play");
    expect(mocks.control).toHaveBeenCalledWith("pause", token, undefined);
    expect(mocks.control).toHaveBeenCalledWith("play", token, undefined);
  });
  it("锁定时立即移除前端所有者，下一课间不能复用旧token", async () => {
    await startBilibiliSong(track, true);
    const token = mocks.play.mock.calls[0]![1];
    mocks.allowed = false;
    mocks.school.value.generation++;
    reconcileBilibiliSchoolState();
    expect(isBilibiliSongActive()).toBe(false);
    expect(mocks.control).toHaveBeenCalledWith("stop", token);
    mocks.allowed = true;
    mocks.school.value.generation++;
    reconcileBilibiliSchoolState();
    mocks.control.mockClear();
    await controlBilibiliSong("play");
    expect(mocks.control).not.toHaveBeenCalled();
  });
});

it("片尾等待期间的普通配置更新不会遗留失效的finished所有者", async () => {
  await startBilibiliSong(track, true);
  const token = mocks.play.mock.calls[0]![1];
  const gate = Promise.withResolvers<void>();
  mocks.control.mockReturnValueOnce(gate.promise);
  const ending = handleBilibiliSongEvent({
    token,
    trackId: track.id,
    state: "ended",
    position: 1000,
    duration: 1000,
  });
  mocks.school.value.generation++;
  reconcileBilibiliSchoolState();
  gate.resolve();
  await ending;
  expect(isBilibiliSongActive()).toBe(false);
  expect(mocks.next).toHaveBeenCalledOnce();
});
