<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue?: string;
    label?: string;
    disabled?: boolean;
    status?: "default" | "error";
  }>(),
  { modelValue: "", label: "时间", disabled: false, status: "default" },
);
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const open = ref(false);
const draft = ref("");
const hour = ref<number | null>(null);
const minute = ref<number | null>(null);
const hourList = ref<HTMLElement>();
const minuteList = ref<HTMLElement>();
const hours = Array.from({ length: 24 }, (_, value) => value);
const minutes = Array.from({ length: 60 }, (_, value) => value);
/**
 * 补齐时间显示，不依据系统时间填入默认值
 * @param value - 用户明确选择的小时或分钟
 */
const pad = (value: number): string => String(value).padStart(2, "0");
/**
 * 接受粘贴的短小时格式，同时严格限制小时和分钟范围
 * @param value - 输入的时间草稿
 * @returns 有效 HH:mm，无效时返回空字符串
 */
const normalize = (value: string): string => {
  const match = value.trim().match(/^(\d{1,2})[:：](\d{1,2})$/);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return "";
  return `${pad(Number(match[1]))}:${pad(Number(match[2]))}`;
};
const normalized = computed(() => normalize(draft.value));
/**
 * 编辑仅更新弹层草稿，确认前不修改时间表
 * @param value - 当前输入内容
 */
const edit = (value: string): void => {
  draft.value = value;
  const valid = normalize(value);
  hour.value = valid ? Number(valid.slice(0, 2)) : null;
  minute.value = valid ? Number(valid.slice(3)) : null;
};
/**
 * 只滚动当前列，避免弹层定位时带动整个设置页
 * @param column - 小时或分钟列
 * @param focus - 是否同步键盘焦点
 */
const reveal = (column: "hour" | "minute", focus = false): void => {
  const root = column === "hour" ? hourList.value : minuteList.value;
  const value = column === "hour" ? hour.value : minute.value;
  const target = root?.querySelector<HTMLElement>(`[data-time-option="${value ?? 0}"]`);
  if (root && target) {
    const bounds = target.getBoundingClientRect();
    root.scrollTop +=
      bounds.top - root.getBoundingClientRect().top - (root.clientHeight - bounds.height) / 2;
    if (focus) target.focus({ preventScroll: true });
  }
};
/**
 * 打开时复制已保存值，取消或点击外部不会提交草稿
 * @param value - 弹层是否打开
 */
const setOpen = (value: boolean): void => {
  if (props.disabled && value) return;
  if (value && !open.value) {
    edit(props.modelValue);
    void nextTick(() => {
      reveal("hour");
      reveal("minute");
    });
  }
  open.value = value;
};
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) open.value = false;
  },
);

/**
 * 选择小时或分钟，空值需要用户明确选择两列
 * @param column - 当前选择的列
 * @param value - 用户选择的值
 * @param focus - 是否同步键盘焦点
 */
const choose = (column: "hour" | "minute", value: number, focus = false): void => {
  if (column === "hour") hour.value = value;
  else minute.value = value;
  draft.value = `${hour.value === null ? "" : pad(hour.value)}:${minute.value === null ? "" : pad(minute.value)}`;
  void nextTick(() => reveal(column, focus));
};
/** 确认有效草稿并规范为 HH:mm */
const confirm = (): void => {
  if (!normalized.value) return;
  emit("update:modelValue", normalized.value);
  open.value = false;
};
/** 明确清空，不在打开或取消选择时产生空值更新 */
const clear = (): void => {
  emit("update:modelValue", "");
  open.value = false;
};
/**
 * 用方向键、翻页键和首尾键操作当前列
 * @param column - 接收键盘操作的列
 * @param event - 键盘事件
 */
const onKey = (column: "hour" | "minute", event: KeyboardEvent): void => {
  const maximum = column === "hour" ? 23 : 59;
  const current = (column === "hour" ? hour.value : minute.value) ?? -1;
  let value: number;
  switch (event.key) {
    case "ArrowDown":
      value = (current + 1) % (maximum + 1);
      break;
    case "ArrowUp":
      value = ((current < 0 ? 0 : current) + maximum) % (maximum + 1);
      break;
    case "PageDown":
      value = Math.min(maximum, Math.max(0, current) + 5);
      break;
    case "PageUp":
      value = Math.max(0, current - 5);
      break;
    case "Home":
      value = 0;
      break;
    case "End":
      value = maximum;
      break;
    case "ArrowLeft":
      event.preventDefault();
      reveal("hour", true);
      return;
    case "ArrowRight":
      event.preventDefault();
      reveal("minute", true);
      return;
    case "Enter":
      event.preventDefault();
      confirm();
      return;
    case "Escape":
      event.preventDefault();
      setOpen(false);
      return;
    default:
      return;
  }
  event.preventDefault();
  choose(column, value, true);
};
/**
 * 滚轮按实际一分钟或一小时移动，不限制为五分钟步进
 * @param column - 接收滚轮操作的列
 * @param event - 滚轮事件
 */
const onWheel = (column: "hour" | "minute", event: WheelEvent): void => {
  if (!event.deltaY) return;
  const maximum = column === "hour" ? 23 : 59;
  const current = (column === "hour" ? hour.value : minute.value) ?? 0;
  choose(column, (current + Math.sign(event.deltaY) + maximum + 1) % (maximum + 1));
};
</script>
<template>
  <SPopover
    :open="open"
    :trigger="disabled ? 'manual' : 'click'"
    align="start"
    @update:open="setOpen"
  >
    <template #trigger>
      <SInput
        :model-value="modelValue"
        :placeholder="label"
        :disabled="disabled"
        :status="status"
        readonly
        class="w-34 tabular-nums"
        :aria-label="label"
        @keydown.down.prevent="setOpen(true)"
        @keydown.enter.prevent="setOpen(true)"
      >
        <template #suffix>
          <IconLucideClock3 class="size-4 shrink-0 text-on-surface-variant/60" />
        </template>
      </SInput>
    </template>
    <div class="w-56 flex flex-col gap-3" :aria-label="`${label}选择器`">
      <SInput
        :model-value="draft"
        placeholder="HH:mm"
        :status="draft && !normalized ? 'error' : 'default'"
        class="tabular-nums"
        :aria-label="`输入${label}`"
        @update:model-value="edit"
        @keydown.enter.prevent="confirm"
        @keydown.esc.prevent="setOpen(false)"
      />
      <div class="grid grid-cols-2 gap-2 text-center">
        <div class="text-xs text-on-surface-variant">时</div>
        <div class="text-xs text-on-surface-variant">分</div>
        <div
          ref="hourList"
          role="listbox"
          :aria-label="`${label}小时`"
          class="h-44 overflow-y-auto rounded-lg bg-on-surface/3 p-1"
          @keydown="onKey('hour', $event)"
          @wheel.prevent="onWheel('hour', $event)"
        >
          <SButton
            v-for="value in hours"
            :key="value"
            :data-time-option="value"
            role="option"
            :aria-selected="hour === value"
            :tabindex="hour === value || (hour === null && value === 0) ? 0 : -1"
            block
            variant="text"
            size="small"
            :type="hour === value ? 'primary' : 'default'"
            :class="hour === value ? 'bg-primary/12 font-semibold' : ''"
            @click="choose('hour', value)"
          >
            {{ pad(value) }}
          </SButton>
        </div>
        <div
          ref="minuteList"
          role="listbox"
          :aria-label="`${label}分钟`"
          class="h-44 overflow-y-auto rounded-lg bg-on-surface/3 p-1"
          @keydown="onKey('minute', $event)"
          @wheel.prevent="onWheel('minute', $event)"
        >
          <SButton
            v-for="value in minutes"
            :key="value"
            :data-time-option="value"
            role="option"
            :aria-selected="minute === value"
            :tabindex="minute === value || (minute === null && value === 0) ? 0 : -1"
            block
            variant="text"
            size="small"
            :type="minute === value ? 'primary' : 'default'"
            :class="minute === value ? 'bg-primary/12 font-semibold' : ''"
            @click="choose('minute', value)"
          >
            {{ pad(value) }}
          </SButton>
        </div>
      </div>
      <div class="flex items-center gap-2 border-t border-outline-variant/15 pt-2">
        <SButton variant="text" size="small" @click="clear">清空</SButton>
        <SButton variant="secondary" size="small" class="ml-auto" @click="setOpen(false)">
          取消
        </SButton>
        <SButton
          variant="secondary"
          type="primary"
          size="small"
          :disabled="!normalized"
          @click="confirm"
        >
          确定
        </SButton>
      </div>
    </div>
  </SPopover>
</template>
