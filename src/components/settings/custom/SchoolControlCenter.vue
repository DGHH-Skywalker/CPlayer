<script setup lang="ts">
import type { SchoolConfig } from "@shared/types/school";
import type { ConfigPersistenceStatus } from "@shared/types/settings";
import type { BilibiliState } from "@shared/types/bilibili";
import { schoolState } from "@/stores/school";
import { validateSchoolConfig } from "@shared/school/schedule";
import { stopAndClearForClass } from "@/services/requestPlayback";
const draft = ref(structuredClone(toRaw(schoolState.value.config)));
const error = ref("");
const busy = ref(false);
const lastSaved = ref(JSON.stringify(draft.value));
const dirty = computed(() => JSON.stringify(draft.value) !== lastSaved.value);
const persistence = shallowRef<ConfigPersistenceStatus>();
const recoveryOpen = ref(false);
const pendingImport = shallowRef<SchoolConfig | null>(null);
const browserBusy = ref(false);
const browserInfo = shallowRef<BilibiliState>();
const clearOpen = ref(false);
const importBusy = ref(false);
const musicSwitches = [
  { key: "enabled", label: "校园点歌模式" },
  { key: "searchHome", label: "搜索框首页" },
  { key: "autoPlayFirstRequest", label: "课间第一首自动播放" },
] as const;
const browserSwitches = [
  { key: "enabled", label: "内置 B 站浏览器" },
  { key: "biliSongEnabled", label: "哔哩Song" },
  { key: "coreEnabled", label: "BiliKit-Web Core" },
  { key: "noLogin", label: "免登录播放增强" },
  { key: "pauseOnClass", label: "上课时暂停 B 站视频" },
] as const;
const audioPolicies = [
  { value: "pause-music", label: "MV 播放时暂停音乐" },
  { value: "parallel", label: "允许同时播放" },
  { value: "muted", label: "MV 默认静音" },
];
const validation = computed(() => {
  try {
    validateSchoolConfig(draft.value);
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
});
const emptySchedule = computed(
  () =>
    !draft.value.breaks.some((row) => row.enabled) &&
    !Object.values(draft.value.specialDates).some((rows) => rows.some((row) => row.enabled)),
);
/** 保存有效草稿，不在导入失败或编辑中覆盖已有作息 */
const save = async (): Promise<void> => {
  if (validation.value || persistence.value?.readOnly) return;
  busy.value = true;
  error.value = "";
  const config = structuredClone(toRaw(draft.value));
  try {
    const snapshot = await window.api.school.configure(config);
    if (snapshot.generation >= schoolState.value.generation) schoolState.value = snapshot;
    lastSaved.value = JSON.stringify(config);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
};
/** 用现有文件保存入口导出完整校园配置 */
const exportConfig = async (): Promise<void> => {
  try {
    const result = await window.api.config.exportToFile(structuredClone(toRaw(draft.value)));
    if (!result.ok && result.reason !== "canceled") throw new Error("导出失败");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
};
/** 先完整校验用户选择的文件，再替换草稿，失败保留原有课间 */
const importConfig = async (): Promise<void> => {
  importBusy.value = true;
  error.value = "";
  try {
    const result = await window.api.config.importFromFile();
    if (!result.ok) {
      if (result.reason !== "canceled") throw new Error("无法读取有效的 JSON 配置");
      return;
    }
    const source =
      result.data && typeof result.data === "object" && "school" in result.data
        ? result.data.school
        : result.data;
    const imported = validateSchoolConfig(source as SchoolConfig);
    if (persistence.value?.readOnly) {
      pendingImport.value = structuredClone(imported);
      recoveryOpen.value = true;
    } else {
      draft.value = structuredClone(imported);
      await save();
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    importBusy.value = false;
  }
};
/**
 * 调用独立浏览器命令，结果只更新状态显示
 * @param command - 受信浏览器管理命令
 * @returns 操作是否成功
 */
const browserCommand = async (command: string): Promise<boolean> => {
  browserBusy.value = true;
  error.value = "";
  try {
    browserInfo.value = await window.api.bilibili.command(command);
    return true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    browserBusy.value = false;
  }
};
/** 结束当前课间，继续由主进程执行硬截止 */
const endBreak = async (): Promise<void> => {
  try {
    await window.api.school.endBreak();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
};
/** 手动停止与清空仍执行完整的播放清理流程 */
const stopMusic = async (): Promise<void> => {
  try {
    await stopAndClearForClass();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
};
/** 确认后仅清除独立 B 站会话，失败保留弹窗 */
const clearBrowser = async (): Promise<void> => {
  if (await browserCommand("clear")) clearOpen.value = false;
};
/**
 * 只接受下拉选项中声明的音频协调策略
 * @param value - 用户选中的音频策略
 */
const setAudioPolicy = (value: unknown): void => {
  if (audioPolicies.some((option) => option.value === value))
    draft.value.bilibili.audioPolicy = value as SchoolConfig["bilibili"]["audioPolicy"];
};

watchDebounced(
  draft,
  () => {
    if (dirty.value && !validation.value && !persistence.value?.readOnly) void save();
  },
  { deep: true, debounce: 250 },
);
/** 查询写保护和迁移来源，不重置用户正在编辑的草稿 */
const refreshPersistence = async (): Promise<void> => {
  try {
    persistence.value = await window.api.config.persistenceStatus();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
};
/** 用户确认后仅恢复已校验的课间配置，由主进程先备份原文件 */
const recoverSchedule = async (): Promise<void> => {
  if (!pendingImport.value) return;
  busy.value = true;
  error.value = "";
  const config = structuredClone(toRaw(pendingImport.value));
  try {
    const snapshot = await window.api.school.configure(config, { recovery: true });
    if (snapshot.generation >= schoolState.value.generation) schoolState.value = snapshot;
    draft.value = structuredClone(config);
    lastSaved.value = JSON.stringify(config);
    pendingImport.value = null;
    recoveryOpen.value = false;
    await refreshPersistence();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
};
watch(
  () => schoolState.value.config,
  (config) => {
    if (dirty.value || busy.value || JSON.stringify(config) === lastSaved.value) return;
    const next = structuredClone(toRaw(config));
    draft.value = next;
    lastSaved.value = JSON.stringify(next);
  },
);
onMounted(() => {
  void browserCommand("status");
  void refreshPersistence();
});
</script>
<template>
  <div class="flex flex-col gap-5">
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-xl font-semibold">校园点歌</h2>
      <STag size="small" :type="validation || error ? 'warning' : dirty ? 'default' : 'success'">
        {{
          persistence?.readOnly
            ? "只读保护"
            : validation
              ? "待修正"
              : busy
                ? "正在保存"
                : dirty
                  ? "未保存"
                  : "已保存"
        }}
      </STag>
    </div>
    <BreakStatus />
    <SCard
      v-if="persistence?.readOnly || persistence?.recoveredFrom"
      :title="persistence.readOnly ? '配置文件保护' : '已恢复原有作息'"
      variant="settings"
    >
      <div v-if="persistence.readOnly" role="alert" class="text-sm text-red-500 mb-3">
        {{ persistence.error || "原配置无法读取，已停止自动写入" }}
      </div>
      <div class="flex flex-col gap-2 text-xs text-on-surface-variant break-all select-text">
        <span v-if="persistence.recoveredFrom">恢复来源 · {{ persistence.recoveredFrom }}</span>
        <span v-if="persistence.readOnly">原配置 · {{ persistence.path }}</span>
        <span v-for="path in persistence.backups.slice(-3)" :key="path">原样备份 · {{ path }}</span>
      </div>
      <template v-if="persistence.readOnly" #footer>
        <SButton
          variant="secondary"
          type="primary"
          size="small"
          :loading="importBusy"
          @click="importConfig"
        >
          导入课间配置以恢复
        </SButton>
      </template>
    </SCard>
    <div
      v-if="validation || error"
      role="alert"
      class="rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3 text-sm text-red-500 flex items-start gap-2"
    >
      <IconLucideCircleAlert class="size-4 shrink-0 mt-0.5" />
      {{ error || validation }}
    </div>
    <SCard title="点歌管理" variant="settings">
      <template #header-extra><STag v-if="draft.enabled" size="small">FIFO</STag></template>
      <div class="divide-y divide-outline-variant/12">
        <div
          v-for="item in musicSwitches"
          :key="item.key"
          class="flex items-center justify-between gap-4 py-3"
        >
          <span class="text-sm">{{ item.label }}</span>
          <SSwitch v-model="draft[item.key]" :aria-label="item.label" />
        </div>
      </div>
      <template #footer>
        <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
          <span class="text-xs text-on-surface-variant">顺序点歌 · 重复去重 · 拖拽排序</span>
          <SButton variant="secondary" type="error" size="small" @click="stopMusic">
            <template #icon><IconLucideSquare /></template>
            停止并清空
          </SButton>
        </div>
      </template>
    </SCard>
    <SCard title="课间时间表" variant="settings">
      <div class="flex items-center justify-between gap-4 py-3 mb-2">
        <span class="text-sm">自动调度</span>
        <SSwitch v-model="draft.scheduleEnabled" aria-label="自动调度" />
      </div>
      <div
        v-if="draft.scheduleEnabled && emptySchedule"
        role="alert"
        class="rounded-lg bg-amber-500/8 text-amber-600 dark:text-amber-400 px-3 py-2.5 text-sm mb-4 flex gap-2"
      >
        <IconLucideCircleAlert class="size-4 shrink-0 mt-0.5" />
        没有启用的课间，当前将保持上课锁定
      </div>
      <BreakScheduleEditor v-model="draft" />
      <template #footer>
        <div class="flex flex-wrap gap-2 pt-3">
          <SButton variant="secondary" size="small" :loading="importBusy" @click="importConfig">
            <template #icon><IconLucideUpload /></template>
            导入 JSON
          </SButton>
          <SButton variant="secondary" size="small" @click="exportConfig">
            <template #icon><IconLucideDownload /></template>
            导出 JSON
          </SButton>
          <SButton variant="secondary" type="error" size="small" class="ml-auto" @click="endBreak">
            立即结束课间
          </SButton>
        </div>
      </template>
    </SCard>
    <SCard title="B 站与 MV" variant="settings">
      <template #header-extra>
        <STag
          v-if="browserInfo"
          size="small"
          :type="
            browserInfo.temporaryDisabled
              ? 'warning'
              : browserInfo.coreLoaded
                ? 'success'
                : 'default'
          "
        >
          Core
          {{
            browserInfo.temporaryDisabled
              ? "临时禁用"
              : browserInfo.coreLoaded
                ? "已加载"
                : "未加载"
          }}
        </STag>
      </template>
      <div class="divide-y divide-outline-variant/12">
        <div
          v-for="item in browserSwitches"
          :key="item.key"
          class="flex items-center justify-between gap-4 py-3"
        >
          <span class="text-sm flex items-center gap-2">
            {{ item.label }}
            <STag v-if="item.key === 'biliSongEnabled'" size="small">实验性</STag>
          </span>
          <SSwitch v-model="draft.bilibili[item.key]" :aria-label="item.label" />
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3 py-3">
          <span class="text-sm">MV 音频策略</span>
          <SSelect
            :model-value="draft.bilibili.audioPolicy"
            :options="audioPolicies"
            class="w-56"
            aria-label="MV 音频策略"
            @update:model-value="setAudioPolicy"
          />
        </div>
      </div>
      <template #footer>
        <div class="flex flex-wrap items-center gap-2 pt-2">
          <SButton
            variant="secondary"
            size="small"
            :disabled="browserBusy"
            @click="
              browserCommand(browserInfo?.temporaryDisabled ? 'restore-core' : 'disable-core')
            "
          >
            {{ browserInfo?.temporaryDisabled ? "恢复 Core" : "临时禁用 Core" }}
          </SButton>
          <SButton
            variant="secondary"
            size="small"
            :disabled="browserBusy"
            @click="browserCommand('reload')"
          >
            <template #icon><IconLucideRefreshCw /></template>
            重新加载网页
          </SButton>
          <span v-if="browserInfo" class="ml-auto text-xs text-on-surface-variant tabular-nums">
            v{{ browserInfo.coreVersion }}
          </span>
        </div>
      </template>
    </SCard>
    <SCard title="隐私与浏览数据" variant="settings">
      <div class="flex items-center justify-between gap-4 py-3">
        <span class="text-sm">保留 B 站登录状态</span>
        <SSwitch v-model="draft.bilibili.retainLogin" aria-label="保留 B 站登录状态" />
      </div>
      <div class="flex flex-wrap gap-2 mt-3">
        <SButton
          variant="secondary"
          type="error"
          size="small"
          :disabled="browserBusy"
          @click="clearOpen = true"
        >
          <template #icon><IconLucideTrash2 /></template>
          清除浏览数据
        </SButton>
        <SButton
          variant="secondary"
          size="small"
          :disabled="browserBusy"
          @click="browserCommand('recreate')"
        >
          重新初始化
        </SButton>
        <SButton
          variant="text"
          size="small"
          :loading="browserBusy"
          @click="browserCommand('status')"
        >
          会话状态
        </SButton>
      </div>
      <div
        v-if="browserInfo"
        class="mt-4 rounded-lg bg-on-surface/3 px-3 py-2.5 text-xs text-on-surface-variant flex flex-col gap-1.5"
      >
        <span>独立会话 · {{ browserInfo.visible ? "网页显示中" : "网页已隐藏" }}</span>
        <span class="break-all">{{ browserInfo.url }}</span>
      </div>
    </SCard>
    <div class="flex justify-end">
      <SButton
        variant="secondary"
        type="primary"
        :loading="busy"
        :disabled="!!validation || persistence?.readOnly"
        @click="save"
      >
        保存并应用
      </SButton>
    </div>
    <SDialog
      v-model:open="clearOpen"
      title="清除 B 站浏览数据"
      description="将退出 B 站登录并清除 Cookie、缓存和网站存储，保留音乐库、队列与校园时间表"
      width="440px"
    >
      <template #footer="{ close }">
        <SButton variant="secondary" :disabled="browserBusy" @click="close">取消</SButton>
        <SButton variant="secondary" type="error" :loading="browserBusy" @click="clearBrowser">
          确认清除
        </SButton>
      </template>
    </SDialog>
    <SDialog
      v-model:open="recoveryOpen"
      title="恢复课间配置"
      description="先保留原文件备份，再替换课间配置；其他可读取的设置保留"
      width="460px"
    >
      <div v-if="pendingImport" class="text-sm text-on-surface-variant">
        每周 {{ pendingImport.breaks.length }} 段课间 ·
        {{ Object.keys(pendingImport.specialDates).length }} 个特殊日期
      </div>
      <div v-if="error" role="alert" class="text-sm text-red-500 mt-3">{{ error }}</div>
      <template #footer="{ close }">
        <SButton variant="secondary" :disabled="busy" @click="close">取消</SButton>
        <SButton variant="secondary" type="primary" :loading="busy" @click="recoverSchedule">
          备份并恢复
        </SButton>
      </template>
    </SDialog>
  </div>
</template>
