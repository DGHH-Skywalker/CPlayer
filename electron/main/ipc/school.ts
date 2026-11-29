import { ipcMain } from "electron";
import { assertTrustedSender } from "./trustedSender";
import { getSchoolScheduler } from "@main/services/school";
import { store } from "@main/store";
import type { SchoolConfig } from "@shared/types/school";

/** 注册学校配置与截止操作，损坏配置只能通过明确恢复解除保护 */
export const registerSchoolIpc = (): void => {
  ipcMain.handle("school:get", (event) => {
    assertTrustedSender(event);
    return getSchoolScheduler().get();
  });
  ipcMain.handle(
    "school:configure",
    (event, config: SchoolConfig, options?: { recovery: true }) => {
      assertTrustedSender(event);
      if (options?.recovery === true) store.recoverSchool(config);
      else if (store.persistenceStatus.readOnly)
        throw new Error("设置文件处于只读保护，请导入有效的课间配置并确认恢复");
      return getSchoolScheduler().configure(config);
    },
  );
  ipcMain.handle("school:endBreak", (event) => {
    assertTrustedSender(event);
    return getSchoolScheduler().endBreak();
  });
  ipcMain.handle("school:acknowledge", (event, id: string) => {
    assertTrustedSender(event);
    return getSchoolScheduler().acknowledge(id);
  });
};
