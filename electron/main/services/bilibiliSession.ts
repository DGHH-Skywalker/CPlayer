import { session, type Session } from "electron";
import { BILIBILI_PARTITION } from "@shared/constants/bilibili";
let prepared: Promise<Session> | undefined;
let backgroundId: number | null = null;

/**
 * 同一次运行仅初始化独立会话一次，打开另一个载体不能清除正在使用的登录数据
 * @param retainLogin - 是否保留上次运行的站点数据
 */
export const prepareBilibiliSession = (retainLogin: boolean): Promise<Session> => {
  if (!prepared)
    prepared = (async () => {
      const dedicated = session.fromPartition(BILIBILI_PARTITION);
      dedicated.setPermissionRequestHandler((wc, permission, callback) =>
        callback(permission === "fullscreen" && wc.id !== backgroundId),
      );
      dedicated.setPermissionCheckHandler(
        (wc, permission) => permission === "fullscreen" && wc?.id !== backgroundId,
      );
      if (!retainLogin) await dedicated.clearData();
      return dedicated;
    })().catch((error) => {
      prepared = undefined;
      throw error;
    });
  return prepared;
};

/**
 * 后台歌曲拒绝所有权限请求，普通浏览仍沿用全屏白名单
 * @param id - 后台载体标识，销毁时传空
 */
export const setBackgroundBilibiliContents = (id: number | null): void => {
  backgroundId = id;
};
