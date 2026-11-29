<script setup lang="ts">
import { usePluginsStore } from "@/stores/plugins";
import { toast } from "@/composables/useToast";
const plugins = usePluginsStore();
const urlOpen = ref(false);
const url = ref("");
const busy = ref(false);
const urlError = ref("");
/** 导入本地脚本或插件包，取消选择不提示错误 */
const install = async (): Promise<void> => {
  busy.value = true;
  try {
    const result = await plugins.pickAndInstall();
    if (!result.cancelled && !result.ok) toast.error(result.error ?? "导入失败");
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  } finally {
    busy.value = false;
  }
};
/** 手动下载用户指定的脚本并保留弹窗内错误 */
const installUrl = async (): Promise<void> => {
  if (!url.value.trim() || busy.value) return;
  busy.value = true;
  urlError.value = "";
  try {
    const result = await plugins.installFromUrl(url.value.trim());
    if (!result.ok) urlError.value = result.error ?? "导入失败";
    else urlOpen.value = false;
  } catch (error) {
    urlError.value = error instanceof Error ? error.message : String(error);
  } finally {
    busy.value = false;
  }
};
/** 恢复随应用打包的插件并重新读取状态 */
const restore = async (): Promise<void> => {
  busy.value = true;
  try {
    await window.api.plugins.restoreBuiltin();
    await plugins.load();
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  } finally {
    busy.value = false;
  }
};
/** 重新打开导入对话框时清除旧错误 */
const openUrl = (): void => {
  urlError.value = "";
  urlOpen.value = true;
};
</script>
<template>
  <div class="flex flex-col gap-5">
    <div class="flex flex-wrap items-center gap-3">
      <h2 class="text-xl font-semibold mr-auto">插件中心</h2>
      <SButton variant="secondary" size="small" :loading="busy" @click="install">
        <template #icon><IconLucideFolderOpen /></template>
        导入插件
      </SButton>
      <SButton variant="secondary" size="small" :disabled="busy" @click="openUrl">
        <template #icon><IconLucideLink /></template>
        从链接导入
      </SButton>
    </div>
    <NoiseLimiterStatus />
    <PluginList compact />
    <div class="flex justify-end border-t border-outline-variant/15 pt-4">
      <SButton variant="text" size="small" :disabled="busy" @click="restore">
        <template #icon><IconLucideRotateCcw /></template>
        恢复 NoiseLimiter
      </SButton>
    </div>
    <SDialog v-model:open="urlOpen" title="从链接导入插件" width="480px">
      <SInput
        v-model="url"
        type="url"
        placeholder="https://"
        :disabled="busy"
        :status="urlError ? 'error' : 'default'"
        clearable
        @keydown.enter="installUrl"
      />
      <div v-if="urlError" role="alert" class="text-sm text-red-500 mt-3">{{ urlError }}</div>
      <template #footer="{ close }">
        <SButton variant="secondary" :disabled="busy" @click="close">取消</SButton>
        <SButton
          variant="secondary"
          type="primary"
          :loading="busy"
          :disabled="!url.trim()"
          @click="installUrl"
        >
          导入
        </SButton>
      </template>
    </SDialog>
  </div>
</template>
