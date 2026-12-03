import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir, release } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { assessAudio, findSleepBoundary, pcmStats, summarize, makeWave } from "./evidence.mjs";

// 控制器校验和复制 ASAR 原始字节，不展开 Electron 的虚拟文件系统
process.noAsar = true;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
const checkOnly = process.argv.includes("--check");
const input = checkOnly ? null : createInterface({ input: process.stdin, output: process.stdout });
const checks = Object.fromEntries(
  ["nativeCutoff", "speaker", "sleep", "account", "multipleDpi", "installer"].map((key) => [
    key,
    { status: "unverified" },
  ]),
);
const report = {
  version: manifest.version,
  sourceCommit: manifest.commit,
  kitCommit: manifest.kitCommit,
  mode: checkOnly ? "preflight" : "field",
  windows: release(),
  startedAt: Date.now(),
  checks,
};
let working, child, socket, nativeCapture, pilot, client;
let serial = 0;

/**
 * 仅提示用户本人操作，跳过不算通过
 * @param text - 验收问题
 */
const ask = async (text) => (await input.question(`${text} [y/s] `)).trim().toLowerCase() === "y";
/**
 * 校验固定程序与原生模块，避免对未知版本给出结论
 * @param file - 固定程序路径
 */
const digest = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
/** 为本次本地调试分配空闲端口 */
const freePort = async () => {
  const server = createServer();
  await new Promise((done, reject) => server.listen(0, "127.0.0.1", done).once("error", reject));
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
};
const port = await freePort();
/** 读取本次本地调试目标，不允许连接其他电脑 */
const targets = async () =>
  fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) }).then((r) =>
    r.json(),
  );
/**
 * 连接指定页面，命令、超时和页面关闭共用同一取消屏障
 * @param url - 本次测试页面的调试地址
 */
const connect = async (url) => {
  const ws = new WebSocket(url);
  await new Promise((done, reject) => {
    ws.addEventListener("open", done, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const requests = new Map();
  ws.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    const receiver = requests.get(message.id);
    if (!receiver) return;
    if (message.error) receiver.reject(new Error(message.error.message));
    else receiver.resolve(message.result);
  });
  ws.addEventListener("close", () => {
    for (const receiver of requests.values()) receiver.reject(new Error("验收页面已关闭"));
    requests.clear();
  });
  return {
    ws,
    /**
     * 执行受信页面表达式，只返回指定纯数据
     * @param expression - 受控验证表达式
     */
    async evaluate(expression) {
      const id = ++serial;
      let timer;
      try {
        const result = await new Promise((done, reject) => {
          requests.set(id, { resolve: done, reject });
          timer = setTimeout(() => reject(new Error("验收命令超时")), 15_000);
          ws.send(
            JSON.stringify({
              id,
              method: "Runtime.evaluate",
              params: { expression, awaitPromise: true, returnByValue: true, userGesture: true },
            }),
          );
        });
        if (result.exceptionDetails) throw new Error("网页验证表达式执行失败");
        return result.result?.value;
      } finally {
        clearTimeout(timer);
        requests.delete(id);
      }
    },
  };
};
/** 仅启动隔离副本；清除外层便携启动器和 Node 模式环境 */
const launch = async () => {
  const env = { ...process.env };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "PORTABLE_EXECUTABLE_DIR",
    "PORTABLE_EXECUTABLE_FILE",
    "SPLAYER_PORTABLE",
  ])
    delete env[key];
  child = spawn(
    join(working, "app/Cplayer.exe"),
    [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1"],
    { env, stdio: "ignore" },
  );
  const expected = pathToFileURL(
    join(working, "app/resources/app.asar/out/renderer/index.html"),
  ).href.toLowerCase();
  let stage = "发现主界面";
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const available = await targets();
      report.bootTargets = available.map((p) => ({
        type: p.type,
        file: p.url.startsWith("file:"),
        expected: p.url.toLowerCase().startsWith(expected),
      }));
      const page = available.find(
        (p) =>
          p.type === "page" &&
          p.url.startsWith("file:///") &&
          p.url.split("#")[0].endsWith("/resources/app.asar/out/renderer/index.html"),
      );
      if (page) {
        const file = fileURLToPath(page.url);
        const archive = file.slice(0, file.indexOf(".asar") + 5);
        assert.equal(
          (await realpath(archive)).toLowerCase(),
          (await realpath(join(working, "app/resources/app.asar"))).toLowerCase(),
          "调试目标不属于测试副本",
        );
        client = await connect(page.webSocketDebuggerUrl);
        socket = client.ws;
        stage = "验证隔离配置路径";
        const path = await client.evaluate(
          "window.api?.config?.persistenceStatus().then(s=>s.path)",
        );
        assert.equal(
          (await realpath(path)).toLowerCase(),
          (
            await realpath(join(working, "app/UserData/app-data/config/settings.json"))
          ).toLowerCase(),
          "未进入隔离测试数据目录",
        );
        stage = "等待应用挂载";
        for (let i = 0; i < 100; i++) {
          if (
            await client.evaluate(
              "!document.getElementById('app-loading') && !!document.querySelector('.player-shell')",
            )
          )
            return;
          await delay(100);
        }
      }
    } catch (error) {
      report.bootError = `${stage}: ${error.message}`.slice(0, 240);
      socket?.close();
    }
    if (child.exitCode != null) throw new Error("测试副本提前退出");
    await delay(1000);
  }
  throw new Error(
    `测试副本无法就绪: ${report.bootError ?? stage}; targets=${JSON.stringify(report.bootTargets)}`,
  );
};
/** 停止本工具拥有的进程树，不按进程名称终止用户的播放器 */
const closeApp = async () => {
  try {
    await client?.evaluate("window.api.window.quit()");
  } catch {
    /* 退出会先关闭调试通道 */
  }
  socket?.close();
  for (let i = 0; child && child.exitCode == null && i < 40; i++) await delay(250);
  if (child && child.exitCode == null) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* 进程可能已经自行退出 */
    }
  }
  child = undefined;
  client = undefined;
  socket = undefined;
};
/** 从验收包加载采集模块，避免 DLL 文件锁阻止临时登录目录删除 */
const captureModule = () =>
  createRequire(import.meta.url)(join(root, "app/resources/native/audio-capture.node"));
/** 采集默认设备的数字回采，只保留数量和 RMS */
const capture = async () => {
  nativeCapture = new (captureModule().AudioCaptureSession)();
  let timer;
  try {
    return await new Promise((done, reject) => {
      timer = setTimeout(() => reject(new Error("系统回采未结束")), 8000);
      nativeCapture.start({ source: "system", durationMs: 3000 }, (event) => {
        if (event.eventType === "done") done(pcmStats(event.data));
        if (event.eventType === "error") reject(new Error(event.errorCode ?? "capture-failed"));
      });
    });
  } finally {
    clearTimeout(timer);
    nativeCapture.cancel();
    nativeCapture = undefined;
  }
};
/** 只在测试副本中创建真实上海分钟边界并播放低幅度本地音源 */
const startBreak = async () => {
  const now = Date.now(),
    endAt = Math.ceil((now + 90_000) / 60_000) * 60_000;
  const time = (stamp) => new Date(stamp + 8 * 3600_000).toISOString().slice(11, 16);
  const row = {
    id: "field",
    name: "现场验收",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    startTime: time(now - 60_000),
    endTime: time(endAt),
    enabled: true,
    autoPlayFirstRequest: false,
  };
  await client.evaluate(
    `(async()=>{const s=await window.api.school.get();await window.api.school.configure({...s.config,enabled:false,scheduleEnabled:true,breaks:[${JSON.stringify(row)}],specialDates:{},disabledDates:[]});})()`,
  );
  for (let i = 0; i < 100; i++) {
    const state = await client.evaluate("window.api.school.get()");
    if (state.phase === "BREAK" && !state.pendingClear) break;
    await delay(100);
  }
  const id = `carbonv.field-${Date.now()}`;
  const track = {
    id: "field-tone",
    source: "local",
    path: join(working, "tone.wav"),
    title: "现场验收测试音",
    artists: [],
    duration: 300000,
  };
  const plugin = join(working, `${id}.js`);
  await writeFile(
    plugin,
    `/**\n * @id ${id}\n * @name Field Test\n * @version 1.0.0\n * @apiLevel 6\n * @grant control\n */\ncplayer.register({});cplayer.player.playTrack(${JSON.stringify(track)});`,
  );
  const installed = await client.evaluate(`window.api.plugins.install(${JSON.stringify(plugin)})`);
  assert.equal(installed.ok, true, "测试音入队失败");
  for (let i = 0; i < 100; i++) {
    if ((await client.evaluate("window.api.player.getStatus()")).data.state === "playing") break;
    await delay(100);
  }
  assert.equal((await client.evaluate("window.api.player.getStatus()")).data.state, "playing");
  return endAt;
};
/** 在查询调度器之前读取原生状态，避免 getter 补偿掩盖未执行的恢复 */
const inspectCutoff = async () => {
  const native = await client.evaluate("window.api.player.getStatus()");
  const snapshot = await client.evaluate("window.api.school.get()");
  const late = await client.evaluate("window.api.player.play()");
  const queue = await client.evaluate(
    `(async()=>{const db=await new Promise((ok,fail)=>{const r=indexedDB.open('splayer');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error)});try{return await new Promise((ok,fail)=>{const tx=db.transaction('queue','readonly'),s=tx.objectStore('queue'),a=s.get('playList'),b=s.get('originalPlayList');tx.oncomplete=()=>ok({count:a.result?.length,originalEmpty:b.result==null});tx.onerror=()=>fail(tx.error)})}finally{db.close()}})()`,
  );
  return {
    stopped: native.data.state === "stopped",
    phase: snapshot.phase,
    pendingClear: snapshot.pendingClear,
    lateBlocked: late.success === false,
    queueEmpty: queue.count === 0 && queue.originalEmpty,
  };
};
/** 只读取电源事件时间和事件类型，不导出系统日志消息 */
const powerEvents = () => {
  const script = `$ErrorActionPreference='Stop';try{@(Get-WinEvent -FilterHashtable @{LogName='System';StartTime=[DateTime]::Parse('${new Date(report.startedAt).toISOString()}');ProviderName=@('Microsoft-Windows-Kernel-Power','Microsoft-Windows-Power-Troubleshooter');Id=@(1,42,506,507)} | Select-Object -First 64 | ForEach-Object {@{id=$_.Id;provider=$_.ProviderName;time=$_.TimeCreated.ToUniversalTime().ToString('o')}})|ConvertTo-Json -Compress}catch{if($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*'){'[]'}else{throw}}`;
  const data = JSON.parse(
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: 15_000,
    }),
  );
  return (Array.isArray(data) ? data : [data])
    .filter(Boolean)
    .map((e) => ({ ...e, time: Date.parse(e.time) }));
};
/** 进入 B 站界面，账户只读取登录布尔值 */
const browser = async () => {
  await client.evaluate(
    "(async()=>{const s=await window.api.school.get();await window.api.school.configure({...s.config,scheduleEnabled:false,bilibili:{...s.config.bilibili,enabled:true,retainLogin:true,coreEnabled:false,noLogin:false}});await document.getElementById('app').__vue_app__.config.globalProperties.$router.push('/bilibili');await window.api.bilibili.command('show');})()",
  );
  for (let i = 0; i < 100; i++) {
    const page = (await targets()).find(
      (p) => p.type === "page" && /^https:\/\/(?:www|search)\.bilibili\.com\//.test(p.url),
    );
    if (page) return connect(page.webSocketDebuggerUrl);
    await delay(100);
  }
  throw new Error("B 站页面未就绪");
};
/**
 * 只返回公开导航接口的登录布尔值，不读或导出凭据
 * @param remote - 用户已打开的独立 B 站页面
 */
const loggedIn = async (remote) =>
  remote.evaluate(
    "fetch('https://api.bilibili.com/x/web-interface/nav',{credentials:'include'}).then(r=>r.json()).then(r=>r.code===0 && r.data?.isLogin===true)",
  );

try {
  assert.equal(process.platform, "win32", "此工具需要 Windows x64");
  for (const [file, expected] of Object.entries(manifest.files))
    assert.equal(await digest(join(root, file)), expected, `固定程序摘要不符: ${file}`);
  if (
    !checkOnly &&
    !(await ask("将使用独立测试目录。请关闭其他发声程序并调低系统音量。开始验收？"))
  )
    process.exit(0);
  working = await mkdtemp(join(tmpdir(), "Cplayer-field-"));
  await cp(join(root, "app"), join(working, "app"), {
    recursive: true,
    filter: (file) => relative(join(root, "app"), file).split(sep)[0].toLowerCase() !== "userdata",
  });
  const configuration = join(working, "app/UserData/app-data/config");
  await mkdir(configuration, { recursive: true });
  await writeFile(join(working, "app/.portable"), "");
  await writeFile(join(configuration, "settings.json"), JSON.stringify(manifest.seed));
  await launch();
  report.isolatedProfile = true;
  const devices = await client.evaluate("window.api.player.getOutputDevices()");
  report.outputDevices = devices.data?.length ?? 0;
  if (!checkOnly && report.outputDevices) {
    await writeFile(join(working, "tone.wav"), makeWave(300, 0.05));
    const silence = join(working, "silence.wav");
    await writeFile(silence, makeWave(300, 0));
    // 只维持默认输出设备的回采时钟；应用截止后必须采到真实零样本而非无数据
    pilot = new (createRequire(import.meta.url)(
      join(root, "app/resources/native/audio-engine.node"),
    ).AudioPlayer)();
    pilot.setVolume(0);
    await pilot.load(silence, true);
    const endAt = await startBreak();
    const heard = await ask("当前应有轻微测试音，是否确实听到？");
    let before;
    try {
      before = await capture();
    } catch {
      before = { samples: 0, rms: null };
    }
    console.log(
      `请等待上课硬截止：${new Date(endAt + 8 * 3600_000).toISOString().slice(11, 19)}（上海时间）`,
    );
    while (Date.now() < endAt + 700) await delay(100);
    const state = await inspectCutoff();
    let after;
    try {
      after = await capture();
    } catch {
      after = { samples: 0, rms: null };
    }
    const audio = assessAudio(before, after);
    checks.nativeCutoff = {
      ...audio,
      state,
      status:
        state.stopped &&
        state.phase === "CLASS" &&
        !state.pendingClear &&
        state.lateBlocked &&
        state.queueEmpty
          ? audio.status
          : "failed",
    };
    checks.speaker = heard
      ? {
          status: (await ask("测试音是否在上课时间停止，之后没有再次响起？")) ? "passed" : "failed",
          evidence: "用户现场听觉确认，未测量声学延迟",
        }
      : { status: "unverified", reason: "未确认扬声器实际发声" };
    if (await ask("执行真实睡眠跨上课边界检查？")) {
      const end = await startBreak();
      console.log(
        `请通过开始菜单让电脑睡眠，上海时间 ${new Date(end + 8 * 3600_000).toISOString().slice(11, 19)} 之后唤醒`,
      );
      await input.question("唤醒后按 Enter 继续：");
      const stopped = await client.evaluate(
        "window.api.player.getStatus().then(s=>s.data.state==='stopped')",
      );
      const events = powerEvents(),
        interval = findSleepBoundary(events, end);
      const state = await inspectCutoff();
      checks.sleep = {
        status: interval
          ? stopped &&
            state.stopped &&
            state.phase === "CLASS" &&
            !state.pendingClear &&
            state.lateBlocked &&
            state.queueEmpty
            ? "passed"
            : "failed"
          : "unverified",
        interval,
        stoppedBeforeScheduleQuery: stopped,
        state,
      };
    }
  } else if (!checkOnly) checks.nativeCutoff.reason = "本机没有可用输出端点";
  if (!checkOnly && (await ask("执行本人 B 站登录、重启保留和退出检查？"))) {
    let remote = await browser();
    await input.question("请在测试窗口自行登录 B 站，完成后按 Enter：");
    const login = await loggedIn(remote);
    remote.ws.close();
    await closeApp();
    await launch();
    remote = await browser();
    const retained = await loggedIn(remote);
    await input.question("请在测试窗口自行退出账号，完成后按 Enter：");
    const logout = !(await loggedIn(remote));
    remote.ws.close();
    checks.account = {
      status: login && retained && logout ? "passed" : "failed",
      login,
      retained,
      logout,
    };
  }
  /** 读取本次窗口的真实 Win32 DPI 和显示器，不以网页缩放替代系统证据 */
  const monitor = () => {
    const code = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class FieldMonitor{[DllImport("user32.dll")]public static extern uint GetDpiForWindow(IntPtr h);[DllImport("user32.dll")]public static extern IntPtr MonitorFromWindow(IntPtr h,uint flags);}';$h=(Get-Process -Id ${child.pid}).MainWindowHandle;@{dpi=[FieldMonitor]::GetDpiForWindow($h);monitor=[FieldMonitor]::MonitorFromWindow($h,2).ToInt64().ToString()}|ConvertTo-Json -Compress`;
    return JSON.parse(
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", code], {
        encoding: "utf8",
        timeout: 15000,
      }),
    );
  };
  if (!checkOnly && (await ask("执行真实多显示器与缩放检查？"))) {
    /** 读取当前显示器尺寸与实际网页像素比，不修改设备模拟参数 */
    const dimensions = async () =>
      client.evaluate("({scale:devicePixelRatio,width:screen.width,height:screen.height})");
    await browser().then((remote) => remote.ws.close());
    const first = { ...(await dimensions()), windows: monitor() };
    await input.question(
      "把测试窗口拖到另一缩放比例的显示器，检查 B 站、底栏与设置弹窗后按 Enter：",
    );
    const second = { ...(await dimensions()), windows: monitor() },
      differentScale =
        first.windows.dpi > 0 &&
        second.windows.dpi > 0 &&
        first.windows.dpi !== second.windows.dpi &&
        first.windows.monitor !== second.windows.monitor;
    const correct = await ask("上述页面和弹窗是否没有错位、裁切、遮挡异常？");
    checks.multipleDpi = {
      status: differentScale ? (correct ? "passed" : "failed") : "unverified",
      first,
      second,
      correct,
    };
  }
  if (!checkOnly)
    checks.installer = (await ask(
      "是否已在干净测试机完成同版本安装、升级保留课表、卸载保留数据检查？",
    ))
      ? { status: "passed", evidence: "用户独立测试机人工验收声明，工具未执行安装卸载" }
      : { status: "unverified", reason: "需在干净测试机另行验收，工具不修改正在使用的安装" };
  assert.equal(typeof captureModule().AudioCaptureSession, "function");
  report.preflight = {
    status: "passed",
    isolatedProfile: true,
    captureModule: typeof captureModule().AudioCaptureSession === "function",
  };
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  nativeCapture?.cancel();
  pilot?.stop();
  await closeApp();
  input?.close();
  if (working)
    await rm(working, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(
      () => {
        report.cleanup = "临时目录仍在，请手动删除以清理测试登录状态";
      },
    );
  report.finishedAt = Date.now();
  report.summary = summarize(checks);
  if (report.cleanup || report.error) {
    report.summary.complete = false;
    process.exitCode = 1;
  }
  if (report.summary.failed.length) process.exitCode = 1;
  const output = join(root, `field-result-${Date.now()}.json`);
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  console.log(
    JSON.stringify({
      report: output,
      preflight: report.preflight,
      summary: report.summary,
      error: report.error,
    }),
  );
}
