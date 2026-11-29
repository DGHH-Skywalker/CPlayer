<script setup lang="ts">
import { schoolDate } from "@shared/school/schedule";
const props = withDefaults(defineProps<{ modelValue?: string; label?: string }>(), {
  modelValue: "",
  label: "日期",
});
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const open = ref(false);
const draft = ref("");
const year = ref(2000);
const month = ref(0);
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
/**
 * 规范并校验真实公历日期，拒绝不存在的月底日期
 * @param value - 用户输入的日期
 * @returns 有效 YYYY-MM-DD，无效时返回空字符串
 */
const normalize = (value: string): string => {
  const match = value.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return "";
  const normalized = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  const parsed = new Date(`${normalized}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === normalized
    ? normalized
    : "";
};
const normalized = computed(() => normalize(draft.value));
const cells = computed(() => {
  const offset = (new Date(Date.UTC(year.value, month.value, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year.value, month.value + 1, 0)).getUTCDate();
  return Array.from({ length: 42 }, (_, index) =>
    index >= offset && index < offset + count ? index - offset + 1 : null,
  );
});
/**
 * 只改变日历浏览月份，不写入当前日期作为配置
 * @param difference - 向前或向后移动的月数
 */
const moveMonth = (difference: number): void => {
  const next = new Date(Date.UTC(year.value, month.value + difference, 1));
  year.value = next.getUTCFullYear();
  month.value = next.getUTCMonth();
};
/**
 * 由显式点击的日期构造草稿
 * @param day - 当前月份中选定的日期
 */
const choose = (day: number): void => {
  draft.value = `${year.value}-${String(month.value + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};
/**
 * 打开时恢复草稿，空值仅浏览学校时区的当前月份
 * @param value - 弹层是否打开
 */
const setOpen = (value: boolean): void => {
  if (value && !open.value) {
    draft.value = props.modelValue;
    const date = normalize(props.modelValue) || schoolDate(Date.now());
    year.value = Number(date.slice(0, 4));
    month.value = Number(date.slice(5, 7)) - 1;
  }
  open.value = value;
};
watch(normalized, (value) => {
  if (!open.value || !value) return;
  year.value = Number(value.slice(0, 4));
  month.value = Number(value.slice(5, 7)) - 1;
});
/** 显式选择学校时区的今天，确认前仍可取消 */
const chooseToday = (): void => {
  draft.value = schoolDate(Date.now());
};
/** 确认用户选择的日期，不在打开或取消时发出更新 */
const confirm = (): void => {
  if (!normalized.value) return;
  emit("update:modelValue", normalized.value);
  open.value = false;
};
/** 明确清空日期选择 */
const clear = (): void => {
  emit("update:modelValue", "");
  open.value = false;
};
</script>
<template>
  <SPopover :open="open" align="start" @update:open="setOpen">
    <template #trigger>
      <SInput
        :model-value="modelValue"
        :placeholder="label"
        readonly
        class="w-46"
        :aria-label="label"
        @keydown.down.prevent="setOpen(true)"
        @keydown.enter.prevent="setOpen(true)"
      >
        <template #suffix>
          <IconLucideCalendarDays class="size-4 shrink-0 text-on-surface-variant/60" />
        </template>
      </SInput>
    </template>
    <div class="w-64 flex flex-col gap-3" :aria-label="`${label}选择器`">
      <SInput
        v-model="draft"
        placeholder="YYYY-MM-DD"
        :aria-label="`输入${label}`"
        :status="draft && !normalized ? 'error' : 'default'"
        @keydown.enter.prevent="confirm"
        @keydown.esc.prevent="setOpen(false)"
      />
      <div class="flex items-center justify-between">
        <SButton circle variant="text" size="small" aria-label="上一月" @click="moveMonth(-1)">
          <template #icon><IconLucideChevronLeft /></template>
        </SButton>
        <span class="font-medium tabular-nums">{{ year }} 年 {{ month + 1 }} 月</span>
        <SButton circle variant="text" size="small" aria-label="下一月" @click="moveMonth(1)">
          <template #icon><IconLucideChevronRight /></template>
        </SButton>
      </div>
      <div class="grid grid-cols-7 gap-1 text-center">
        <span
          v-for="weekdayLabel in weekdays"
          :key="weekdayLabel"
          class="text-xs text-on-surface-variant py-1"
        >
          {{ weekdayLabel }}
        </span>
        <template v-for="(day, index) in cells" :key="index">
          <SButton
            v-if="day"
            size="small"
            variant="text"
            :aria-label="`${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`"
            :type="
              normalized ===
              `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
                ? 'primary'
                : 'default'
            "
            :aria-pressed="
              normalized ===
              `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
            "
            :class="
              normalized ===
              `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
                ? 'bg-primary/12 font-semibold'
                : ''
            "
            @click="choose(day)"
          >
            {{ day }}
          </SButton>
          <span v-else />
        </template>
      </div>
      <div class="flex gap-2 border-t border-outline-variant/15 pt-2">
        <SButton variant="text" size="small" @click="clear">清空</SButton>
        <SButton variant="text" size="small" @click="chooseToday">今天</SButton>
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
