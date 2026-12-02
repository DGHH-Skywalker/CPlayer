import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { CURRENT_AGREEMENT_VERSION } from "../shared/constants/agreement";

interface Evaluation {
  id?: number;
  error?: { message: string };
  result?: { result?: { value?: unknown }; exceptionDetails?: unknown };
}

/**
 * 在正式便携程序的新配置中读取启动60秒的 app.getAppMetrics 日志
 * @param executable - 待测便携程序
 * @param label - 基线或合并后的样本标识
 * @param configVersion - 对应产品的配置迁移版本
 * @returns 原始内存采样行、取整的工作集和页面启动标记
 */
const sample = async (executable: string, label: string, configVersion: number) => {
  const directory = resolve("dist", "memory-" + label);
  await mkdir(join(directory, "UserData", "app-data", "config"), { recursive: true });
  const target = join(directory, "Cplayer-memory-portable.exe");
  await copyFile(executable, target);
  await writeFile(
    join(directory, "UserData", "app-data", "config", "settings.json"),
    JSON.stringify({
      __configVersion: configVersion,
      system: { onboardingCompleted: true, agreedAgreementVersion: CURRENT_AGREEMENT_VERSION },
    }),
  );
  const child = spawn(target, ["--remote-debugging-port=9335"], { stdio: "ignore" });
  let socket: WebSocket | undefined;
  let serial = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  /**
   * 在本次进程的受信主界面读取有限的测试信息
   * @param expression - 只访问主界面的测试表达式
   * @returns CDP 返回的纯数据
   */
  const evaluate = async (expression: string): Promise<unknown> => {
    const id = ++serial;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise((resolveResult, reject) => {
        pending.set(id, { resolve: resolveResult, reject });
        timer = setTimeout(() => reject(new Error("内存采样 CDP 超时")), 5000);
        socket!.send(
          JSON.stringify({
            id,
            method: "Runtime.evaluate",
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
  try {
    const started = Date.now();
    while (Date.now() - started < 120_000) {
      if (!socket) {
        try {
          const targets = (await fetch("http://127.0.0.1:9335/json/list", {
            signal: AbortSignal.timeout(1000),
          }).then((r) => r.json())) as Array<{ url: string; webSocketDebuggerUrl: string }>;
          const main = targets.find(
            (target) => target.url.startsWith("file:") && target.url.includes("/renderer/"),
          );
          if (main) {
            const connected = new WebSocket(main.webSocketDebuggerUrl);
            await new Promise<void>((ready, reject) => {
              connected.addEventListener("open", () => ready(), { once: true });
              connected.addEventListener("error", () => reject(new Error("无法连接正式程序")), {
                once: true,
              });
            });
            socket = connected;
            socket.addEventListener("message", ({ data }) => {
              const message = JSON.parse(String(data)) as Evaluation;
              if (message.id === undefined) return;
              const handler = pending.get(message.id);
              if (!handler) return;
              if (message.error || message.result?.exceptionDetails)
                handler.reject(new Error("采样界面执行失败"));
              else handler.resolve(message.result?.result?.value);
            });
          }
        } catch {
          /* 便携启动器解压和主窗口初始化期间等待本次进程 */
        }
      }
      try {
        const logs = join(directory, "UserData", "app-data", "logs");
        const names = (await readdir(logs)).filter((name) => name.endsWith(".log"));
        for (const name of names) {
          const contents = await readFile(join(logs, name), "utf8");
          const line = contents.split(/\r?\n/).find((line) => line.includes("内存占用:"));
          if (!line || !socket) continue;
          const parts = [...line.matchAll(/(\d+)MB/g)].map((match) => Number(match[1]));
          assert.ok(parts.length >= 3, "缺少 app.getAppMetrics 进程样本");
          const marks = await evaluate(
            "performance.getEntriesByType('mark').filter(mark=>mark.name.startsWith('carbonv:')).map(({name,startTime})=>({name,startTime}))",
          );
          await evaluate("window.api.window.quit()").catch(() => {});
          return {
            label,
            elapsedMs: Date.now() - started,
            roundedWorkingSetMiB: parts.reduce((a, b) => a + b, 0),
            processes: parts.length,
            raw: line,
            marks,
          };
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await delay(1000);
    }
    throw new Error("正式程序未在两分钟内写入60秒内存样本");
  } finally {
    socket?.close();
    spawnSync("taskkill", ["/IM", "Cplayer.exe", "/T", "/F"], { stdio: "ignore" });
    if (child.pid)
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    await delay(1500);
  }
};

/** 在同一个 Windows runner 上对比固定正式版与候选版本 */
const run = async (): Promise<void> => {
  assert.equal(process.platform, "win32");
  const names = await readdir("dist");
  const portable = names.find((name) => name.endsWith("-portable.exe"));
  assert.ok(portable, "缺少候选便携版");
  const baseline = resolve("dist", "memory-baseline-download.exe");
  const response = await fetch(
    "https://github.com/DGHH-Skywalker/CPlayer/releases/download/v1.4.2/Cplayer-1.4.2-x64-portable.exe",
  );
  assert.ok(response.ok && response.body, "固定内存基线下载失败");
  await pipeline(
    Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>),
    createWriteStream(baseline),
  );
  const digest = createHash("sha256");
  await pipeline(createReadStream(baseline), digest);
  assert.equal(
    digest.digest("hex"),
    "419f291c724f5a5c1b4d1d8622da516acfb420f0f4c4ecd1b0a2b3a9248a414d",
  );
  const before = await sample(baseline, "baseline", 3);
  const after = await sample(resolve("dist", portable), "candidate", 4);
  const result = {
    baselineVersion: "1.4.2",
    candidateVersion: JSON.parse(await readFile("package.json", "utf8")).version,
    before,
    after,
    deltaRoundedMiB: after.roundedWorkingSetMiB - before.roundedWorkingSetMiB,
  };
  await writeFile("dist/memory-comparison.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
};

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
