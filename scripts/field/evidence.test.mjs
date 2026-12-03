import assert from "node:assert/strict";
import { test } from "node:test";
import { assessAudio, findSleepBoundary, summarize, pcmStats, makeWave } from "./evidence.mjs";

test("空回采和原本静音不能冒充音频截止", () => {
  assert.equal(
    assessAudio({ samples: 8000, rms: 0.1 }, { samples: 0, rms: null }).status,
    "unverified",
  );
  assert.equal(
    assessAudio({ samples: 8000, rms: 0 }, { samples: 8000, rms: 0 }).status,
    "unverified",
  );
});
test("有效测试信号停止和仍残留音频分别报告", () => {
  assert.equal(
    assessAudio({ samples: 8000, rms: 0.01 }, { samples: 8000, rms: -1 }).status,
    "unverified",
  );
  assert.equal(
    assessAudio({ samples: 8000, rms: 0.01 }, { samples: 8000, rms: 0.00001 }).status,
    "passed",
  );
  assert.equal(
    assessAudio({ samples: 8000, rms: 0.01 }, { samples: 8000, rms: 0.008 }).status,
    "failed",
  );
});
test("只有真实电源事件跨越绝对边界才算休眠", () => {
  const suspend = { provider: "Microsoft-Windows-Kernel-Power", id: 42, time: 100 };
  const resume = { provider: "Microsoft-Windows-Power-Troubleshooter", id: 1, time: 300 };
  assert.deepEqual(findSleepBoundary([resume, suspend], 200), { suspendedAt: 100, resumedAt: 300 });
  assert.equal(findSleepBoundary([resume], 200), null);
  assert.equal(findSleepBoundary([suspend, resume], 400), null);
  assert.equal(findSleepBoundary([{ ...suspend, provider: "fake" }, resume], 200), null);
});
test("Modern Standby 配对与连续两次睡眠不会跨错区间", () => {
  const event = (id, time) => ({ provider: "Microsoft-Windows-Kernel-Power", id, time });
  assert.deepEqual(findSleepBoundary([event(506, 100), event(507, 300)], 200), {
    suspendedAt: 100,
    resumedAt: 300,
  });
  assert.equal(
    findSleepBoundary([event(42, 100), event(507, 150), event(42, 300), event(507, 400)], 200),
    null,
  );
});
test("缺项和人工未做均不能形成完整通过报告", () => {
  assert.equal(summarize({}).complete, false);
  const result = summarize({
    audio: { status: "passed" },
    sleep: { status: "unverified" },
    account: { status: "failed" },
  });
  assert.equal(result.complete, false);
  assert.deepEqual(result.outstanding, ["sleep"]);
  assert.deepEqual(result.failed, ["account"]);
});
test("原始 PCM 仅转成统计值，异常样本拒绝使用", () => {
  const data = Buffer.alloc(8);
  data.writeFloatLE(0.5);
  data.writeFloatLE(-0.5, 4);
  assert.deepEqual(pcmStats(data), { samples: 2, rms: 0.5 });
  assert.deepEqual(pcmStats(Buffer.alloc(0)), { samples: 0, rms: null });
  data.writeFloatLE(Number.NaN);
  assert.equal(pcmStats(data).samples, 0);
});

test("静音基准流的全部样本确实为零，测试音幅度受限", () => {
  const silent = makeWave(1, 0);
  assert.equal(silent.length, 44 + 44100 * 2);
  assert.equal(silent.toString("ascii", 0, 4), "RIFF");
  assert.equal(silent.readUInt32LE(40), 44100 * 2);
  assert.ok(silent.subarray(44).every((byte) => byte === 0));
  const tone = makeWave(1, 0.05);
  let peak = 0;
  for (let i = 44; i < tone.length; i += 2) peak = Math.max(peak, Math.abs(tone.readInt16LE(i)));
  assert.ok(peak > 0 && peak <= 1639);
  assert.throws(() => makeWave(1, 1));
});
