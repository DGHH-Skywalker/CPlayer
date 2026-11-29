<script setup lang="ts">
import type { PluginSettingItem } from "@shared/types/plugin";
const props = defineProps<{ schema: PluginSettingItem[]; values: Record<string, unknown> }>();
const emit = defineEmits<{ (event: "change", key: string, value: unknown): void }>();
const preview = ref<Record<string, number>>({});
const visibleSchema = computed(() =>
  props.schema.filter(
    (item) =>
      !item.when ||
      (props.values[item.when.key] ??
        props.schema.find((value) => value.key === item.when?.key)?.default) === item.when.value,
  ),
);
/**
 * 读取持久值，拖动过程中只预览而不频繁写盘
 * @param item - 插件声明的配置项
 */
const valueOf = (item: PluginSettingItem): unknown =>
  preview.value[item.key] ?? props.values[item.key] ?? item.default;
/**
 * 接收滑块最终值，拖动过程不频繁提交配置
 * @param item - 插件声明的滑块
 * @param value - 已确认的值
 */
const commitSlider = (item: PluginSettingItem, value: number): void => {
  delete preview.value[item.key];
  emit("change", item.key, value);
};
/**
 * 键盘按一步或十步调整，立即提交有限范围内的值
 * @param item - 插件声明的滑块
 * @param event - 当前滑块键盘事件
 */
const onSliderKey = (item: PluginSettingItem, event: KeyboardEvent): void => {
  const minimum = item.min ?? 0;
  const maximum = item.max ?? 100;
  const current = Number(valueOf(item));
  const changes: Record<string, number> = {
    ArrowRight: 1,
    ArrowUp: 1,
    ArrowLeft: -1,
    ArrowDown: -1,
    PageUp: 10,
    PageDown: -10,
  };
  const target =
    event.key === "Home"
      ? minimum
      : event.key === "End"
        ? maximum
        : Object.hasOwn(changes, event.key)
          ? current + changes[event.key]
          : undefined;
  if (target === undefined) return;
  event.preventDefault();
  commitSlider(item, Math.max(minimum, Math.min(maximum, target)));
};

/**
 * 只对输出上限显示分贝单位，不在界面添加说明段落
 * @param item - 插件声明的配置项
 */
const formatValue = (item: PluginSettingItem): string =>
  `${Number(valueOf(item))}${item.key === "ceilingDb" ? " dBFS" : ""}`;
</script>
<template>
  <div class="flex flex-col gap-3">
    <div
      v-for="item in visibleSchema"
      :key="item.key"
      class="rounded-xl border border-outline-variant/15 bg-on-surface/3 px-4 py-3.5"
      :data-plugin-setting="item.key"
    >
      <template v-if="item.type === 'slider'">
        <div class="flex items-center justify-between gap-3 mb-3">
          <span class="text-sm font-medium">{{ item.label }}</span>
          <span class="tabular-nums text-sm text-primary font-medium">{{ formatValue(item) }}</span>
        </div>
        <SSlider
          :model-value="Number(valueOf(item))"
          :min="item.min ?? 0"
          :max="item.max ?? 100"
          :step="1"
          :thumb-size="14"
          :track-height="4"
          always-show-thumb
          class="w-full"
          role="slider"
          tabindex="0"
          :aria-label="item.label"
          :aria-valuemin="item.min ?? 0"
          :aria-valuemax="item.max ?? 100"
          :aria-valuenow="Number(valueOf(item))"
          @keydown="onSliderKey(item, $event)"
          @change="preview[item.key] = $event"
          @update:model-value="commitSlider(item, $event)"
          @drag-cancel="delete preview[item.key]"
        >
          <template #popover="{ value }">{{ value }}</template>
        </SSlider>
        <div class="flex justify-between text-xs text-on-surface-variant/50 tabular-nums mt-2">
          <span>{{ item.min ?? 0 }}</span>
          <span>{{ item.max ?? 100 }}</span>
        </div>
      </template>
      <div v-else class="flex flex-wrap items-center justify-between gap-3">
        <span class="text-sm font-medium">{{ item.label }}</span>
        <div class="w-44 shrink-0 flex justify-end">
          <SSwitch
            v-if="item.type === 'switch'"
            :model-value="Boolean(valueOf(item))"
            :aria-label="item.label"
            @update:model-value="emit('change', item.key, $event)"
          />
          <SNumberInput
            v-else-if="item.type === 'number'"
            :model-value="valueOf(item) != null ? Number(valueOf(item)) : null"
            :min="item.min"
            :max="item.max"
            class="w-full"
            @update:model-value="emit('change', item.key, $event)"
          />
          <SInput
            v-else-if="item.type === 'text'"
            :model-value="String(valueOf(item) ?? '')"
            :placeholder="item.placeholder"
            class="w-full"
            @update:model-value="emit('change', item.key, $event)"
          />
          <SSelect
            v-else-if="item.type === 'select'"
            :model-value="(valueOf(item) ?? '') as string"
            :options="item.options ?? []"
            class="w-full"
            @update:model-value="emit('change', item.key, $event)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
