import { describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import type { SchoolSnapshot } from "@shared/types/school";
import { defaultSchoolConfig } from "@shared/school/schedule";
const cleanup = vi.hoisted(() => vi.fn());
vi.mock("./requestPlayback", () => ({ stopAndClearForClass: cleanup }));
import { schoolState } from "@/stores/school";
import { initSchoolBridge } from "./schoolScheduleBridge";

it("已确认的重复结束事件不清除下一课间的新队列", async () => {
  const ended: SchoolSnapshot = {
    config: { ...defaultSchoolConfig, enabled: true, scheduleEnabled: true },
    phase: "CLASS",
    generation: 10,
    activeId: null,
    activeName: null,
    endAt: null,
    nextStartAt: null,
    nextEndAt: null,
    pendingClear: "ended",
    lastCleared: null,
  };
  let receive!: (state: SchoolSnapshot) => void;
  cleanup.mockImplementation(async () => {
    schoolState.value = { ...ended, pendingClear: null, lastCleared: "ended" };
  });
  Object.assign(window, {
    api: {
      school: {
        get: async () => ended,
        onState: (callback: typeof receive) => {
          receive = callback;
          return () => {};
        },
      },
    },
  });
  await initSchoolBridge();
  expect(cleanup).toHaveBeenCalledOnce();
  receive({
    ...ended,
    phase: "BREAK",
    activeId: "next",
    endAt: Date.now() + 60000,
    pendingClear: null,
    lastCleared: "ended",
  });
  receive(ended);
  await flushPromises();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(schoolState.value.phase).toBe("BREAK");
});

describe("调度快照代次", () => {
  it("旧代次快照不能覆盖当前锁定", async () => {
    schoolState.value = {
      ...schoolState.value,
      generation: 20,
      pendingClear: "new",
      phase: "CLASS",
    };
    let receive!: (state: SchoolSnapshot) => void;
    Object.assign(window, {
      api: {
        school: {
          get: async () => schoolState.value,
          onState: (callback: typeof receive) => {
            receive = callback;
            return () => {};
          },
        },
      },
    });
    cleanup.mockImplementation(async () => {});
    await initSchoolBridge();
    receive({ ...schoolState.value, generation: 1, phase: "BREAK", pendingClear: null });
    expect(schoolState.value.generation).toBe(20);
    expect(schoolState.value.phase).toBe("CLASS");
  });
});

it("清理中收到新截止事件串行合并，同一事件重复投递只清一次", async () => {
  const base: SchoolSnapshot = {
    ...schoolState.value,
    config: { ...defaultSchoolConfig, enabled: false, scheduleEnabled: true },
    phase: "CLASS",
    generation: 100,
    pendingClear: "first",
    lastCleared: null,
  };
  schoolState.value = { ...base, generation: 99, pendingClear: null };
  let receive!: (state: SchoolSnapshot) => void;
  let firstDone!: () => void;
  let secondDone!: () => void;
  cleanup.mockClear();
  cleanup.mockImplementation(
    (id: string) =>
      new Promise<void>((done) => {
        const finish = () => {
          if (schoolState.value.pendingClear === id)
            schoolState.value = { ...schoolState.value, pendingClear: null, lastCleared: id };
          done();
        };
        if (id === "first") firstDone = finish;
        else secondDone = finish;
      }),
  );
  Object.assign(window, {
    api: {
      school: {
        get: async () => base,
        onState: (callback: typeof receive) => {
          receive = callback;
          return () => {};
        },
      },
    },
  });
  const initialization = initSchoolBridge();
  await flushPromises();
  const newer = { ...base, generation: 101, pendingClear: "second" };
  receive(newer);
  receive(newer);
  expect(schoolState.value.generation).toBe(101);
  expect(cleanup).toHaveBeenCalledTimes(1);
  firstDone();
  await flushPromises();
  expect(cleanup.mock.calls.map(([id]) => id)).toEqual(["first", "second"]);
  let initialized = false;
  void initialization.then(() => {
    initialized = true;
  });
  await flushPromises();
  expect(initialized).toBe(false);
  secondDone();
  await initialization;
  await flushPromises();
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(schoolState.value.lastCleared).toBe("second");
});
