import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { SchoolConfig, SchoolSnapshot } from "@shared/types/school";
import type { Track } from "@shared/types/player";
const state = vi.hoisted(() => ({
  config: undefined as SchoolConfig | undefined,
  receiver: undefined as ((value: SchoolSnapshot) => void) | undefined,
  data: new Map<string, unknown>(),
  nativePlaying: false,
  nativeStop: vi.fn(),
  presentation: vi.fn(),
  rendererStop: vi.fn(),
  status: { playIndex: -1, state: "stopped", position: 0, fmMode: false, heartMode: false },
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { app: new EventEmitter(), powerMonitor: new EventEmitter() };
});
vi.mock("@main/store", () => ({
  store: {
    get: (key: string) =>
      key === "school" ? state.config : key === "schoolRuntime.generation" ? 0 : undefined,
    set: (key: string, value: SchoolConfig) => {
      if (key === "school") state.config = value;
    },
    flushImmediate: vi.fn(),
  },
}));
vi.mock("@main/utils/logger", () => ({ coreLog: { info: vi.fn(), error: vi.fn() } }));
vi.mock("@main/utils/broadcast", () => ({
  sendToMain: (_channel: string, snapshot: SchoolSnapshot) =>
    state.receiver?.(structuredClone(snapshot)),
}));
vi.mock("@main/ipc/player", () => ({
  stopPlaybackCompletely: state.nativeStop,
  clearSchoolPresentation: state.presentation,
}));
vi.mock("@/core/player", () => ({
  stop: state.rendererStop,
  resetPlaybackPresentation: () => {
    state.status.playIndex = -1;
    state.status.state = "stopped";
    state.status.position = 0;
  },
}));
vi.mock("@/stores/status", () => ({ useStatusStore: () => state.status }));
vi.mock("@/stores/media", () => ({ useMediaStore: () => ({ clear: vi.fn() }) }));
vi.mock("@/composables/useToast", () => ({ toast: { info: vi.fn() } }));
vi.mock("localforage", () => ({
  default: {
    createInstance: () => ({
      getItem: async (key: string) => state.data.get(key),
      setItem: async (key: string, value: unknown) => {
        state.data.set(key, structuredClone(value));
      },
    }),
  },
}));

/** 使用上海绝对时刻，运行机器的本地时区不参与验收 */
const at = (time: string): number => Date.parse(`2026-11-26T${time}+08:00`);
/** 真实主进程服务、最终闸门、前端订阅与持久化队列之间的连线 */
const setup = async () => {
  const school = await import("./school");
  const electron = await import("electron");
  school.initSchool();
  const scheduler = school.getSchoolScheduler();
  Object.assign(window, {
    api: {
      school: {
        get: async () => scheduler.get(),
        acknowledge: async (id: string) => scheduler.acknowledge(id),
        onState: (receiver: (value: SchoolSnapshot) => void) => {
          state.receiver = receiver;
          return () => {
            state.receiver = undefined;
          };
        },
      },
    },
  });
  const bridgePath = "@/services/schoolScheduleBridge";
  await (await import(/* @vite-ignore */ bridgePath)).initSchoolBridge();
  const queuePath = "@/stores/queue";
  const queue = await import(/* @vite-ignore */ queuePath);
  const gate = await import("./schoolPlaybackGate");
  return { school, scheduler, queue, gate, power: electron.powerMonitor, app: electron.app };
};
/** 创建不依赖音乐平台的轻量曲目 */
const track = (id: string): Track => ({
  id,
  title: id,
  source: "local",
  artists: [],
  duration: 1000,
});
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(at("09:59:59"));
  state.receiver = undefined;
  state.data.clear();
  state.status.playIndex = -1;
  state.status.state = "stopped";
  const { defaultSchoolConfig } = await import("@shared/school/schedule");
  state.config = {
    ...structuredClone(defaultSchoolConfig),
    enabled: false,
    scheduleEnabled: true,
    breaks: [
      {
        id: "break",
        name: "课间",
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        startTime: "09:40",
        endTime: "10:00",
        enabled: true,
        autoPlayFirstRequest: true,
      },
    ],
  };
  state.nativeStop.mockImplementation(() => {
    state.nativePlaying = false;
    return { success: true };
  });
  state.rendererStop.mockImplementation(async () => {
    state.nativePlaying = false;
  });
});
afterEach(async () => {
  const { app, powerMonitor } = await import("electron");
  app.emit("before-quit");
  app.removeAllListeners();
  powerMonitor.removeAllListeners();
  vi.useRealTimers();
});

describe("自动调度实际服务到队列的集成", () => {
  it("普通首页开启调度后，上课精确边界停止音频、广播网页截止、清队列并拒绝迟到入口", async () => {
    const { school, scheduler, queue, gate } = await setup();
    expect(scheduler.get().phase).toBe("BREAK");
    expect(gate.schoolAllowsPlayback()).toBe(true);
    queue.setQueue([track("a"), track("b")]);
    queue.shuffleQueue(0);
    await queue.flushQueueWrites();
    state.nativePlaying = true;
    state.status.playIndex = 0;
    state.status.state = "playing";
    const videoCutoff = vi.fn();
    school.schoolEvents.on("cutoff", videoCutoff);
    state.nativeStop.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.nativePlaying).toBe(false);
    expect(state.nativeStop).toHaveBeenCalledOnce();
    expect(videoCutoff).toHaveBeenCalledOnce();
    expect(scheduler.get().phase).toBe("CLASS");
    expect(gate.schoolAllowsPlayback()).toBe(false);
    expect(() => gate.assertSchoolPlayback()).toThrow("上课中");
    expect(state.status.playIndex).toBe(-1);
    expect(queue.queue.value).toEqual([]);
    expect(queue.originalQueue.value).toBeNull();
    expect(state.data.get("playList")).toEqual([]);
    expect(state.data.get("originalPlayList")).toBeNull();
    queue.insertToQueue(track("late"), 0);
    await queue.restoreQueue();
    expect(queue.queue.value).toEqual([]);
  });
  it("休眠越过上课时间后，真实powerMonitor.resume触发清理，不依赖前台窗口", async () => {
    const { scheduler, queue, power, gate } = await setup();
    queue.setQueue([track("sleep")]);
    await queue.flushQueueWrites();
    state.nativePlaying = true;
    state.nativeStop.mockClear();
    vi.setSystemTime(at("10:05:00"));
    power.emit("resume");
    expect(state.nativePlaying).toBe(false);
    expect(gate.schoolAllowsPlayback()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.queue.value).toEqual([]);
    expect(scheduler.get().phase).toBe("CLASS");
    expect(state.nativeStop).toHaveBeenCalledOnce();
  });
  it("系统曲目信息清理失败不能截断独立网页的截止事件", async () => {
    const { school, gate } = await setup();
    const videoCutoff = vi.fn();
    school.schoolEvents.on("cutoff", videoCutoff);
    state.presentation.mockImplementationOnce(() => {
      throw new Error("presentation unavailable");
    });
    state.nativePlaying = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.nativePlaying).toBe(false);
    expect(videoCutoff).toHaveBeenCalledOnce();
    expect(gate.schoolAllowsPlayback()).toBe(false);
  });
});
