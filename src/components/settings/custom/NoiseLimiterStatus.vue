<script setup lang="ts">
import type { AudioEffectsState } from "@shared/types/audioEffects";
const state = shallowRef<AudioEffectsState>();
const failed = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;
/** 仅在插件中心显示时读取诊断，失败也不产生未处理拒绝 */
const refresh = async (): Promise<void> => {
  try {
    state.value = await window.api.plugins.effectsState();
    failed.value = false;
  } catch {
    failed.value = true;
  }
};
onMounted(() => {
  void refresh();
  timer = setInterval(() => {
    void refresh();
  }, 500);
});
onBeforeUnmount(() => clearInterval(timer));
const labels = {
  pending: "待播放",
  active: "就绪",
  fallback: "保护",
  error: "故障",
  idle: "待播放",
};
</script>
<template>
  <SCard v-if="state?.enabled || failed" title="NoiseLimiter" variant="settings" role="status">
    <template #header-extra>
      <STag size="small" :type="failed ? 'warning' : 'success'">
        {{ failed ? "状态不可用" : "动态限制" }}
      </STag>
    </template>
    <div v-if="state?.enabled" class="grid grid-cols-3 gap-3 text-sm">
      <div>
        <div class="text-xs text-on-surface-variant mb-1">音乐</div>
        <span class="font-medium">{{ labels[state.native] }}</span>
      </div>
      <div>
        <div class="text-xs text-on-surface-variant mb-1">B 站</div>
        <span class="font-medium">{{ labels[state.browser] }}</span>
      </div>
      <div class="text-right">
        <div class="text-xs text-on-surface-variant mb-1">实时压制</div>
        <span class="font-medium tabular-nums text-primary">
          −{{ state.reductionDb.toFixed(1) }} dB
        </span>
      </div>
    </div>
  </SCard>
</template>
