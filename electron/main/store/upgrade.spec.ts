// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import type { SchoolConfig } from "@shared/types/school";
const fixturePath = new URL("./fixtures/school-early.json", import.meta.url);
const state = vi.hoisted(() => ({
  root: "",
  userData: "",
  appData: "",
  configDir: "",
  failedPath: "",
}));
vi.mock("atomically", async (importOriginal) => {
  const actual = await importOriginal<typeof import("atomically")>();
  return {
    ...actual,
    /** 模拟目标文件写入失败，同时让原样备份继续使用真实磁盘 */
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (args[0] === state.failedPath) throw new Error("磁盘不可写");
      return actual.writeFileSync(...args);
    },
  };
});
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: Object.assign(new EventEmitter(), {
      getPath: (name: string) => (name === "appData" ? state.appData : state.userData),
    }),
  };
});
vi.mock("@main/utils/paths", () => ({
  get configDir() {
    return state.configDir;
  },
}));
let original: Record<string, unknown> & { school: SchoolConfig };
/** 把真实旧版字段结构写入指定品牌的数据目录 */
const write = async (file: string, value: unknown): Promise<string> => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  return text;
};
/** 当前版本的稳定配置路径 */
const target = (): string => path.join(state.configDir, "settings.json");
/** 模拟新的进程重新加载Store，同时正确落盘并移除旧退出监听器 */
const restart = async () => {
  const { app } = await import("electron");
  app.emit("before-quit");
  app.removeAllListeners();
  vi.resetModules();
  return (await import("./index")).store;
};
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  state.failedPath = "";
  vi.spyOn(console, "error").mockImplementation(() => {});
  state.root = await fs.mkdtemp(path.join(os.tmpdir(), "carbonv-upgrade-"));
  state.appData = path.join(state.root, "AppData");
  state.userData = path.join(state.appData, "Cplayer");
  state.configDir = path.join(state.userData, "app-data", "config");
  original = JSON.parse(await fs.readFile(fixturePath, "utf8"));
});
afterEach(async () => {
  const { app } = await import("electron");
  app.emit("before-quit");
  app.removeAllListeners();
  await fs.rm(state.root, { recursive: true, force: true });
  vi.restoreAllMocks();
});
describe("校园配置从最早实现升级与重启", () => {
  it("最早校园字段补全后，周表/特殊日期/停用日期/开关再次写盘和重启全部保留", async () => {
    const text = await write(target(), original);
    let store = (await import("./index")).store;
    const school = store.get("school");
    expect(school).toMatchObject(original.school);
    expect(school.bilibili.biliSongEnabled).toBe(false);
    expect(await fs.readFile(target() + ".pre-v4.bak", "utf8")).toBe(text);
    store.set("system.uiZoom", 150);
    store.flushImmediate();
    store = await restart();
    expect(store.get("school")).toEqual(school);
    expect(store.get("system.uiZoom")).toBe(150);
    expect(JSON.parse(await fs.readFile(target(), "utf8")).__configVersion).toBe(4);
  });
  it("现有哔哩Song开关及1.4系列插件设置随作息升级后继续保留", async () => {
    const current = {
      ...structuredClone(original),
      plugins: {
        enabled: { "carbonv.noise-limiter": false },
        perPlugin: { "carbonv.noise-limiter": { dynamicStrength: 87, ceilingDb: -21 } },
      },
    };
    current.school.bilibili.biliSongEnabled = true;
    await write(target(), current);
    let store = (await import("./index")).store;
    expect(store.get("school")).toEqual(current.school);
    expect(store.get("plugins.perPlugin")).toEqual(current.plugins.perPlugin);
    expect(store.get("plugins.enabled")).toEqual(current.plugins.enabled);
    store.set("system.uiZoom", 150);
    store.flushImmediate();
    store = await restart();
    expect(store.get("school")).toEqual(current.school);
    expect(store.get("plugins.perPlugin")).toEqual(current.plugins.perPlugin);
    expect(store.get("plugins.enabled")).toEqual(current.plugins.enabled);
  });
  it("改名后的全新目标自动迁移旧品牌配置，旧文件原样保留", async () => {
    const legacy = path.join(state.appData, "SPlayer-Next", "app-data", "config", "settings.json");
    const text = await write(legacy, original);
    const store = (await import("./index")).store;
    expect(store.get("school")).toMatchObject(original.school);
    expect(store.get("system.uiZoom")).toBe(125);
    expect(store.persistenceStatus.recoveredFrom).toBe(legacy);
    expect(await fs.readFile(legacy, "utf8")).toBe(text);
    expect(await fs.readFile(target() + ".legacy-v3.bak", "utf8")).toBe(text);
  });
  it("已经生成空默认配置时只恢复作息，不打开当前已关闭的模式和自动调度", async () => {
    await write(
      path.join(state.appData, "splayer-next", "app-data", "config", "settings.json"),
      original,
    );
    const { defaultSchoolConfig } = await import("@shared/school/schedule");
    await write(target(), {
      __configVersion: 2,
      school: defaultSchoolConfig,
      system: { uiZoom: 175 },
    });
    let store = (await import("./index")).store;
    expect(store.get("school.breaks")).toEqual(original.school.breaks);
    expect(store.get("school.disabledDates")).toEqual(original.school.disabledDates);
    expect(store.get("school.specialDates")).toEqual(original.school.specialDates);
    expect(store.get("school.enabled")).toBe(false);
    expect(store.get("school.scheduleEnabled")).toBe(false);
    expect(store.get("system.uiZoom")).toBe(175);
    store.set("school", structuredClone(defaultSchoolConfig));
    store.flushImmediate();
    store = await restart();
    expect(store.get("school.breaks")).toEqual([]);
  });
  it("当前已配置的作息绝不被旧品牌的表覆盖", async () => {
    await write(
      path.join(state.appData, "SPlayer-Next", "app-data", "config", "settings.json"),
      original,
    );
    const current = structuredClone(original);
    current.school.breaks[0].name = "最新作息";
    await write(target(), current);
    const store = (await import("./index")).store;
    expect(store.get("school.breaks")[0].name).toBe("最新作息");
    expect(store.persistenceStatus.recoveredFrom).toBeUndefined();
  });
  it.each([
    "{broken json",
    JSON.stringify({ school: { breaks: "invalid" }, system: { uiZoom: 180 } }),
  ])("损坏配置保留原文件，后台写入不能覆盖，显式导入解除保护", async (raw) => {
    await write(target(), raw);
    const store = (await import("./index")).store;
    expect(store.persistenceStatus.readOnly).toBe(true);
    expect(store.get("school.scheduleEnabled")).toBe(true);
    store.set("system.uiZoom", 200);
    expect(() => store.flushImmediate()).toThrow("设置文件损坏");
    expect(await fs.readFile(target(), "utf8")).toBe(raw);
    expect(await fs.readFile(target() + ".invalid.bak", "utf8")).toBe(raw);
    store.replaceAll(original);
    expect(store.persistenceStatus.readOnly).toBe(false);
    expect(store.get("school")).toMatchObject(original.school);
    expect(await fs.readFile(target() + ".before-import.bak", "utf8")).toBe(raw);
  });
  it.each([null, [], { specialDates: null }, { disabledDates: null }, { bilibili: null }])(
    "显式损坏结构不会被缺省合并静默重置: %s",
    async (school) => {
      const text = await write(target(), { school });
      const store = (await import("./index")).store;
      expect(store.persistenceStatus.readOnly).toBe(true);
      expect(await fs.readFile(target(), "utf8")).toBe(text);
    },
  );
  it("损坏校园结构通过显式作息导入恢复，保留其余能读取的旧设置", async () => {
    await write(target(), { school: { breaks: "invalid" }, system: { uiZoom: 180 } });
    const store = (await import("./index")).store;
    store.recoverSchool(original.school);
    expect(store.persistenceStatus.readOnly).toBe(false);
    expect(store.get("system.uiZoom")).toBe(180);
    expect(store.get("school")).toMatchObject(original.school);
  });
  it("用户明确重置也能解除只读保护，保留原文件备份", async () => {
    const raw = "{broken";
    await write(target(), raw);
    const store = (await import("./index")).store;
    store.clear();
    expect(store.persistenceStatus.readOnly).toBe(false);
    expect(store.get("school.breaks")).toEqual([]);
    expect(await fs.readFile(target() + ".before-reset.bak", "utf8")).toBe(raw);
  });
  it.each(["replace", "reset", "school"] as const)(
    "%s 写盘失败不能提前解除只读保护或替换内存配置",
    async (operation) => {
      const text = await write(target(), {
        school: { breaks: "invalid" },
        system: { uiZoom: 180 },
      });
      const store = (await import("./index")).store;
      const before = structuredClone(store.store);
      state.failedPath = target();
      const apply = () => {
        if (operation === "replace") store.replaceAll(original);
        else if (operation === "reset") store.clear();
        else store.recoverSchool(original.school);
      };
      expect(apply).toThrow("磁盘不可写");
      expect(store.persistenceStatus.readOnly).toBe(true);
      expect(store.store).toEqual(before);
      expect(await fs.readFile(target(), "utf8")).toBe(text);
      state.failedPath = "";
      apply();
      expect(store.persistenceStatus.readOnly).toBe(false);
    },
  );
  it("重复导入保留每次替换前的配置，而不是只留首次副本", async () => {
    await write(target(), original);
    const store = (await import("./index")).store;
    const beforeFirst = await fs.readFile(target(), "utf8");
    const first = structuredClone(original);
    first.school.breaks[0].name = "第一次导入";
    store.replaceAll(first);
    const beforeSecond = await fs.readFile(target(), "utf8");
    const second = structuredClone(original);
    second.school.breaks[0].name = "第二次导入";
    store.replaceAll(second);
    const copies = await Promise.all(
      store.persistenceStatus.backups.map((file) => fs.readFile(file, "utf8")),
    );
    expect(copies).toContain(beforeFirst);
    expect(copies).toContain(beforeSecond);
    expect(await fs.readFile(target() + ".before-import.bak", "utf8")).toBe(beforeFirst);
  });
  it("成功导入取消之前的防抖写入，调用者之后改原对象也不改变新配置", async () => {
    await write(target(), original);
    const store = (await import("./index")).store;
    store.set("system.uiZoom", 200);
    const imported = structuredClone(original);
    imported.school.breaks[0].name = "明确导入";
    store.replaceAll(imported);
    imported.school.breaks[0].name = "调用者后来修改";
    await new Promise((done) => setTimeout(done, 250));
    expect(store.get("school.breaks")[0].name).toBe("明确导入");
    expect(JSON.parse(await fs.readFile(target(), "utf8")).school.breaks[0].name).toBe("明确导入");
    expect(store.get("system.uiZoom")).toBe(125);
  });
  it("非UTF8损坏文件保留原始字节，不能用替换字符静默改写", async () => {
    const bytes = Buffer.concat([
      Buffer.from('{"system":{"locale":"'),
      Buffer.from([0xff]),
      Buffer.from('"}}'),
    ]);
    await fs.mkdir(path.dirname(target()), { recursive: true });
    await fs.writeFile(target(), bytes);
    const store = (await import("./index")).store;
    expect(store.persistenceStatus.readOnly).toBe(true);
    expect(await fs.readFile(target())).toEqual(bytes);
    expect(await fs.readFile(target() + ".invalid.bak")).toEqual(bytes);
  });
  it("UTF8带BOM的有效旧配置可升级，版本备份保留原始字节", async () => {
    const bytes = Buffer.from("\uFEFF" + JSON.stringify(original), "utf8");
    await fs.mkdir(path.dirname(target()), { recursive: true });
    await fs.writeFile(target(), bytes);
    const store = (await import("./index")).store;
    expect(store.get("school")).toMatchObject(original.school);
    expect(await fs.readFile(target() + ".pre-v4.bak")).toEqual(bytes);
  });
  it("跳过含显式损坏字段的新旧目录，不把默认空表当成恢复结果", async () => {
    const valid = path.join(state.appData, "SPlayer-Next", "app-data", "config", "settings.json");
    await write(valid, original);
    const invalid = structuredClone(original);
    invalid.school.specialDates = null as never;
    const malformed = path.join(
      state.appData,
      "carbonv_player",
      "app-data",
      "config",
      "settings.json",
    );
    await write(malformed, invalid);
    const store = (await import("./index")).store;
    expect(store.get("school")).toMatchObject(original.school);
    expect(store.persistenceStatus.recoveredFrom).toBe(valid);
  });
  it("便携UserData内原路径不随EXE版本名改变", async () => {
    state.userData = path.join(state.root, "portable", "UserData");
    state.configDir = path.join(state.userData, "app-data", "config");
    await write(target(), original);
    const store = (await import("./index")).store;
    expect(store.get("school")).toMatchObject(original.school);
    expect(store.persistenceStatus.path).toBe(target());
  });
});

describe("上游歌词库迁移与校园版本兼容", () => {
  it("已升级至校园版本3的配置继续执行歌词目录迁移且不丢插件和作息", async () => {
    const current = {
      ...structuredClone(original),
      __configVersion: 3,
      localLyric: { repoDir: "D:/SchoolLyrics", enableLocalTTMLOverride: true },
      plugins: { perPlugin: { "carbonv.noise-limiter": { dynamicStrength: 87 } } },
    };
    const text = await write(target(), current);
    let store = (await import("./index")).store;
    expect(store.get("localLyric.repoDirs")).toEqual(["D:/SchoolLyrics"]);
    expect(store.get("localLyric.enableLocalLyricOverride")).toBe(true);
    expect(store.get("school")).toMatchObject(current.school);
    expect(store.get("plugins.perPlugin")).toEqual(current.plugins.perPlugin);
    expect(await fs.readFile(target() + ".pre-v4.bak", "utf8")).toBe(text);
    store.flushImmediate();
    store = await restart();
    expect(store.get("localLyric.repoDirs")).toEqual(["D:/SchoolLyrics"]);
    expect(store.get("school")).toMatchObject(current.school);
    expect(JSON.parse(await fs.readFile(target(), "utf8")).__configVersion).toBe(4);
  });
  it("版本3主动清空的作息不会因歌词版本4迁移重新导入旧品牌表", async () => {
    const { defaultSchoolConfig } = await import("@shared/school/schedule");
    await write(
      path.join(state.appData, "SPlayer-Next", "app-data", "config", "settings.json"),
      original,
    );
    await write(target(), {
      __configVersion: 3,
      school: defaultSchoolConfig,
      localLyric: { repoDir: "D:/Lyrics" },
    });
    const store = (await import("./index")).store;
    expect(store.get("school.breaks")).toEqual([]);
    expect(store.get("school.disabledDates")).toEqual([]);
    expect(store.get("school.specialDates")).toEqual({});
    expect(store.get("localLyric.repoDirs")).toEqual(["D:/Lyrics"]);
  });
});

it("显式导入版本3备份也执行歌词迁移而不重置校园及插件字段", async () => {
  const current = {
    ...structuredClone(original),
    __configVersion: 3,
    localLyric: { repoDir: "D:/ImportedLyrics", enableLocalTTMLOverride: false },
    plugins: { perPlugin: { "carbonv.noise-limiter": { dynamicStrength: 92 } } },
  };
  const store = (await import("./index")).store;
  store.replaceAll(current);
  expect(store.get("localLyric.repoDirs")).toEqual(["D:/ImportedLyrics"]);
  expect(store.get("localLyric.enableLocalLyricOverride")).toBe(false);
  expect(store.get("school")).toMatchObject(current.school);
  expect(store.get("plugins.perPlugin")).toEqual(current.plugins.perPlugin);
  expect(JSON.parse(await fs.readFile(target(), "utf8")).__configVersion).toBe(4);
});
