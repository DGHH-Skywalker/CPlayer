import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, WebContentsView, session, webContents } from "electron";
import { BilibiliSongPlayback } from "../electron/main/services/bilibiliSongPlayback";
import { registerDynamics, removeDynamics } from "../electron/main/services/audioEffects";
import { DEFAULT_DYNAMICS } from "../shared/types/audioEffects";
import { defaultSchoolConfig } from "../shared/school/schedule";
import { createBilibiliSong } from "../shared/bilibiliSong";
import { BILIBILI_PARTITION } from "../shared/constants/bilibili";
import { readBilibiliSongFromPage } from "../electron/main/services/bilibiliSongMetadata";
import type { BilibiliSongEvent } from "../shared/types/bilibili";

const profile = mkdtempSync(join(tmpdir(), "carbonv-background-"));
app.setPath("userData", profile);
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
setTimeout(() => {
  console.error("后台媒体验收超时");
  app.exit(1);
}, 45_000).unref();

/** 等待真实音频时钟和页面报告，不以固定等待代替就绪 */
const until = async (test: () => boolean | Promise<boolean>, message: string): Promise<void> => {
  for (let i = 0; i < 100; i++) {
    if (await test()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(message);
};

/** 真实 Chromium 后台音频与校园截止夹具，不访问账号或远端媒体 */
const run = async (): Promise<void> => {
  await app.whenReady();
  const dedicated = session.fromPartition(BILIBILI_PARTITION);
  await dedicated.protocol.handle("https", (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/tone.wav") {
      const frames = 240000,
        wav = Buffer.alloc(44 + frames * 2);
      wav.write("RIFF");
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(16000, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(frames * 2, 40);
      for (let i = 0; i < frames; i++)
        wav.writeInt16LE(Math.round(Math.sin((i * 2 * Math.PI * 440) / 8000) * 20000), 44 + i * 2);
      const range = request.headers.get("range")?.match(/^bytes=(\d+)-(\d*)$/),
        start = range ? Number(range[1]) : 0,
        end = range?.[2] ? Math.min(wav.length - 1, Number(range[2])) : wav.length - 1;
      return new Response(wav.subarray(start, end + 1), {
        status: range ? 206 : 200,
        headers: {
          "content-type": "audio/wav",
          "accept-ranges": "bytes",
          "content-length": String(end - start + 1),
          ...(range ? { "content-range": `bytes ${start}-${end}/${wav.length}` } : {}),
        },
      });
    }
    if (url.pathname.startsWith("/video/"))
      return new Response(
        `<!doctype html><video src="/tone.wav" loop muted></video><script>window.__INITIAL_STATE__={videoData:{bvid:'BV1wHWe68Eh3',title:'页面恢复的旧队列',pic:'https://i0.hdslb.com/bfs/archive/fixture.jpg',owner:{name:'测试音乐'},duration:30}};window.siteNext=0;document.addEventListener('visibilitychange',()=>{if(document.hidden)document.querySelector('video').pause()});addEventListener('ended',()=>{siteNext++;document.querySelector('video').play().catch(()=>{})},true)</script>`,
        { headers: { "content-type": "text/html" } },
      );
    return new Response('<!doctype html><input aria-label="搜索"><h1>独立浏览页</h1>', {
      headers: { "content-type": "text/html" },
    });
  });
  const main = new BrowserWindow({ show: true, width: 1000, height: 700 });
  await main.loadURL('data:text/html,<input aria-label="应用搜索">');
  const browser = new WebContentsView({
    webPreferences: {
      session: dedicated,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  main.contentView.addChildView(browser);
  browser.setBounds({ x: 0, y: 0, width: 800, height: 500 });
  await browser.webContents.loadURL("https://search.bilibili.com/");
  await browser.webContents.executeJavaScript(
    readFileSync(join(app.getAppPath(), "node_modules/localforage/dist/localforage.js"), "utf8") +
      ";void 0",
  );
  const encoding = await browser.webContents.executeJavaScript(`(async()=>{
    const queue=localforage.createInstance({name:'queue-encoding-fixture',storeName:'queue'});
    await queue.setItem('originalPlayList',null);
    const logical=await queue.getItem('originalPlayList');
    const database=await new Promise((ok,fail)=>{const request=indexedDB.open('queue-encoding-fixture');request.onsuccess=()=>ok(request.result);request.onerror=()=>fail(request.error)});
    const raw=await new Promise((ok,fail)=>{const transaction=database.transaction('queue','readonly'),store=transaction.objectStore('queue'),value=store.get('originalPlayList');transaction.oncomplete=()=>ok(value.result);transaction.onerror=()=>fail(transaction.error)});
    database.close();await queue.dropInstance();return{logicalNull:logical===null,rawNullish:raw==null};
  })()`);
  assert.deepEqual(encoding, { logicalNull: true, rawNullish: true });
  const config = {
    ...defaultSchoolConfig.bilibili,
    enabled: true,
    biliSongEnabled: true,
    coreEnabled: false,
    noLogin: false,
  };
  let allowed = true,
    generation = 1;
  const events: BilibiliSongEvent[] = [];
  let recoveredCover: string | undefined;
  registerDynamics("background-fixture", DEFAULT_DYNAMICS);
  const song = new BilibiliSongPlayback({
    allowed: () => allowed,
    generation: () => generation,
    config: () => config,
    temporaryDisabled: () => false,
    beforeStart: () => {},
    surface: (target) => {
      if (!target) return;
      main.contentView.addChildView(target);
      target.setBounds({ x: 0, y: 0, width: 800, height: 500 });
      song.setPresented(true);
    },
    emit: (event) => events.push(event),
    volume: () => 0.4,
    speed: () => 1,
    metadata: async (track) => track,
    pageMetadata: readBilibiliSongFromPage,
    onMetadata: (track) => {
      recoveredCover = track.cover;
    },
  });
  const track = createBilibiliSong("https://www.bilibili.com/video/BV1wHWe68Eh3/", "后台音频");
  await song.play(track, "background", true);
  const wc = webContents.getAllWebContents().find((item) => item.getURL() === track.bilibili!.url)!;
  assert.ok(wc);
  assert.notEqual(wc, browser.webContents);
  await until(() => !!recoveredCover?.includes("fixture.jpg"), "后台页面未恢复旧队列封面");
  await until(
    () => song.current?.state === "playing" && song.current.position > 300,
    "后台音频未开始",
  );
  const inspect = (): Promise<{
    paused: boolean;
    muted: boolean;
    time: number;
    visible: string;
    volume: number;
    speed: number;
    next: number;
  }> =>
    wc.executeJavaScript(
      "({paused:document.querySelector('video').paused,muted:document.querySelector('video').muted,time:document.querySelector('video').currentTime,visible:document.visibilityState,volume:document.querySelector('video').volume,speed:document.querySelector('video').playbackRate,next:window.siteNext})",
    );
  /** 模拟站点可关闭的登录引导，使用真实媒体元素暂停和恢复 */
  const showGuide = () =>
    wc.executeJavaScript(`(() => {
    const mask = document.createElement('div');
    mask.className = 'bili-mini-mask';
    mask.innerHTML = '<div class="bili-mini-content-wp"><button class="bili-mini-close-icon">关闭</button></div>';
    mask.querySelector('button').onclick = () => mask.remove();
    document.querySelector('video').pause();
    document.body.appendChild(mask);
  })()`);
  await showGuide();
  await until(
    async () =>
      !(await wc.executeJavaScript("!!document.querySelector('.bili-mini-mask')")) &&
      !(await inspect()).paused,
    "自动登录引导中断了队列播放",
  );
  await wc.executeJavaScript(`
    document.body.addEventListener("click", () => {
      const video=document.querySelector("video");
      if (video.paused) video.play().catch(()=>{}); else video.pause();
    });
    document.body.style.minHeight="500px";
  `);
  /** 通过 Chromium 发送真实鼠标输入，验证网页手势和主进程门控的配合 */
  const clickVideo = (): void => {
    wc.focus();
    for (const type of ["mouseDown", "mouseUp"] as const)
      wc.sendInputEvent({ type, x: 40, y: 40, button: "left", clickCount: 1 });
  };
  clickVideo();
  await until(() => song.current?.state === "paused" && wc.isAudioMuted(), "网页暂停没有同步");
  await showGuide();
  await new Promise((done) => setTimeout(done, 450));
  assert.ok(
    await wc.executeJavaScript("!!document.querySelector('.bili-mini-mask')"),
    "用户登录窗口被自动关闭",
  );
  assert.equal((await inspect()).paused, true, "登录引导恢复了用户暂停的歌曲");
  await wc.executeJavaScript("document.querySelector('.bili-mini-mask').remove()");
  await wc.executeJavaScript("document.querySelector('video').currentTime=4");
  await until(
    () => song.current?.state === "paused" && song.current.position === 4000,
    "网页暂停定位没有同步",
  );
  await song.control("play", "background");
  await until(() => song.current?.state === "playing", "播放条未恢复网页暂停");
  await song.control("pause", "background");
  await until(() => song.current?.state === "paused", "播放条没有暂停网页");
  clickVideo();
  await until(
    () => song.current?.state === "playing" && !wc.isAudioMuted(),
    "网页不能解除播放条暂停",
  );
  await wc.executeJavaScript("document.querySelector('video').currentTime=6");
  await until(
    () => song.current?.state === "playing" && song.current.position >= 6000,
    "网页播放定位没有同步",
  );
  song.setPresented(false);
  const presented = main.contentView.children.find(
    (child) => child instanceof WebContentsView && child.webContents === wc,
  )!;
  presented.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  const samples: Array<{
    action: string;
    before: Awaited<ReturnType<typeof inspect>>;
    after: Awaited<ReturnType<typeof inspect>>;
    minimized: boolean;
  }> = [];
  for (const action of ["search", "navigate", "hide", "minimize"]) {
    const before = await inspect();
    if (action === "search")
      await main.webContents.executeJavaScript("document.querySelector('input').focus()");
    if (action === "navigate")
      await browser.webContents.loadURL("https://search.bilibili.com/all?keyword=other");
    if (action === "hide") main.hide();
    if (action === "minimize") {
      main.show();
      main.minimize();
    }
    await new Promise((done) => setTimeout(done, 400));
    const after = await inspect();
    assert.equal(after.paused, false, action);
    assert.equal(after.visible, "visible", action);
    assert.ok(after.time > before.time + 0.1, JSON.stringify({ action, before, after }));
    if (action === "minimize" && process.platform === "win32")
      assert.equal(main.isMinimized(), true, "Windows 最小化未实际生效");
    samples.push({ action, before, after, minimized: main.isMinimized() });
  }
  generation++;
  song.reconcileSchoolState();
  await song.control("pause", "background");
  await until(async () => (await inspect()).paused, "用户暂停未生效");
  const paused = await inspect();
  await wc.executeJavaScript(
    "document.querySelector('video').volume=.9;document.querySelector('video').playbackRate=.5;document.querySelector('video').muted=true",
  );
  await until(async () => {
    const v = await inspect();
    return v.volume === 0.4 && v.speed === 1 && !v.muted && v.paused;
  }, "站点参数覆盖了应用播放条");
  await wc.executeJavaScript(
    "window.savedDynamicsStatus=window.__carbonvDynamics.status;window.__carbonvDynamics.status=()=>({enabled:true,error:true});document.querySelector('video').muted=true",
  );
  song.setVolume(0.3);
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await inspect()).muted, true, "不得解除资源故障保护的静音");
  await wc.executeJavaScript(
    "window.__carbonvDynamics.status=()=>({enabled:false,error:true});void 0",
  );
  song.setVolume(0.35);
  await until(async () => {
    const v = await inspect();
    return !v.muted && v.paused;
  }, "显式关闭保护后未恢复音量或错误恢复了播放");
  await wc.executeJavaScript("window.__carbonvDynamics.status=window.savedDynamicsStatus;void 0");
  song.setVolume(0.4);
  await until(async () => !(await inspect()).muted, "恢复正常保护后未恢复应用音量");

  await browser.webContents.loadURL("https://www.bilibili.com/other");
  main.restore();
  main.show();
  await song.control("seek", "background", 3000, "paused-seek");
  await until(
    () => events.some((event) => event.seekId === "paused-seek" && event.seekPhase === "seeked"),
    "暂停定位未确认",
  );
  assert.equal((await inspect()).paused, true);
  assert.ok(Math.abs((await inspect()).time - 3) < 0.05);
  song.setVolume(0.2);
  song.setSpeed(1.25);
  await until(async () => {
    const state = await inspect();
    return state.volume === 0.2 && state.speed === 1.25;
  }, "底栏参数未传到网页歌曲");
  assert.equal((await inspect()).paused, true);
  await song.control("play", "background");
  await until(async () => !(await inspect()).paused, "手动恢复失败");
  await until(
    async () =>
      (await wc.executeJavaScript("window.__carbonvDynamics.status()")).context === "running",
    "手动恢复后音频图未运行",
  );
  const protectedOutput = await wc.executeJavaScript("window.__carbonvDynamics.status()");
  assert.equal(protectedOutput.enabled, true);
  await song.control("seek", "background", 29000, "ending-seek");
  await until(() => events.some((event) => event.state === "ended"), "片尾没有唯一结束");
  assert.equal(events.filter((event) => event.state === "ended").length, 1);
  await until(() => wc.isDestroyed(), "片尾未释放后台媒体文档");
  await song.play(track, "class-cutoff", true);
  const cutoffContents = webContents
    .getAllWebContents()
    .find((item) => item.getURL() === track.bilibili!.url)!;
  await until(() => song.current?.state === "playing", "截止样本未开始");
  allowed = false;
  generation++;
  song.stop();
  assert.ok(cutoffContents.isDestroyed() || cutoffContents.isAudioMuted(), "截止必须同步静音");
  await until(() => cutoffContents.isDestroyed(), "截止后未释放后台载体");
  assert.equal(song.current, null);
  await song.control("play", "class-cutoff");
  assert.equal(song.current, null);
  await assert.rejects(song.play(track, "class-denied", true), /不允许/);
  console.log(
    JSON.stringify({
      success: true,
      electron: process.versions.electron,
      samples,
      paused,
      seekPaused: true,
      pageControls: true,
      volumeSpeed: true,
      protectedOutput,
      uniqueEnd: true,
      classGate: true,
      backgroundReleased: true,
      pageMetadataFallback: true,
      queueStorageEncoding: encoding,
      metrics: app
        .getAppMetrics()
        .map((metric) => ({ type: metric.type, memoryKB: metric.memory.workingSetSize })),
    }),
  );
  removeDynamics("background-fixture");
  browser.webContents.close({ waitForBeforeUnload: false });
  main.destroy();
  await dedicated.clearData();
  app.quit();
};
void run().catch((error) => {
  console.error(error);
  app.exit(1);
});
app.once("quit", () => {
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {}
});
