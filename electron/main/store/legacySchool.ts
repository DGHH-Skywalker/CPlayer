import fs from "node:fs";
import path from "node:path";
import { defaultSchoolConfig, validateSchoolConfig } from "@shared/school/schedule";
import type { SchoolConfig } from "@shared/types/school";
import { deepMerge } from "./utils";

export interface LegacySchoolConfiguration {
  path: string;
  text: string;
  raw: Record<string, unknown>;
  school: SchoolConfig;
  modifiedAt: number;
}

/**
 * 补齐真实旧版缺失字段，但显式错误的数组或对象不能被默认值吞掉
 * @param input - 持久化文件中的校园字段
 * @returns 校验并补全后的配置
 */
export const restorePersistedSchool = (input: unknown): SchoolConfig => {
  if (input === undefined) return structuredClone(defaultSchoolConfig);
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("旧校园配置不是对象");
  const raw = input as Record<string, unknown>;
  for (const key of ["breaks", "disabledDates"])
    if (Object.hasOwn(raw, key) && !Array.isArray(raw[key]))
      throw new Error(`旧校园字段${key}不是数组`);
  for (const key of ["specialDates", "bilibili"])
    if (
      Object.hasOwn(raw, key) &&
      (!raw[key] || typeof raw[key] !== "object" || Array.isArray(raw[key]))
    )
      throw new Error(`旧校园字段${key}不是对象`);
  return validateSchoolConfig(deepMerge(structuredClone(defaultSchoolConfig), raw));
};

/**
 * 判断是否有需要保留的作息数据，空的特殊日期同样表示用户的日期例外
 * @param school - 已通过结构校验的校园配置
 */
export const hasSchoolTimetable = (school: SchoolConfig): boolean =>
  school.breaks.length > 0 ||
  school.disabledDates.length > 0 ||
  Object.keys(school.specialDates).length > 0;

/**
 * 从实际历史品牌目录读取旧配置，既有目标文件不作为候选，原文件绝不改写
 * @param currentPath - 当前设置文件
 * @param parents - Electron appData 或当前 userData 的父目录
 * @returns 按修改时间倒序排列的有效历史配置
 */
export const legacySchoolConfigurations = (
  currentPath: string,
  parents: string[],
): LegacySchoolConfiguration[] => {
  const current = path.resolve(currentPath);
  const seen = new Set<string>();
  const candidates: LegacySchoolConfiguration[] = [];
  for (const parent of parents)
    for (const name of [
      "SPlayer-Next",
      "splayer-next",
      "Cplayer",
      "carbonv_player",
      "CarbonVPlayer",
    ]) {
      const candidate = path.join(parent, name, "app-data", "config", "settings.json");
      const key = process.platform === "win32" ? candidate.toLowerCase() : candidate;
      const currentKey = process.platform === "win32" ? current.toLowerCase() : current;
      if (key === currentKey || seen.has(key)) continue;
      seen.add(key);
      try {
        const bytes = fs.readFileSync(candidate);
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        const raw = JSON.parse(text.replace(/^\uFEFF/, "")) as Record<string, unknown>;
        if (
          !raw ||
          typeof raw !== "object" ||
          Array.isArray(raw) ||
          !raw.school ||
          typeof raw.school !== "object" ||
          Array.isArray(raw.school)
        )
          continue;
        const school = restorePersistedSchool(raw.school);
        candidates.push({
          path: candidate,
          text,
          raw,
          school,
          modifiedAt: fs.statSync(candidate).mtimeMs,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          console.error("[config] 旧版配置不可自动恢复，原文件已保留", candidate, error);
      }
    }
  return candidates.sort((a, b) => b.modifiedAt - a.modifiedAt);
};
