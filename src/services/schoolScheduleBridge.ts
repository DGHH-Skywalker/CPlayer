import { schoolState } from "@/stores/school";
import { stopAndClearForClass } from "./requestPlayback";
import type { SchoolSnapshot } from "@shared/types/school";

let clearing: { eventId: string; promise: Promise<void> } | null = null;
let unsubscribe: (() => void) | null = null;

/**
 * 应用主进程状态；确认失败保留 pending，后续同步可重试
 * @param snapshot - 主进程快照
 */
const apply = async (snapshot: SchoolSnapshot): Promise<void> => {
  if (
    snapshot.generation < schoolState.value.generation ||
    (snapshot.pendingClear !== null && snapshot.pendingClear === schoolState.value.lastCleared)
  )
    return;
  schoolState.value = snapshot;
  if (!snapshot.pendingClear) return;
  const running = clearing;
  if (running) {
    await running.promise;
    const latest = schoolState.value;
    if (latest.pendingClear && latest.pendingClear !== running.eventId) await apply(latest);
    return;
  }
  const eventId = snapshot.pendingClear;
  const task = stopAndClearForClass(eventId).catch((error) => {
    console.error("[school] 清理失败，保持播放锁定", error);
  });
  const operation = { eventId, promise: task };
  clearing = operation;
  try {
    await task;
  } finally {
    if (clearing === operation) clearing = null;
  }
};

/** 在队列恢复之前订阅，并等待旧会话清理完成 */
export const initSchoolBridge = async (): Promise<void> => {
  unsubscribe?.();
  unsubscribe = window.api.school.onState((snapshot) => {
    void apply(snapshot);
  });
  await apply(await window.api.school.get());
  if (clearing) await apply(schoolState.value);
};
