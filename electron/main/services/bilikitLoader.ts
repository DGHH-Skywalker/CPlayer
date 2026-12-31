import { noiseLimiterBootstrap } from "./noiseLimiterPage";
import { effectiveDynamics, reportBrowserEffect } from "./audioEffects";
import { app, type WebContents } from "electron";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { coreLog } from "@main/utils/logger";
import { isBilibiliUrl } from "./bilibiliPolicy";
import { biliSongBootstrap, type BilibiliSongPage } from "./bilibiliSongPage";

/** 返回已打包的本地脚本及固定版本，不从远程下载代码 */
const readCore = () => {
  const root = app.isPackaged
    ? resolve(process.resourcesPath, "bilikit")
    : resolve(app.getAppPath(), "vendor/bilikit");
  const source = readFileSync(resolve(root, "bilikit-core.user.js"), "utf8");
  const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8")) as {
    version: string;
    sha256: string;
  };
  if (createHash("sha256").update(source).digest("hex") !== manifest.sha256)
    throw new Error("Core 本地资源校验失败");
  return { source, manifest };
};

/**
 * 构建主世界 document-start 代码，配置同步仅写允许的非敏感键
 * @param source - 固定版本 Core
 * @param enabled - 是否注入 Core
 * @param noLogin - 免登录模块明确开关
 */
export const coreBootstrap = (
  source: string,
  enabled: boolean,
  noLogin: boolean,
): string => `(() => {
  if (location.protocol !== 'https:' || !(location.hostname === 'bilibili.com' || location.hostname.endsWith('.bilibili.com'))) return;
  try {
    const key = 'module.no-login.enabled';
    const local = JSON.parse(localStorage.getItem('bilikit:settings') || '{}');
    let shared = {};
    try { shared = JSON.parse(decodeURIComponent((document.cookie.match(/(?:^|;\\s*)bilikit_settings=([^;]*)/) || [])[1] || '%7B%7D')); } catch {}
    local[key] = ${enabled && noLogin};
    localStorage.setItem('bilikit:settings', JSON.stringify(local));
    const safe = {};
    for (const [k,v] of Object.entries(shared)) if (!/accessKey|token|secret|passwd|password/i.test(k)) safe[k] = v;
    safe[key] = ${enabled && noLogin};
    document.cookie = 'bilikit_settings=' + encodeURIComponent(JSON.stringify(safe)) + '; path=/; domain=.bilibili.com; max-age=31536000; SameSite=Lax; Secure';
    if (!${enabled && noLogin} && !document.cookie.match(/(?:^|;\\s*)DedeUserID__ckMd5=[^;]/)) document.cookie = 'DedeUserID=; path=/; domain=.bilibili.com; max-age=0; Secure';
  } catch {}
  ${enabled ? `const start = () => { globalThis.__carbonv_core_document_start__ = true;\n${source}\nif (window === top) carbonvMedia('{"coreReady":true}'); };\nif (document.documentElement) start(); else { const observer = new MutationObserver(() => { if (document.documentElement) { observer.disconnect(); start(); } }); observer.observe(document, {childList:true}); }` : ""}
})();`;

/** 非特权媒体报告，只发送聚合布尔状态，不接受播放控制 */
const MEDIA_BOOTSTRAP = `(() => {
  if (location.protocol !== 'https:' || !(location.hostname === 'bilibili.com' || location.hostname.endsWith('.bilibili.com'))) return;
  if (window === top) {
    let last = false;
    const check = () => {
      const active = !!document.querySelector('.bpx-state-webscreen,.bpx-state-fullscreen,.bpx-player-container[data-screen="web"],.bpx-player-container[data-screen="full"]');
      if (last === active) return;
      last = active;
      try { carbonvMedia(JSON.stringify({ webFullscreen: active })); } catch {}
    };
    addEventListener('DOMContentLoaded', () => {
      const observer = new MutationObserver(check);
      const bind = () => {
        observer.disconnect();
        const nodes = new Set([document.documentElement, document.body]);
        for (const video of document.querySelectorAll('video'))
          for (let node=video.parentElement;node;node=node.parentElement) nodes.add(node);
        for (const node of nodes) observer.observe(node, {attributeFilter:['class','data-screen']});
        check();
      };
      document.addEventListener('loadedmetadata', bind, true);
      bind();
      addEventListener('pagehide', () => observer.disconnect(), {once:true});
    }, {once:true});
  }
  const report = () => {
    const playing = [...document.querySelectorAll('video,audio')].some(v => !v.paused && !v.ended);
    try { carbonvMedia(JSON.stringify({ playing })); } catch {}
  };
  for (const name of ['play','playing','pause','ended','emptied']) document.addEventListener(name, report, true);
  addEventListener('pagehide', () => { try { carbonvMedia('{"playing":false}'); } catch {} });
})();`;

/** 在首次导航之前注册 CDP 主世界注入，支持同进程和跨进程子框架 */
export class BilikitLoader {
  private scripts = new Map<string, string>();
  private mediaContexts = new Map<string, boolean>();
  private sessions = new Set<string>();
  private source = "";
  private baseSource = "";
  private songSource = "";
  private registration: Promise<void> = Promise.resolve();
  private contents: WebContents;
  private registrationFailed = true;
  private disposed = false;
  private listening = false;
  version = "unavailable";
  loaded = false;

  /**
   * 创建本地脚本加载器
   * @param contents - 无 Node 权限的独立网页
   * @param reportMedia - 已验证网页上下文的媒体布尔事件
   * @param reportSong - 当前网页曲目事件
   * @param protectionChanged - 主文档保护失效或注册完成后的主进程回调
   * @param webFullscreen - 网页全屏状态，只用于悬浮按钮显隐
   */
  constructor(
    contents: WebContents,
    private reportMedia: (playing: boolean) => void,
    private reportSong: (event: unknown) => void = () => {},
    private protectionChanged: (protectedAudio: boolean) => void = () => {},
    private webFullscreen: (active: boolean) => void = () => {},
  ) {
    this.contents = contents;
    contents.debugger.on("detach", this.onDetached);
  }

  /** 主文档已注册保护脚本且调试连接仍有效，与 Core 总开关和存活报告无关 */
  get audioProtected(): boolean {
    return (
      !this.disposed &&
      !this.registrationFailed &&
      !this.contents.isDestroyed() &&
      this.contents.debugger.isAttached() &&
      this.scripts.has("")
    );
  }

  /** 调试器丢失后立即通知主进程静音，旧注册标识不能继续作为保护凭据 */
  private readonly onDetached = (): void => {
    this.registrationFailed = true;
    this.loaded = false;
    this.scripts.clear();
    this.sessions.clear();
    this.mediaContexts.clear();
    if (!this.disposed) this.protectionChanged(false);
  };

  /**
   * 注册主世界脚本并挂接跨进程框架
   * @param enabled - 永久与临时开关计算结果
   * @param noLogin - 免登录增强设置
   */
  install(enabled: boolean, noLogin: boolean, song: BilibiliSongPage | null = null): Promise<void> {
    const task = this.registration.then(() => this.installNow(enabled, noLogin, song));
    this.registration = task.catch(() => {});
    return task;
  }

  /** 按串行顺序替换脚本，避免快速切换开关产生旧注册残留 */
  private async installNow(
    enabled: boolean,
    noLogin: boolean,
    song: BilibiliSongPage | null,
  ): Promise<void> {
    const wc = this.contents;
    if (this.disposed || wc.isDestroyed()) return;
    try {
      if (enabled) {
        const core = readCore();
        this.version = core.manifest.version;
        this.source = coreBootstrap(core.source, true, noLogin) + MEDIA_BOOTSTRAP;
      } else this.source = coreBootstrap("", false, false) + MEDIA_BOOTSTRAP;
      this.baseSource = this.source;
      this.songSource = biliSongBootstrap(song);
      this.source += noiseLimiterBootstrap() + this.songSource;
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach("1.3");
      }
      if (!this.listening) {
        this.listening = true;
        wc.debugger.on("message", async (_event, method, params, sessionId) => {
          try {
            if (method === "Target.attachedToTarget") {
              const id = params.sessionId as string;
              if (params.targetInfo.type === "iframe") {
                this.sessions.add(id);
                await this.register(id);
                await wc.debugger.sendCommand(
                  "Target.setAutoAttach",
                  { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
                  id,
                );
              }
              await wc.debugger.sendCommand("Runtime.runIfWaitingForDebugger", {}, id);
            } else if (method === "Target.detachedFromTarget") {
              this.clearMediaContexts(params.sessionId);
              this.sessions.delete(params.sessionId);
              this.scripts.delete(params.sessionId);
            } else if (
              method === "Runtime.bindingCalled" &&
              params.name === "carbonvMedia" &&
              isBilibiliUrl(wc.getURL())
            ) {
              const value = JSON.parse(params.payload);
              if (value.audioEffect) reportBrowserEffect(value.audioEffect);
              if (value.song && !sessionId) this.reportSong(value.song);
              if (typeof value.webFullscreen === "boolean" && !sessionId)
                this.webFullscreen(value.webFullscreen);
              if (value.coreReady === true) this.loaded = true;
              if (typeof value.playing === "boolean") {
                this.mediaContexts.set(
                  `${sessionId ?? ""}/${params.executionContextId}`,
                  value.playing,
                );
                this.reportMedia(this.isMediaPlaying());
              }
            } else if (method === "Runtime.executionContextsCleared") {
              this.clearMediaContexts(sessionId ?? "");
            } else if (method === "Runtime.executionContextDestroyed") {
              this.mediaContexts.delete(`${sessionId ?? ""}/${params.executionContextId}`);
              this.reportMedia(this.isMediaPlaying());
            } else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
              coreLog.debug("B 站页面脚本报告错误", sessionId ?? "main");
            }
          } catch (error) {
            coreLog.warn("B 站框架注入或媒体桥接失败", error);
          }
        });
      }
      for (const session of ["", ...this.sessions]) await this.register(session);
      await wc.debugger.sendCommand("Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
      });
      this.loaded = false;
      this.registrationFailed = false;
      if (!this.disposed) this.protectionChanged(this.audioProtected);
      coreLog.info("B 站提前注入已注册", { enabled, version: this.version });
    } catch (error) {
      this.loaded = false;
      this.registrationFailed = true;
      if (!this.disposed) this.protectionChanged(false);
      coreLog.error("B 站提前注入失败，保持音频保护门控", error);
    }
  }

  /** 参数变化只更新音频节点及后续文档脚本，不重载当前视频 */
  updateAudioEffects(): Promise<void> {
    const task = this.registration.then(async () => {
      if (this.disposed || this.contents.isDestroyed()) return;
      const source = noiseLimiterBootstrap();
      this.source = this.baseSource + source + this.songSource;
      for (const session of ["", ...this.sessions]) await this.register(session);
      await Promise.allSettled(
        this.contents.mainFrame.framesInSubtree.map((frame) =>
          frame
            .executeJavaScript(
              `window.__carbonvDynamics ? (window.__carbonvDynamics.update(${JSON.stringify(effectiveDynamics())}),true) : false`,
              true,
            )
            .then((ready) => (ready ? undefined : frame.executeJavaScript(source, true))),
        ),
      );
      this.registrationFailed = false;
      if (!this.disposed) this.protectionChanged(this.audioProtected);
    });
    this.registration = task.catch((error) => {
      this.registrationFailed = true;
      if (!this.disposed) this.protectionChanged(false);
      coreLog.warn("网页音效更新失败", error);
    });
    return task;
  }

  /**
   * 在指定 CDP 会话移除旧脚本并注册新文档脚本
   * @param sessionId - 主框架为空，子框架使用 CDP Session ID
   */
  private async register(sessionId: string): Promise<void> {
    const wc = this.contents;
    await wc.debugger.sendCommand("Page.enable", {}, sessionId || undefined);
    await wc.debugger.sendCommand("Runtime.enable", {}, sessionId || undefined);
    await wc.debugger.sendCommand(
      "Runtime.addBinding",
      { name: "carbonvMedia" },
      sessionId || undefined,
    );
    const old = this.scripts.get(sessionId);
    this.scripts.delete(sessionId);
    if (old)
      await wc.debugger.sendCommand(
        "Page.removeScriptToEvaluateOnNewDocument",
        { identifier: old },
        sessionId || undefined,
      );
    const result = await wc.debugger.sendCommand(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: this.source },
      sessionId || undefined,
    );
    this.scripts.set(sessionId, result.identifier);
  }

  /** 聚合所有仍存活网页文档的媒体状态 */
  isMediaPlaying(): boolean {
    return [...this.mediaContexts.values()].some(Boolean);
  }

  /**
   * 文档或跨进程框架销毁时删除其媒体状态，生命周期限制集合大小
   * @param sessionId - 文档所属 CDP 会话
   */
  private clearMediaContexts(sessionId: string): void {
    for (const key of this.mediaContexts.keys())
      if (key.startsWith(`${sessionId}/`)) this.mediaContexts.delete(key);
    this.reportMedia(this.isMediaPlaying());
  }

  /** 销毁视图时释放调试器与所有脚本注册 */
  dispose(): void {
    this.disposed = true;
    this.registrationFailed = true;
    this.contents.debugger.removeListener("detach", this.onDetached);
    if (this.contents.debugger.isAttached()) this.contents.debugger.detach();
    this.mediaContexts.clear();
    this.scripts.clear();
    this.sessions.clear();
  }
}
