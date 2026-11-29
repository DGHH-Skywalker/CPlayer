<script setup lang="ts">
import { schoolState } from "@/stores/school";
const now = useNow({ interval: 1000 });
const remaining = computed(() =>
  Math.max(0, Math.ceil(((schoolState.value.endAt ?? 0) - now.value.getTime()) / 1000)),
);
const title = computed(() =>
  schoolState.value.pendingClear
    ? "正在停止并清空队列"
    : schoolState.value.phase === "BREAK"
      ? schoolState.value.activeName || "课间"
      : schoolState.value.phase === "CLASS"
        ? "上课中，点歌暂不可用"
        : "自动调度已关闭",
);
const formatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
/**
 * 统一展示上海作息，避免使用电脑本地时区
 * @param value - UTC 毫秒时间，空值表示尚未配置
 */
const time = (value: number | null): string =>
  value === null ? "未配置" : formatter.format(value);
</script>
<template>
  <SCard variant="primary" size="large" aria-live="polite">
    <div class="flex flex-wrap items-center gap-3">
      <div
        class="size-10 shrink-0 rounded-xl bg-primary/10 flex items-center justify-center text-primary"
      >
        <IconLucideBellRing v-if="schoolState.phase === 'BREAK'" class="size-5" />
        <IconLucideCalendarClock v-else class="size-5" />
      </div>
      <div class="min-w-0 flex-1">
        <div class="text-xs text-on-surface-variant mb-1">课间调度</div>
        <div class="text-base font-semibold">{{ title }}</div>
      </div>
      <STag
        size="small"
        :type="
          schoolState.pendingClear
            ? 'warning'
            : schoolState.phase === 'BREAK'
              ? 'success'
              : schoolState.phase === 'CLASS'
                ? 'warning'
                : 'default'
        "
      >
        {{
          schoolState.pendingClear
            ? "清理中"
            : schoolState.phase === "BREAK"
              ? "课间"
              : schoolState.phase === "CLASS"
                ? "上课"
                : "已关闭"
        }}
      </STag>
    </div>
    <div
      v-if="schoolState.phase === 'BREAK'"
      class="mt-4 flex flex-wrap items-end justify-between gap-3"
    >
      <span class="text-3xl font-semibold tabular-nums tracking-tight text-primary">
        {{ String(Math.floor(remaining / 60)).padStart(2, "0") }}
        <span class="px-1 text-primary/50">:</span>
        {{ String(remaining % 60).padStart(2, "0") }}
      </span>
      <span class="text-sm text-on-surface-variant">上课 {{ time(schoolState.endAt) }}</span>
    </div>
    <div class="grid grid-cols-2 gap-3 border-t border-primary/12 pt-3 mt-4 text-sm">
      <div>
        <div class="text-xs text-on-surface-variant mb-1">下次课间</div>
        <div class="font-medium tabular-nums">{{ time(schoolState.nextStartAt) }}</div>
      </div>
      <div>
        <div class="text-xs text-on-surface-variant mb-1">下次上课</div>
        <div class="font-medium tabular-nums">{{ time(schoolState.nextEndAt) }}</div>
      </div>
    </div>
    <div class="text-xs text-on-surface-variant/60 mt-3">Asia/Shanghai</div>
  </SCard>
</template>
