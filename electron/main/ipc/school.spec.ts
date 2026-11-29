import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  trusted: vi.fn(),
  recover: vi.fn(),
  configure: vi.fn(),
  readOnly: false,
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      state.handlers.set(name, handler),
  },
}));
vi.mock("./trustedSender", () => ({ assertTrustedSender: state.trusted }));
vi.mock("@main/store", () => ({
  store: {
    recoverSchool: state.recover,
    get persistenceStatus() {
      return { readOnly: state.readOnly };
    },
  },
}));
vi.mock("@main/services/school", () => ({
  getSchoolScheduler: () => ({ configure: state.configure }),
}));
import { registerSchoolIpc } from "./school";
beforeEach(() => {
  vi.clearAllMocks();
  state.handlers.clear();
  state.trusted.mockImplementation(() => {});
  state.readOnly = false;
  registerSchoolIpc();
});
describe("明确导入才能恢复受保护的作息文件", () => {
  it("未受保护时普通自动保存和字符串标志仍正常配置，但不调用恢复", () => {
    state.handlers.get("school:configure")!({}, {});
    state.handlers.get("school:configure")!({}, {}, { recovery: "true" });
    expect(state.recover).not.toHaveBeenCalled();
    expect(state.configure).toHaveBeenCalledTimes(2);
  });
  it("受保护时普通保存与字符串伪标志都不能先改变调度或解锁播放", () => {
    state.readOnly = true;
    for (const options of [undefined, { recovery: "true" }, { recovery: false }])
      expect(() => state.handlers.get("school:configure")!({}, {}, options)).toThrow("只读保护");
    expect(state.recover).not.toHaveBeenCalled();
    expect(state.configure).not.toHaveBeenCalled();
  });
  it("确认导入后先安全恢复文件，再重新计算调度", () => {
    state.readOnly = true;
    const config = {};
    state.handlers.get("school:configure")!({}, config, { recovery: true });
    expect(state.recover).toHaveBeenCalledWith(config);
    expect(state.recover.mock.invocationCallOrder[0]).toBeLessThan(
      state.configure.mock.invocationCallOrder[0],
    );
  });
  it("恢复写盘失败继续保持原调度，不能在失败之后开放播放", () => {
    state.readOnly = true;
    state.recover.mockImplementationOnce(() => {
      throw new Error("磁盘不可写");
    });
    expect(() => state.handlers.get("school:configure")!({}, {}, { recovery: true })).toThrow(
      "磁盘不可写",
    );
    expect(state.configure).not.toHaveBeenCalled();
  });
  it("非主应用消息不能通过恢复标志改写配置", () => {
    state.trusted.mockImplementation(() => {
      throw new Error("untrusted");
    });
    expect(() => state.handlers.get("school:configure")!({}, {}, { recovery: true })).toThrow(
      "untrusted",
    );
    expect(state.recover).not.toHaveBeenCalled();
    expect(state.configure).not.toHaveBeenCalled();
  });
});
