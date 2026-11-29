<script setup lang="ts">
import type { SchoolConfig, SchoolBreak } from "@shared/types/school";
import { dateStart, schoolDate } from "@shared/school/schedule";
import STimePicker from "@/components/ui/STimePicker.vue";
import SDatePicker from "@/components/ui/SDatePicker.vue";
const model = defineModel<SchoolConfig>({ required: true });
const day = ref(1);
const scope = ref("weekly");
const specialDate = ref("");
const disabledDate = ref("");
const copyTargets = ref<number[]>([]);
const copyOpen = ref(false);
const days = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const special = computed(() => scope.value === "special");
const validSpecialDate = computed(
  () =>
    /^\d{4}-\d{2}-\d{2}$/.test(specialDate.value) &&
    Number.isFinite(dateStart(specialDate.value)) &&
    schoolDate(dateStart(specialDate.value)) === specialDate.value,
);
const rows = computed(() =>
  special.value
    ? (model.value.specialDates[specialDate.value] ?? [])
    : model.value.breaks.filter((b) => b.weekdays.includes(day.value)),
);
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const rowErrors = computed(() => {
  const errors = new Map<string, string>();
  for (const row of rows.value) {
    if (
      !timePattern.test(row.startTime) ||
      !timePattern.test(row.endTime) ||
      row.startTime === row.endTime
    )
      errors.set(row.id, "请选择不同的开始与结束时间");
  }
  const active = rows.value
    .filter((row) => row.enabled && !errors.has(row.id))
    .map((row) => {
      const start = Number(row.startTime.slice(0, 2)) * 60 + Number(row.startTime.slice(3));
      let end = Number(row.endTime.slice(0, 2)) * 60 + Number(row.endTime.slice(3));
      if (end < start) end += 1440;
      return { row, start, end };
    })
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < active.length; i++)
    for (let j = i + 1; j < active.length && active[j].start < active[i].end; j++) {
      errors.set(active[i].row.id, `与「${active[j].row.name}」重叠`);
      errors.set(active[j].row.id, `与「${active[i].row.name}」重叠`);
    }
  return errors;
});
/** 新增空时间段，必须由用户选择实际作息 */
const add = (): void => {
  if (special.value && !validSpecialDate.value) return;
  const b: SchoolBreak = {
    id: crypto.randomUUID(),
    name: "课间",
    weekdays: [day.value],
    startTime: "",
    endTime: "",
    enabled: true,
    autoPlayFirstRequest: true,
  };
  if (special.value) (model.value.specialDates[specialDate.value] ??= []).push(b);
  else model.value.breaks.push(b);
};
/**
 * 当前星期首次编辑时拆分共享记录，保留其余星期的既有作息
 * @param row - 当前列表中的原记录
 * @param patch - 用户明确修改的字段
 */
const updateBreak = (row: SchoolBreak, patch: Partial<SchoolBreak>): void => {
  if (special.value || row.weekdays.length === 1) {
    Object.assign(row, patch);
    return;
  }
  const index = model.value.breaks.findIndex((item) => item.id === row.id);
  if (index < 0) return;
  const remaining = row.weekdays.filter((weekday) => weekday !== day.value);
  model.value.breaks.splice(
    index,
    1,
    { ...row, weekdays: remaining },
    { ...row, ...patch, id: crypto.randomUUID(), weekdays: [day.value] },
  );
};

/**
 * 删除当前日期的课间，保留共享课间在其他星期的配置
 * @param id - 当前课间标识
 */
const remove = (id: string): void => {
  if (special.value)
    model.value.specialDates[specialDate.value] = rows.value.filter((b) => b.id !== id);
  else
    model.value.breaks = model.value.breaks.flatMap((b) =>
      b.id !== id
        ? [b]
        : b.weekdays.length > 1
          ? [{ ...b, weekdays: b.weekdays.filter((d) => d !== day.value) }]
          : [],
    );
};
/**
 * 复制当前课间并为副本生成独立标识
 * @param b - 当前日期的原课间
 */
const duplicate = (b: SchoolBreak): void => {
  const copy = { ...b, weekdays: [day.value], id: crypto.randomUUID() };
  if (special.value) model.value.specialDates[specialDate.value].push(copy);
  else model.value.breaks.push(copy);
};
/**
 * 保持目标选择有界，禁止把当前星期作为覆盖目标
 * @param target - 目标星期
 * @param checked - 是否选中目标
 */
const toggleTarget = (target: number, checked: boolean): void => {
  copyTargets.value = copyTargets.value.filter((value) => value !== target);
  if (checked && target !== day.value) copyTargets.value.push(target);
};
/** 用户确认后覆盖目标星期，保留其他星期的课间 */
const copyDay = (): void => {
  const source = rows.value.map((b) => ({ ...b }));
  const targets = copyTargets.value.filter((target) => target !== day.value);
  model.value.breaks = model.value.breaks
    .map((b) => ({ ...b, weekdays: b.weekdays.filter((d) => !targets.includes(d)) }))
    .filter((b) => b.weekdays.length);
  for (const target of targets)
    for (const b of source)
      model.value.breaks.push({ ...b, id: crypto.randomUUID(), weekdays: [target] });
  copyOpen.value = false;
};
/** 按开始时间排序，不改变各课间的内容 */
const sort = (): void => {
  if (special.value)
    model.value.specialDates[specialDate.value]?.sort((a, b) =>
      a.startTime.localeCompare(b.startTime),
    );
  else model.value.breaks.sort((a, b) => a.startTime.localeCompare(b.startTime));
};
/** 删除特殊日期覆盖并回到每周作息 */
const removeSpecial = (): void => {
  delete model.value.specialDates[specialDate.value];
  specialDate.value = "";
  scope.value = "weekly";
};
/** 为用户选择的日期建立独立作息，空表代表全天停用 */
const enableSpecial = (): void => {
  if (validSpecialDate.value) model.value.specialDates[specialDate.value] ??= [];
};
/**
 * 选择已经保存的特殊日期
 * @param date - 上海日期 YYYY-MM-DD
 */
const selectSpecial = (date: string): void => {
  specialDate.value = date;
  scope.value = "special";
};
/** 增加明确选择的临时停用日期并去重 */
const addDisabledDate = (): void => {
  if (disabledDate.value && !model.value.disabledDates.includes(disabledDate.value))
    model.value.disabledDates = [...model.value.disabledDates, disabledDate.value].sort();
  disabledDate.value = "";
};
/**
 * 删除单个临时停用日期，不影响特殊或每周作息
 * @param date - 要移除的上海日期
 */
const removeDisabledDate = (date: string): void => {
  model.value.disabledDates = model.value.disabledDates.filter((value) => value !== date);
};
watch(day, () => {
  copyTargets.value = copyTargets.value.filter((target) => target !== day.value);
});
</script>
<template>
  <div class="flex flex-col gap-4">
    <STabs
      v-model="scope"
      type="segment"
      size="small"
      :tabs="[
        { key: 'weekly', label: '每周作息' },
        { key: 'special', label: '特殊日期' },
      ]"
    />
    <div v-if="!special" class="flex flex-wrap gap-1.5">
      <SButton
        v-for="(label, index) in days"
        :key="label"
        variant="secondary"
        size="small"
        :type="day === index + 1 ? 'primary' : 'default'"
        :aria-pressed="day === index + 1"
        @click="day = index + 1"
      >
        {{ label }}
      </SButton>
    </div>
    <div v-else class="flex flex-wrap items-center gap-2">
      <SDatePicker v-model="specialDate" label="特殊日期" />
      <SButton
        variant="secondary"
        size="small"
        :disabled="!validSpecialDate"
        @click="enableSpecial"
      >
        启用独立作息
      </SButton>
      <SButton
        v-if="validSpecialDate && Object.hasOwn(model.specialDates, specialDate)"
        variant="text"
        type="error"
        size="small"
        @click="removeSpecial"
      >
        删除特殊日期
      </SButton>
    </div>
    <div v-if="special && Object.keys(model.specialDates).length" class="flex flex-wrap gap-2">
      <SButton
        v-for="date in Object.keys(model.specialDates).sort()"
        :key="date"
        variant="text"
        size="small"
        :type="specialDate === date ? 'primary' : 'default'"
        @click="selectSpecial(date)"
      >
        {{ date }}
      </SButton>
    </div>
    <div class="flex items-center gap-2 text-sm">
      <span class="font-medium">{{ special ? specialDate || "选择特殊日期" : days[day - 1] }}</span>
      <STag size="small">{{ rows.length }} 段课间</STag>
      <span
        v-if="
          special &&
          validSpecialDate &&
          Object.hasOwn(model.specialDates, specialDate) &&
          !rows.length
        "
        class="text-amber-600 dark:text-amber-400 text-xs"
      >
        当天停用
      </span>
      <SButton
        class="ml-auto"
        variant="text"
        size="small"
        :disabled="rows.length < 2"
        @click="sort"
      >
        <template #icon><IconLucideArrowDownWideNarrow /></template>
        按时间排序
      </SButton>
    </div>
    <div
      v-for="(b, index) in rows"
      :key="b.id"
      class="rounded-xl border border-solid p-3.5 flex flex-col gap-3"
      :class="
        rowErrors.has(b.id)
          ? 'border-red-500/45 bg-red-500/3'
          : 'border-outline-variant/15 bg-on-surface/3'
      "
      :data-break-id="b.id"
    >
      <div class="flex items-center gap-3">
        <span class="text-xs tabular-nums text-on-surface-variant/60">
          {{ String(index + 1).padStart(2, "0") }}
        </span>
        <SInput
          :model-value="b.name"
          placeholder="课间名称"
          update-on="blur"
          class="min-w-0 flex-1"
          @update:model-value="updateBreak(b, { name: $event })"
        />
        <SSwitch
          :model-value="b.enabled"
          :aria-label="`${b.name}启用`"
          @update:model-value="updateBreak(b, { enabled: $event })"
        />
        <SButton circle variant="text" size="small" aria-label="复制课间" @click="duplicate(b)">
          <template #icon><IconLucideCopy /></template>
        </SButton>
        <SButton
          circle
          variant="text"
          type="error"
          size="small"
          aria-label="删除课间"
          @click="remove(b.id)"
        >
          <template #icon><IconLucideTrash2 /></template>
        </SButton>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex flex-col gap-1.5 text-xs text-on-surface-variant">
          开始
          <STimePicker
            :model-value="b.startTime"
            label="开始时间"
            :status="rowErrors.has(b.id) ? 'error' : 'default'"
            @update:model-value="updateBreak(b, { startTime: $event })"
          />
        </label>
        <span class="pb-2 text-on-surface-variant/50">—</span>
        <label class="flex flex-col gap-1.5 text-xs text-on-surface-variant">
          结束
          <STimePicker
            :model-value="b.endTime"
            label="结束时间"
            :status="rowErrors.has(b.id) ? 'error' : 'default'"
            @update:model-value="updateBreak(b, { endTime: $event })"
          />
        </label>
        <STag
          v-if="
            timePattern.test(b.startTime) && timePattern.test(b.endTime) && b.endTime < b.startTime
          "
          size="small"
          class="mb-2"
        >
          次日结束
        </STag>
        <SCheckbox
          :checked="b.autoPlayFirstRequest"
          size="small"
          class="ml-auto mb-2"
          @update:checked="updateBreak(b, { autoPlayFirstRequest: $event })"
        >
          第一首自动播放
        </SCheckbox>
      </div>
      <div
        v-if="rowErrors.has(b.id)"
        role="alert"
        class="flex items-center gap-2 text-xs text-red-500"
      >
        <IconLucideCircleAlert class="size-3.5" />
        {{ rowErrors.get(b.id) }}
      </div>
    </div>
    <div
      v-if="!rows.length"
      class="rounded-xl border border-dashed border-outline-variant/20 px-4 py-6 flex flex-col items-center gap-2 text-on-surface-variant"
    >
      <IconLucideCalendarClock class="size-6 text-on-surface-variant/50" />
      <span class="text-sm">{{ special && !validSpecialDate ? "先选择日期" : "尚无课间" }}</span>
    </div>
    <div class="flex flex-wrap gap-2">
      <SButton
        variant="secondary"
        type="primary"
        size="small"
        :disabled="special && !validSpecialDate"
        @click="add"
      >
        <template #icon><IconLucidePlus /></template>
        添加课间
      </SButton>
      <SButton
        v-if="!special"
        variant="secondary"
        size="small"
        :disabled="!rows.length || !!rowErrors.size"
        @click="copyOpen = true"
      >
        <template #icon><IconLucideCopy /></template>
        复制到其他星期
      </SButton>
    </div>
    <div class="border-t border-outline-variant/15 pt-4 flex flex-col gap-3">
      <div class="text-sm font-medium">临时停用日期</div>
      <div class="flex flex-wrap items-center gap-2">
        <SDatePicker v-model="disabledDate" label="选择停用日期" />
        <SButton
          variant="secondary"
          size="small"
          :disabled="!disabledDate"
          @click="addDisabledDate"
        >
          添加
        </SButton>
      </div>
      <div v-if="model.disabledDates.length" class="flex flex-wrap gap-2">
        <SButton
          v-for="date in model.disabledDates"
          :key="date"
          variant="secondary"
          size="small"
          :aria-label="`移除停用日期 ${date}`"
          @click="removeDisabledDate(date)"
        >
          {{ date }}
          <IconLucideX class="size-3" />
        </SButton>
      </div>
    </div>
    <SDialog
      v-model:open="copyOpen"
      title="复制课间设置"
      width="420px"
      :description="`将${days[day - 1]}的 ${rows.length} 段课间覆盖到所选星期`"
    >
      <div class="flex flex-wrap gap-4 py-2">
        <SCheckbox
          v-for="(label, index) in days"
          :key="label"
          :checked="copyTargets.includes(index + 1)"
          :disabled="day === index + 1"
          @update:checked="toggleTarget(index + 1, $event)"
        >
          {{ label }}
        </SCheckbox>
      </div>
      <template #footer="{ close }">
        <SButton variant="secondary" @click="close">取消</SButton>
        <SButton
          variant="secondary"
          type="primary"
          :disabled="!copyTargets.length"
          @click="copyDay"
        >
          确认复制
        </SButton>
      </template>
    </SDialog>
  </div>
</template>
