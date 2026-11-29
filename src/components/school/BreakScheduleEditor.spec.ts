import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { reactive } from "vue";
import { defaultSchoolConfig } from "@shared/school/schedule";
import BreakScheduleEditor from "./BreakScheduleEditor.vue";

const Button = { props: ["disabled"], template: '<button :disabled="disabled"><slot/></button>' };
const Input = {
  props: ["modelValue", "label", "placeholder"],
  emits: ["update:modelValue"],
  template:
    '<input :aria-label="label || placeholder" :value="modelValue" @input="$emit(\'update:modelValue\',$event.target.value)" />',
};
const Tabs = {
  props: ["modelValue", "tabs"],
  emits: ["update:modelValue"],
  template:
    '<div><button v-for="tab in tabs" :key="tab.key" @click="$emit(\'update:modelValue\',tab.key)">{{tab.label}}</button></div>',
};
const Checkbox = {
  props: ["checked", "disabled"],
  emits: ["update:checked"],
  template:
    '<button :disabled="disabled" role="checkbox" :aria-checked="checked" @click="$emit(\'update:checked\',!checked)"><slot/></button>',
};
/** 只替换公共控件壳，验证时间表真实增删、校验与复制流程 */
const render = () => {
  const config = reactive(structuredClone(defaultSchoolConfig));
  config.breaks = [
    {
      id: "original",
      name: "已有课间",
      weekdays: [1],
      startTime: "10:00",
      endTime: "10:10",
      enabled: true,
      autoPlayFirstRequest: true,
    },
  ];
  const wrapper = mount(BreakScheduleEditor, {
    props: { modelValue: config },
    global: {
      stubs: {
        SButton: Button,
        SInput: Input,
        STimePicker: Input,
        SDatePicker: Input,
        STabs: Tabs,
        SCheckbox: Checkbox,
        SSwitch: true,
        STag: { template: "<span><slot/></span>" },
        SDialog: {
          props: ["open"],
          template: '<div v-if="open"><slot/><slot name="footer" :close="()=>{}"/></div>',
        },
      },
    },
  });
  return { config, wrapper };
};
/**
 * 点击文本匹配的项目操作按钮
 * @param wrapper - 当前编辑器实例
 * @param text - 操作按钮文案
 */
const click = async (wrapper: ReturnType<typeof render>["wrapper"], text: string) => {
  await wrapper
    .findAll("button")
    .find((button) => button.text() === text)!
    .trigger("click");
};
describe("课间编辑列表", () => {
  it("增加空课间不改写已有作息，起止值由时间控件明确更新", async () => {
    const { config, wrapper } = render();
    await click(wrapper, "添加课间");
    expect(config.breaks[0]).toMatchObject({
      id: "original",
      startTime: "10:00",
      endTime: "10:10",
    });
    expect(config.breaks[1]).toMatchObject({ startTime: "", endTime: "" });
    expect(wrapper.text()).toContain("请选择不同的开始与结束时间");
    const added = wrapper.get(`[data-break-id="${config.breaks[1].id}"]`);
    await added.get('[aria-label="开始时间"]').setValue("11:07");
    await added.get('[aria-label="结束时间"]').setValue("11:19");
    expect(config.breaks[1]).toMatchObject({ startTime: "11:07", endTime: "11:19" });
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(0);
    wrapper.unmount();
  });
  it("时间重叠在列表即时提示，跨午夜明确显示次日", async () => {
    const { config, wrapper } = render();
    await click(wrapper, "添加课间");
    const added = wrapper.get(`[data-break-id="${config.breaks[1].id}"]`);
    await added.get('[aria-label="开始时间"]').setValue("10:05");
    await added.get('[aria-label="结束时间"]').setValue("10:15");
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(2);
    expect(wrapper.text()).toContain("重叠");
    await added.get('[aria-label="开始时间"]').setValue("23:55");
    await added.get('[aria-label="结束时间"]').setValue("00:07");
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(0);
    expect(wrapper.text()).toContain("次日结束");
    wrapper.unmount();
  });
  it("编辑单个星期拆分历史共享课间，其余星期起止和开关保持原样", async () => {
    const { config, wrapper } = render();
    config.breaks[0].weekdays = [1, 2, 3, 4, 5];
    await wrapper.vm.$nextTick();
    const shared = structuredClone({
      ...config.breaks[0],
      weekdays: [...config.breaks[0].weekdays],
    });
    await wrapper.get('[aria-label="开始时间"]').setValue("10:02");
    const monday = config.breaks.find((row) => row.weekdays.includes(1))!;
    const remaining = config.breaks.find((row) => row.id === shared.id)!;
    expect(monday).toMatchObject({ startTime: "10:02", endTime: "10:10", weekdays: [1] });
    expect(monday.id).not.toBe(shared.id);
    expect(remaining).toEqual({ ...shared, weekdays: [2, 3, 4, 5] });
    expect(config.breaks.filter((row) => row.weekdays.includes(2))).toHaveLength(1);
    wrapper.unmount();
  });

  it("复制覆盖需要应用内确认，取消前不修改目标星期", async () => {
    const { config, wrapper } = render();
    config.breaks.push({
      id: "tuesday",
      name: "周二旧课间",
      weekdays: [2],
      startTime: "09:00",
      endTime: "09:10",
      enabled: true,
      autoPlayFirstRequest: false,
    });
    await click(wrapper, "复制到其他星期");
    const target = wrapper.findAll('[role="checkbox"]').find((button) => button.text() === "周二")!;
    await target.trigger("click");
    expect(config.breaks.find((row) => row.id === "tuesday")).toBeDefined();
    await click(wrapper, "确认复制");
    expect(config.breaks.find((row) => row.id === "tuesday")).toBeUndefined();
    expect(config.breaks.filter((row) => row.weekdays.includes(2))).toMatchObject([
      { name: "已有课间", startTime: "10:00", endTime: "10:10" },
    ]);
    expect(config.breaks.find((row) => row.id === "original")).toBeDefined();
    wrapper.unmount();
  });
});
