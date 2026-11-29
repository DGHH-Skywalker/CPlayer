import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { defaultSchoolConfig } from "@shared/school/schedule";
import type { SchoolSnapshot } from "@shared/types/school";
import SchoolControlCenter from "./SchoolControlCenter.vue";
const mocks = vi.hoisted(() => ({
  state: { value: null as unknown as SchoolSnapshot },
  configure: vi.fn(),
  import: vi.fn(),
  status: vi.fn(),
  browser: vi.fn(),
  clear: vi.fn(),
}));
vi.mock("@/stores/school", () => ({ schoolState: mocks.state }));
vi.mock("@/services/requestPlayback", () => ({ stopAndClearForClass: mocks.clear }));
const Button = {
  props: ["disabled", "loading"],
  template: '<button :disabled="disabled||loading"><slot/></button>',
};
const Switch = {
  props: ["modelValue"],
  emits: ["update:modelValue"],
  template:
    '<button role="switch" :aria-checked="modelValue" @click="$emit(\'update:modelValue\',!modelValue)" />',
};
const stubs = {
  SButton: Button,
  SSwitch: Switch,
  SSelect: true,
  SCard: {
    props: ["title"],
    template:
      '<section><h3>{{title}}</h3><slot name="header-extra"/><slot/><slot name="footer"/></section>',
  },
  STag: { template: "<span><slot/></span>" },
  SDialog: {
    props: ["open", "title"],
    emits: ["update:open"],
    template:
      '<div v-if="open" role="dialog"><h3>{{title}}</h3><slot/><slot name="footer" :close="()=> $emit(\'update:open\',false)"/></div>',
  },
  BreakStatus: true,
  BreakScheduleEditor: {
    props: ["modelValue"],
    template: '<div data-schedule-editor>{{modelValue.breaks.map(b=>b.name).join(",")}}</div>',
  },
};
/** 通过真实设置页面操作，仅替换控件和主进程边界 */
const render = () => mount(SchoolControlCenter, { global: { stubs } });
/**
 * 选择可见的应用操作按钮
 * @param wrapper - 当前控制中心实例
 * @param text - 操作按钮文案
 */
const click = async (wrapper: ReturnType<typeof render>, text: string) => {
  await wrapper
    .findAll("button")
    .find((button) => button.text() === text)!
    .trigger("click");
  await flushPromises();
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  const config = structuredClone(defaultSchoolConfig);
  config.breaks = [
    {
      id: "kept",
      name: "原有作息",
      weekdays: [1],
      startTime: "10:00",
      endTime: "10:10",
      enabled: true,
      autoPlayFirstRequest: true,
    },
  ];
  mocks.state.value = {
    config,
    phase: "DISABLED",
    generation: 1,
    activeId: null,
    activeName: null,
    endAt: null,
    nextStartAt: null,
    nextEndAt: null,
    pendingClear: null,
    lastCleared: null,
  };
  mocks.configure.mockImplementation(async (config) => ({
    ...mocks.state.value,
    config: structuredClone(config),
    generation: 2,
  }));
  mocks.status.mockResolvedValue({
    readOnly: false,
    error: null,
    path: "settings.json",
    backups: [],
  });
  mocks.browser.mockResolvedValue({
    coreVersion: "fixture",
    coreLoaded: false,
    temporaryDisabled: false,
    url: "https://search.bilibili.com/",
    visible: false,
  });
  Object.assign(window, {
    api: {
      school: { configure: mocks.configure, endBreak: vi.fn() },
      config: {
        importFromFile: mocks.import,
        persistenceStatus: mocks.status,
        exportToFile: vi.fn().mockResolvedValue({ ok: true }),
      },
      bilibili: { command: mocks.browser },
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
});
describe("校园控制中心配置保护", () => {
  it("导入无效JSON保留已配置课间，不提交空表", async () => {
    mocks.import.mockResolvedValue({ ok: true, data: { bad: true } });
    const wrapper = render();
    await flushPromises();
    await click(wrapper, "导入 JSON");
    expect(wrapper.get("[data-schedule-editor]").text()).toContain("原有作息");
    expect(mocks.configure).not.toHaveBeenCalled();
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    wrapper.unmount();
  });
  it("仅导入全局备份中的school，不调用整盘替换", async () => {
    const config = structuredClone(mocks.state.value.config);
    config.breaks[0].name = "导入课间";
    mocks.import.mockResolvedValue({ ok: true, data: { school: config, other: "保留其他设置" } });
    const wrapper = render();
    await flushPromises();
    await click(wrapper, "导入 JSON");
    expect(mocks.configure).toHaveBeenCalledExactlyOnceWith(config);
    expect(wrapper.get("[data-schedule-editor]").text()).toContain("导入课间");
    wrapper.unmount();
  });
  it("只读恢复须确认，取消保留编辑稿，确认只发送专用恢复参数", async () => {
    mocks.status.mockResolvedValue({
      readOnly: true,
      error: "配置损坏，已保护",
      path: "settings.json",
      backups: ["settings.raw.bak"],
    });
    const config = structuredClone(mocks.state.value.config);
    config.breaks[0].name = "备份课间";
    mocks.import.mockResolvedValue({ ok: true, data: config });
    const wrapper = render();
    await flushPromises();
    await click(wrapper, "导入课间配置以恢复");
    expect(wrapper.get('[role="dialog"]').text()).toContain("恢复课间配置");
    expect(wrapper.get("[data-schedule-editor]").text()).toContain("原有作息");
    expect(mocks.configure).not.toHaveBeenCalled();
    await click(wrapper, "取消");
    expect(wrapper.get("[data-schedule-editor]").text()).toContain("原有作息");
    await click(wrapper, "导入课间配置以恢复");
    await click(wrapper, "备份并恢复");
    expect(mocks.configure).toHaveBeenCalledExactlyOnceWith(config, { recovery: true });
    expect(wrapper.get("[data-schedule-editor]").text()).toContain("备份课间");
    wrapper.unmount();
  });
  it("自动调度不依赖点歌模式，空表明确显示锁定提醒", async () => {
    mocks.state.value.config.breaks = [];
    mocks.state.value.config.enabled = false;
    const wrapper = render();
    await flushPromises();
    await wrapper.get('[aria-label="自动调度"]').trigger("click");
    expect(wrapper.text()).toContain("没有启用的课间，当前将保持上课锁定");
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.configure.mock.calls[0][0]).toMatchObject({
      enabled: false,
      scheduleEnabled: true,
    });
    wrapper.unmount();
  });
});
