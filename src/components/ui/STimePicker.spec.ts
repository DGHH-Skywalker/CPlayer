import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { mount } from "@vue/test-utils";
import STimePicker from "./STimePicker.vue";
import SDatePicker from "./SDatePicker.vue";
import SInput from "./SInput.vue";

const Popover = defineComponent({
  props: { open: Boolean },
  emits: ["update:open"],
  /** 保留触发器和按需内容，隔离测试环境中的原生弹层布局 */
  setup(props, { slots, emit }) {
    return () =>
      h("div", [
        h(
          "div",
          { class: "test-trigger", onClick: () => emit("update:open", !props.open) },
          slots.trigger?.(),
        ),
        props.open ? h("div", { class: "test-popup" }, slots.default?.()) : null,
      ]);
  },
});
const Button = defineComponent({
  props: { disabled: Boolean },
  /** 用真实按钮保留点击、焦点和键盘事件，不模拟时间选择业务 */
  setup(props, { slots }) {
    return () => h("button", { disabled: props.disabled }, slots.default?.());
  },
});
/** 挂载项目输入组件与轻量弹层宿主 */
const render = (modelValue = "") =>
  mount(STimePicker, {
    props: { modelValue, label: "开始时间" },
    global: {
      components: { SPopover: Popover, SInput, SButton: Button },
      stubs: { IconLucideClock3: true },
    },
  });
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
describe("应用时间与日期选择器", () => {
  it("空值打开和取消不填入任何系统时间，选择任意分钟后明确确认", async () => {
    const wrapper = render();
    await wrapper.get(".test-trigger").trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    const lists = wrapper.findAll('[role="listbox"]');
    expect(lists[1].findAll("button")).toHaveLength(60);
    await lists[0].get('[data-time-option="8"]').trigger("click");
    await lists[1].get('[data-time-option="37"]').trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "确定")!
      .trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([["08:37"]]);
    wrapper.unmount();
  });
  it("粘贴短小时格式规范化，取消编辑保留已保存时间", async () => {
    const wrapper = render("09:12");
    await wrapper.get(".test-trigger").trigger("click");
    await wrapper.get(".test-popup input").setValue("8:05");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "取消")!
      .trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper.get(".test-trigger").trigger("click");
    expect((wrapper.get(".test-popup input").element as HTMLInputElement).value).toBe("09:12");
    await wrapper.get(".test-popup input").setValue("8:05");
    await wrapper.get(".test-popup input").trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("update:modelValue")).toEqual([["08:05"]]);
    wrapper.unmount();
  });
  it("非法输入不能保存，列支持键盘与逐分钟滚轮选择", async () => {
    const wrapper = render("08:05");
    await wrapper.get(".test-trigger").trigger("click");
    await wrapper.get(".test-popup input").setValue("25:70");
    expect(
      wrapper
        .findAll("button")
        .find((button) => button.text() === "确定")!
        .attributes("disabled"),
    ).toBeDefined();
    await wrapper.get(".test-popup input").setValue("08:05");
    const lists = wrapper.findAll('[role="listbox"]');
    await lists[0].get('[data-time-option="8"]').trigger("keydown", { key: "ArrowDown" });
    await lists[1].trigger("wheel", { deltaY: 30 });
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "确定")!
      .trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([["09:06"]]);
    wrapper.unmount();
  });
  it("日期日历保持空选择，上海今天跨UTC日期且拒绝不存在的日期", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-26T17:30:00Z"));
    const wrapper = mount(SDatePicker, {
      global: {
        components: { SPopover: Popover, SInput, SButton: Button },
        stubs: {
          IconLucideCalendarDays: true,
          IconLucideChevronLeft: true,
          IconLucideChevronRight: true,
        },
      },
    });
    await wrapper.get(".test-trigger").trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "今天")!
      .trigger("click");
    expect((wrapper.get(".test-popup input").element as HTMLInputElement).value).toBe("2026-11-27");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper.get(".test-popup input").setValue("2026-02-30");
    expect(
      wrapper
        .findAll("button")
        .find((button) => button.text() === "确定")!
        .attributes("disabled"),
    ).toBeDefined();
    await wrapper.get(".test-popup input").setValue("2026-02-28");
    expect(wrapper.get(".test-popup").text()).toContain("2026 年 2 月");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "确定")!
      .trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([["2026-02-28"]]);
    wrapper.unmount();
  });
});
