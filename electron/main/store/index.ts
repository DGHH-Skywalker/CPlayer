import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { app } from "electron";
import { writeFileSync as atomicWriteSync } from "atomically";
import { defaultSystemConfig } from "@shared/defaults/settings";
import type { ConfigPersistenceStatus, SystemConfig } from "@shared/types/settings";
import type { ConfigPath, PathValue } from "./types";
import { deepMerge, getByPath, setByPath } from "./utils";
import { migrations } from "./migrations";
import { configDir } from "@main/utils/paths";
import { validateSchoolConfig } from "@shared/school/schedule";
import {
  hasSchoolTimetable,
  legacySchoolConfigurations,
  restorePersistedSchool,
} from "./legacySchool";

/** 配置文件路径 */
const configPath = path.join(configDir, "settings.json");
/** 配置版本键名 */
const META_KEY = "__configVersion";

let readOnlyError: string | null = null;
let protectedRaw: Record<string, unknown> | undefined;
const CURRENT_VERSION = Math.max(...migrations.map((migration) => migration.version));

/**
 * 原样备份旧配置，不同内容保留独立副本，相同内容不重复创建
 * @param text - 迁移前的完整文件字节或文本
 * @param suffix - 备份用途或版本
 */
const backup = (text: string | Buffer, suffix: string): void => {
  const bytes = Buffer.isBuffer(text) ? text : Buffer.from(text, "utf8");
  let target = `${configPath}.${suffix}.bak`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) {
    if (fs.readFileSync(target).equals(bytes)) return;
    target = `${configPath}.${suffix}.${createHash("sha256").update(bytes).digest("hex")}.bak`;
  }
  if (!fs.existsSync(target)) atomicWriteSync(target, bytes);
};

/**
 * 只接受 JSON 对象，损坏内容不能被当作新安装的空配置
 * @param text - 原文件文本
 */
const parseConfiguration = (text: string): Record<string, unknown> => {
  const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("设置文件不是有效的 JSON 对象");
  return raw as Record<string, unknown>;
};

/** 防抖窗口 */
const FLUSH_DEBOUNCE_MS = 200;
let flushTimer: NodeJS.Timeout | null = null;

/**
 * 原子写入已校验的配置，恢复操作成功前不改变内存状态
 * @param config - 要提交的完整配置
 */
const writeConfiguration = (config: SystemConfig): void => {
  const dir = path.dirname(configPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteSync(configPath, JSON.stringify(config, null, 2));
};

/** 取消旧的防抖写入，避免显式导入后被旧快照覆盖 */
const cancelPendingFlush = (): void => {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
};

/**
 * 读取损坏的原文件时禁止后台保存覆盖它
 * @param config - 当前内存配置
 */
const writeNow = (config: SystemConfig): void => {
  if (readOnlyError) throw new Error(readOnlyError);
  writeConfiguration(config);
};

/**
 * 立即写盘并取消更早的防抖保存
 * @param config - 当前内存配置
 */
const flushImmediate = (config: SystemConfig): void => {
  cancelPendingFlush();
  writeNow(config);
};

/**
 * 将配置写入磁盘
 * @param config 配置对象
 */
const flush = (config: SystemConfig): void => {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try {
      writeNow(config);
    } catch (error) {
      console.error("[config] 配置保存失败，原文件保持不变", error);
    }
  }, FLUSH_DEBOUNCE_MS);
};

/**
 * 加载配置、执行迁移、回写磁盘
 * @returns 配置对象
 */
const init = (): SystemConfig => {
  let text: string | undefined;
  let originalBytes: Buffer | undefined;
  let raw: Record<string, unknown>;
  let merged: SystemConfig;
  try {
    try {
      originalBytes = fs.readFileSync(configPath);
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(originalBytes);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    raw = text === undefined ? {} : parseConfiguration(text);
    protectedRaw = structuredClone(raw);
    const version = typeof raw[META_KEY] === "number" ? (raw[META_KEY] as number) : 0;
    const currentSchool = restorePersistedSchool(raw.school);
    if (version < 3) {
      const candidates = legacySchoolConfigurations(configPath, [
        app.getPath("appData"),
        path.dirname(app.getPath("userData")),
      ]);
      const previous =
        text === undefined
          ? candidates[0]
          : !hasSchoolTimetable(currentSchool)
            ? candidates.find((candidate) => hasSchoolTimetable(candidate.school))
            : undefined;
      if (previous) {
        if (text === undefined) {
          raw = previous.raw;
          backup(previous.text, "legacy-v3");
        } else {
          backup(originalBytes!, "pre-v3");
          raw = {
            ...raw,
            school: {
              ...currentSchool,
              breaks: previous.school.breaks,
              disabledDates: previous.school.disabledDates,
              specialDates: previous.school.specialDates,
            },
          };
        }
        raw.__legacySchoolRestored = { version: 3, source: previous.path };
      }
    }
    merged = deepMerge(structuredClone(defaultSystemConfig), raw);
    validateSchoolConfig(merged.school);
    let currentVersion = typeof raw[META_KEY] === "number" ? (raw[META_KEY] as number) : 0;
    const pending = migrations
      .filter((migration) => migration.version > currentVersion)
      .sort((a, b) => a.version - b.version);
    for (const migration of pending) {
      migration.migrate(merged);
      currentVersion = migration.version;
    }
    (merged as unknown as Record<string, unknown>)[META_KEY] = Math.max(
      currentVersion,
      CURRENT_VERSION,
    );
    if (originalBytes !== undefined && pending.length)
      backup(originalBytes, `pre-v${CURRENT_VERSION}`);
  } catch (error) {
    readOnlyError = "设置文件损坏或无法读取，已保留原文件，请导入有效备份或明确重置设置";
    console.error("[config] 自动保存已锁定", configPath, error);
    if (originalBytes !== undefined)
      try {
        backup(originalBytes, "invalid");
      } catch (backupError) {
        console.error("[config] 原文件备份失败", backupError);
      }
    const fallback = structuredClone(defaultSystemConfig);
    fallback.school.scheduleEnabled = true;
    return fallback;
  }
  protectedRaw = undefined;
  try {
    flushImmediate(merged);
  } catch (error) {
    console.error("[config] 初始化保存失败，使用已读取配置并保留原文件", error);
  }
  return merged;
};

/** 配置存储 */
let data: SystemConfig = init();

app.on("before-quit", () => {
  try {
    flushImmediate(data);
  } catch (error) {
    console.error("[config] 退出时未覆盖受保护的原文件", error);
  }
});

/** 配置存储 */
export const store = {
  /**
   * 获取配置存储
   * @returns 配置存储
   */
  get store(): SystemConfig {
    return data;
  },

  /**
   * 获取配置值
   * @param keyPath 配置键路径
   * @returns 配置值
   */
  get<P extends ConfigPath>(keyPath: P): PathValue<SystemConfig, P> {
    return getByPath(data, keyPath) as PathValue<SystemConfig, P>;
  },

  /**
   * 设置配置值
   * @param keyPath 配置键路径
   * @param value 配置值
   * @returns 配置对象
   */
  set(keyPath: ConfigPath | (string & {}), value: unknown): void {
    setByPath(data, keyPath, value);
    flush(data);
  },

  /** 用户明确重置时保留现有文件副本，并解除损坏配置的只读保护 */
  clear(): void {
    const restored = structuredClone(defaultSystemConfig);
    (restored as unknown as Record<string, unknown>)[META_KEY] = CURRENT_VERSION;
    if (fs.existsSync(configPath)) backup(fs.readFileSync(configPath), "before-reset");
    writeConfiguration(restored);
    cancelPendingFlush();
    data = restored;
    readOnlyError = null;
    protectedRaw = undefined;
  },

  /**
   * 用户明确导入后原子替换，写入失败不得解除保护或更换内存配置
   * @param input - 用户选择的完整设置备份
   */
  replaceAll(input: unknown): void {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("设置备份格式错误");
    const restored = deepMerge(structuredClone(defaultSystemConfig), structuredClone(input));
    restored.school = restorePersistedSchool(
      structuredClone((input as Record<string, unknown>).school),
    );
    const raw = input as Record<string, unknown>;
    const version = typeof raw[META_KEY] === "number" ? (raw[META_KEY] as number) : 0;
    for (const migration of migrations
      .filter((item) => item.version > version)
      .sort((a, b) => a.version - b.version)) {
      migration.migrate(restored);
    }
    (restored as unknown as Record<string, unknown>)[META_KEY] = Math.max(version, CURRENT_VERSION);
    if (fs.existsSync(configPath)) backup(fs.readFileSync(configPath), "before-import");
    writeConfiguration(restored);
    cancelPendingFlush();
    data = restored;
    readOnlyError = null;
    protectedRaw = undefined;
  },

  /**
   * 用户明确导入作息后仅恢复校园配置，其余可读的原设置保持不变
   * @param school - 已导入并通过完整校验的校园配置
   */
  recoverSchool(school: SystemConfig["school"]): void {
    validateSchoolConfig(school);
    store.replaceAll({ ...(protectedRaw ?? data), school: structuredClone(school) });
  },

  /** 读取配置保存故障，供设置界面的恢复入口显示 */
  get persistenceStatus(): ConfigPersistenceStatus {
    const recovered = (data as unknown as Record<string, unknown>).__legacySchoolRestored as
      { source?: string } | undefined;
    let backups: string[] = [];
    try {
      backups = fs
        .readdirSync(path.dirname(configPath))
        .filter((name) => name.startsWith(`${path.basename(configPath)}.`) && name.endsWith(".bak"))
        .map((name) => path.join(path.dirname(configPath), name))
        .map((file) => ({ file, modifiedAt: fs.statSync(file).mtimeMs }))
        .sort((a, b) => a.modifiedAt - b.modifiedAt)
        .slice(-50)
        .map(({ file }) => file);
    } catch {
      // 原目录不可读时仍必须向界面返回保护原因与原路径
    }
    return {
      readOnly: readOnlyError !== null,
      error: readOnlyError,
      path: configPath,
      backups,
      recoveredFrom: typeof recovered?.source === "string" ? recovered.source : undefined,
    };
  },

  /** 立即将设置写入磁盘 */
  flushImmediate: () => flushImmediate(data),
};
