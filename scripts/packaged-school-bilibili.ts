import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DebugClient, DebugTarget } from "./test-packaged-windows";
import type { SchoolSnapshot } from "../shared/types/school";
interface DebugHooks {
  evaluate<T>(client: DebugClient, expression: string): Promise<T>;
  connect(url: string): Promise<DebugClient>;
  songPage(): Promise<DebugTarget>;
}

/**
 * 真实便携包驱动队列后台音频，并跨过上海绝对分钟边界验证硬截止
 * @param client - 主应用调试连接
 * @param hooks - 既有受信页面与独立音频文档调试工具
 * @returns 公开的后台播放与截止证据，不包含会话凭据
 */
export const verifyBackgroundSchoolPlayback = async (client: DebugClient, hooks: DebugHooks) => {
  const { evaluate, connect } = hooks;
  const now = Date.now();
  const endAt = Math.ceil((now + 90_000) / 60_000) * 60_000;
  /** 将绝对时间格式化为学校的 HH:mm，不依赖 runner 时区 */
  const time = (stamp: number): string =>
    new Date(stamp + 8 * 3_600_000).toISOString().slice(11, 16);
  const row = {
    id: "portable-boundary",
    name: "便携版真实截止验收",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    startTime: time(now - 60_000),
    endTime: time(endAt),
    enabled: true,
    autoPlayFirstRequest: false,
  };
  await evaluate(
    client,
    `(async()=>{const current=await window.api.school.get();await window.api.school.configure({...current.config,enabled:false,scheduleEnabled:true,breaks:[${JSON.stringify(row)}],specialDates:{},disabledDates:[],bilibili:{...current.config.bilibili,enabled:true,biliSongEnabled:true}});const app=document.getElementById('app').__vue_app__;app.config.globalProperties.$pinia._s.get('status').searchOpen=false;await app.config.globalProperties.$router.push('/');})()`,
  );
  let snapshot: SchoolSnapshot | undefined;
  for (let i = 0; i < 100; i++) {
    snapshot = await evaluate(client, "window.api.school.get()");
    if (snapshot?.phase === "BREAK" && !snapshot.pendingClear) break;
    await delay(100);
  }
  assert.equal(snapshot?.phase, "BREAK", "普通模式下自动调度未进入课间");
  assert.equal(snapshot.pendingClear, null);
  const track = {
    id: "bilibili:BV1Y6We6jEPQ:p1",
    source: "bilibili",
    bilibili: { url: "https://www.bilibili.com/video/BV1Y6We6jEPQ/" },
    title: "后台音频与课间截止验收",
    artists: [{ name: "哔哩Song" }],
    duration: 0,
  };
  const pluginPath = resolve("dist/background-playback-probe.js");
  await writeFile(
    pluginPath,
    `/**\n * @id carbonv.background-acceptance\n * @name Background Acceptance\n * @version 1.0.0\n * @apiLevel 6\n * @grant control\n */\ncplayer.register({});\ncplayer.player.playTrack(${JSON.stringify(track)});`,
  );
  const installed = await evaluate<{ ok: boolean; error?: string }>(
    client,
    `window.api.plugins.install(${JSON.stringify(pluginPath)})`,
  );
  assert.equal(installed.ok, true, installed.error);
  const page = await hooks.songPage();
  const song = await connect(page.webSocketDebuggerUrl);
  try {
    let ready = false;
    for (let i = 0; i < 200; i++) {
      const status = await evaluate<{
        playing: boolean;
        cover?: string;
        source?: string;
        path: string;
      }>(
        client,
        `(()=>{const app=document.getElementById('app').__vue_app__,pinia=app.config.globalProperties.$pinia;return{playing:pinia._s.get('status').state==='playing',cover:pinia._s.get('media').track?.cover,source:pinia._s.get('media').track?.source,path:app.config.globalProperties.$router.currentRoute.value.path}})()`,
      );
      if (status.playing && status.cover && status.source === "bilibili") {
        assert.equal(status.path, "/", "播放网页歌曲不应强制切走当前页面");
        ready = true;
        break;
      }
      await delay(100);
    }
    assert.ok(ready, "正式包的后台歌曲或视频封面未就绪");
    const artwork = await evaluate<{
      cover: string;
      album: string;
      naturalWidth: number;
      snapshot: string;
    }>(
      client,
      `(async()=>{const track=document.getElementById('app').__vue_app__.config.globalProperties.$pinia._s.get('media').track;const image=new Image();image.src=track.cover;await image.decode();return{cover:track.cover,album:track.album?.cover,naturalWidth:image.naturalWidth,snapshot:(await window.api.nowPlaying.requestSnapshot()).track?.cover}})()`,
    );
    assert.equal(artwork.album, artwork.cover);
    assert.equal(artwork.snapshot, artwork.cover);
    assert.ok(artwork.naturalWidth > 0 && artwork.naturalWidth <= 300);
    /** 读取音频实际时钟和页面可见性，不用UI图标替代播放证据 */
    const inspect = () =>
      evaluate<{ paused: boolean; time: number; visibility: string }>(
        song,
        `(()=>{const video=document.querySelector('video');return{paused:video.paused,time:video.currentTime,visibility:document.visibilityState}})()`,
      );
    const before = await inspect();
    await evaluate(
      client,
      `(async()=>{const app=document.getElementById('app').__vue_app__,status=app.config.globalProperties.$pinia._s.get('status');status.searchOpen=true;await new Promise(done=>setTimeout(done,300));const input=document.querySelector('[role="dialog"] input');if(input){input.value='搜索其他歌曲';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();}await window.api.bilibili.command('navigate','https://search.bilibili.com/all?keyword=其他歌曲');await window.api.bilibili.command('hide');status.searchOpen=false;})()`,
    );
    await delay(650);
    const afterSearch = await inspect();
    assert.equal(afterSearch.paused, false);
    assert.equal(afterSearch.visibility, "visible");
    assert.ok(afterSearch.time > before.time + 0.2, "搜索或浏览导航干扰了后台音乐");
    await evaluate(client, "window.api.player.pause()");
    await delay(150);
    await evaluate(client, "window.api.player.seek(5000)");
    await delay(350);
    const pausedSeek = await inspect();
    assert.equal(pausedSeek.paused, true);
    assert.ok(Math.abs(pausedSeek.time - 5) < 0.2, "暂停定位未生效");
    await evaluate(client, "window.api.player.play()");
    await delay(500);
    assert.equal((await inspect()).paused, false);
    await evaluate(client, "window.api.window.minimize()");
    await delay(600);
    const minimized = await inspect();
    assert.equal(minimized.paused, false);
    assert.equal(minimized.visibility, "visible");
    assert.ok(minimized.time > pausedSeek.time + 0.2);
    let ended: SchoolSnapshot | undefined;
    while (Date.now() < endAt + 15_000) {
      ended = await evaluate(client, "window.api.school.get()");
      if (ended?.phase === "CLASS" && !ended.pendingClear) break;
      await delay(250);
    }
    assert.equal(ended?.phase, "CLASS", "真实分钟边界未自动进入CLASS");
    assert.equal(ended.pendingClear, null, "队列可靠清空未确认");
    const cutoffAt = Date.now();
    const targets = (await fetch("http://127.0.0.1:9333/json/list").then((response) =>
      response.json(),
    )) as DebugTarget[];
    assert.ok(
      !targets.some((target) => target.webSocketDebuggerUrl === page.webSocketDebuggerUrl),
      "上课后后台媒体文档仍然存在",
    );
    const cleared = await evaluate<{
      track: unknown;
      playIndex: number;
      state: string;
      list: unknown[];
      original: unknown;
      originalKeys: number;
      playback: { success: boolean };
    }>(
      client,
      `(async()=>{const pinia=document.getElementById('app').__vue_app__.config.globalProperties.$pinia;const database=await new Promise((ok,fail)=>{const request=indexedDB.open('splayer');request.onsuccess=()=>ok(request.result);request.onerror=()=>fail(request.error)});const values=await new Promise((ok,fail)=>{const transaction=database.transaction('queue','readonly'),store=transaction.objectStore('queue'),a=store.get('playList'),b=store.get('originalPlayList'),c=store.count('originalPlayList');transaction.oncomplete=()=>ok({list:a.result,original:b.result,originalKeys:c.result});transaction.onerror=()=>fail(transaction.error)});database.close();return{...values,track:pinia._s.get('media').track,playIndex:pinia._s.get('status').playIndex,state:pinia._s.get('status').state,playback:await window.api.player.play()}})()`,
    );
    assert.equal(cleared.track, null);
    assert.equal(cleared.playIndex, -1);
    assert.equal(cleared.state, "stopped");
    assert.deepEqual(cleared.list, []);
    assert.equal(cleared.original, undefined);
    assert.equal(cleared.originalKeys, 0, "随机播放备份键没有从存储中删除");
    assert.equal(cleared.playback.success, false);
    await evaluate(client, "window.api.plugins.uninstall('carbonv.background-acceptance')");
    const report = {
      backgroundAudio: true,
      artwork,
      before,
      afterSearch,
      pausedSeek,
      minimized,
      scheduledEnd: endAt,
      clearAcknowledgedAt: cutoffAt,
      clearLatencyMs: cutoffAt - endAt,
      classPhase: ended.phase,
      persistedQueueEmpty: true,
      noOldResume: true,
      mainModeEnabled: ended.config.enabled,
      automaticScheduleEnabled: ended.config.scheduleEnabled,
    };
    await writeFile("dist/background-school-acceptance.json", JSON.stringify(report, null, 2));
    return report;
  } finally {
    song.socket.close();
  }
};
