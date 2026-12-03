/**
 * 校验回采证据，缺少样本或测试前未发声均不能当作截止成功
 * @param before - 截止前样本统计
 * @param after - 截止后样本统计
 * @returns 数字回采结论，不代表扬声器声学测量
 */
export const assessAudio = (before, after) => {
  if (
    ![before, after].every(
      (s) =>
        Number.isSafeInteger(s?.samples) &&
        s.samples >= 8000 &&
        Number.isFinite(s.rms) &&
        s.rms >= 0,
    )
  )
    return { status: "unverified", reason: "缺少有效系统回采样本" };
  if (before.rms < 0.0001) return { status: "unverified", reason: "截止前未确认有效测试信号" };
  const limit = Math.max(0.00003, before.rms * 0.05);
  return { status: after.rms <= limit ? "passed" : "failed", before, after, limit };
};

/**
 * 只承认 Windows 系统日志中跨过课间结束的真实睡眠与恢复配对
 * @param events - 去除消息及用户信息的系统电源事件
 * @param endAt - 课间绝对结束时间
 * @returns 经确认的睡眠区间，没有配对时不推断休眠发生
 */
export const findSleepBoundary = (events, endAt) => {
  const ordered = events.filter((e) => Number.isFinite(e.time)).sort((a, b) => a.time - b.time);
  let suspended;
  for (const event of ordered) {
    if (event.provider === "Microsoft-Windows-Kernel-Power" && [42, 506].includes(event.id))
      suspended = event.time;
    if (
      suspended != null &&
      ((event.provider === "Microsoft-Windows-Power-Troubleshooter" && event.id === 1) ||
        (event.provider === "Microsoft-Windows-Kernel-Power" && event.id === 507))
    ) {
      if (suspended < endAt && event.time >= endAt)
        return { suspendedAt: suspended, resumedAt: event.time };
      suspended = undefined;
    }
  }
  return null;
};

/**
 * 汇总自动证据与人工观察，跳过和未验证不能算作通过
 * @param checks - 验收项目及各自结论
 * @returns 可独立读取的完整性与失败项
 */
export const summarize = (checks) => ({
  complete:
    Object.values(checks).length > 0 && Object.values(checks).every((c) => c.status === "passed"),
  failed: Object.keys(checks).filter((k) => checks[k].status === "failed"),
  outstanding: Object.keys(checks).filter((k) => checks[k].status === "unverified"),
});

/**
 * 从临时目录的默认回采流计算统计量，不保存系统声音原始字节
 * @param buffer - 8kHz 单声道 f32 PCM
 * @returns 样本数量和均方根
 */
export const pcmStats = (buffer) => {
  let energy = 0;
  const samples = Math.floor((buffer?.length ?? 0) / 4);
  for (let i = 0; i < samples; i++) {
    const sample = buffer.readFloatLE(i * 4);
    if (!Number.isFinite(sample)) return { samples: 0, rms: null };
    energy += sample * sample;
  }
  return { samples, rms: samples ? Math.sqrt(energy / samples) : null };
};

/**
 * 生成低幅度测试音或纯零 PCM，让回采有时钟但不制造额外声音
 * @param seconds - 持续秒数
 * @param amplitude - 浮点幅度，零表示静音基准流
 * @returns 标准 44.1kHz 单声道 PCM WAV
 */
export const makeWave = (seconds, amplitude) => {
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > 300 ||
    !Number.isFinite(amplitude) ||
    amplitude < 0 ||
    amplitude > 0.1
  )
    throw new Error("非法测试音参数");
  const frames = 44100 * seconds,
    wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  if (amplitude)
    for (let i = 0; i < frames; i++)
      wav.writeInt16LE(
        Math.round(Math.sin((i * 2 * Math.PI * 440) / 44100) * 32767 * amplitude),
        44 + i * 2,
      );
  return wav;
};
