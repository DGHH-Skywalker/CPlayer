import { describe, expect, it } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { mount } from "@vue/test-utils";
import PluginSettingsForm from "./PluginSettingsForm.vue";
const Slider = defineComponent({
  props: { modelValue: Number },
  emits: ["change", "update:modelValue", "dragCancel"],
  /** 保留滑块事件边界，校验父表单的预览与持久化提交 */
  setup() {
    return () => h("div");
  },
});
/** 使用实际插件参数约束挂载配置表单 */
const render = () =>
  mount(PluginSettingsForm, {
    props: {
      schema: [
        {
          key: "dynamicStrength",
          type: "slider",
          label: "动态强度",
          default: 50,
          min: 0,
          max: 100,
        },
        { key: "ceilingDb", type: "slider", label: "输出上限", default: -12, min: -30, max: -3 },
      ],
      values: { dynamicStrength: 50, ceilingDb: -12 },
    },
    global: { stubs: { SSlider: Slider } },
  });
describe("插件滑块提交", () => {
  it("拖动只预览，最终值事件提交一次并兼容刻度点击", async () => {
    const wrapper = render();
    const slider = wrapper.findAllComponents(Slider)[0];
    slider.vm.$emit("change", 100);
    await nextTick();
    expect(wrapper.get('[data-plugin-setting="dynamicStrength"]').text()).toContain("100");
    expect(wrapper.emitted("change")).toBeUndefined();
    slider.vm.$emit("update:modelValue", 100);
    expect(wrapper.emitted("change")).toEqual([["dynamicStrength", 100]]);
    wrapper.unmount();
  });
  it("取消拖动恢复已保存值且不发送修改", async () => {
    const wrapper = render();
    const slider = wrapper.findAllComponents(Slider)[0];
    slider.vm.$emit("change", 99);
    slider.vm.$emit("dragCancel");
    await nextTick();
    expect(wrapper.findAllComponents(Slider)[0].props("modelValue")).toBe(50);
    expect(wrapper.emitted("change")).toBeUndefined();
    wrapper.unmount();
  });
  it("键盘可以直达强度两端与分贝边界", async () => {
    const wrapper = render();
    await wrapper
      .get('[data-plugin-setting="dynamicStrength"] [role="slider"]')
      .trigger("keydown", { key: "End" });
    await wrapper
      .get('[data-plugin-setting="ceilingDb"] [role="slider"]')
      .trigger("keydown", { key: "Home" });
    expect(wrapper.emitted("change")).toEqual([
      ["dynamicStrength", 100],
      ["ceilingDb", -30],
    ]);
    wrapper.unmount();
  });
});
