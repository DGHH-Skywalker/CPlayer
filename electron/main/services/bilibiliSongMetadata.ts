import { session, type WebContents, type Session } from "electron";
import { BILIBILI_PARTITION } from "@shared/constants/bilibili";
import { bilibiliArtwork, createBilibiliSong, parseBilibiliSong } from "@shared/bilibiliSong";
import type { Track } from "@shared/types/player";
import { coreLog } from "@main/utils/logger";
type PublicMetadata = Pick<
  Track,
  "title" | "artists" | "duration" | "cover" | "coverOriginal" | "album"
>;
const cache = new Map<string, { until: number; track: PublicMetadata }>();
let cacheGeneration = 0;

/**
 * 读取有界响应，避免站点错误页或图片占用不受控内存
 * @param response - 专用会话响应
 * @param limit - 最大字节数
 * @returns 完整响应字节
 */
const readBody = async (response: Response, limit: number): Promise<Buffer> => {
  if (!response.ok || !response.body) throw new Error(`B 站元数据响应异常 ${response.status}`);
  const reader = response.body.getReader();
  const blocks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > limit) throw new Error("B 站元数据响应过大");
      blocks.push(next.value);
    }
    return Buffer.concat(blocks, length);
  } finally {
    await reader.cancel().catch(() => {});
  }
};

/**
 * 将公开视频信息合并到轻量曲目，不接受页面或响应提供的其他身份字段
 * @param track - 已规范化的队列曲目
 * @param data - 公开 view 接口数据
 * @returns 带封面、作者与分 P 时长的曲目
 */
const enrich = (track: Track, data: Record<string, unknown>): Track => {
  const art = bilibiliArtwork(data.pic ?? track.coverOriginal ?? track.cover);
  const title =
    typeof data.title === "string"
      ? createBilibiliSong(track.bilibili!.url, data.title).title
      : track.title;
  const page = Number(new URL(track.bilibili!.url).searchParams.get("p") ?? "1");
  const pages = Array.isArray(data.pages) ? data.pages : [];
  const selected = pages.find((item) => item && typeof item === "object" && item.page === page);
  const seconds = selected?.duration ?? (page === 1 ? data.duration : undefined);
  const duration =
    typeof seconds === "number" &&
    Number.isFinite(seconds) &&
    seconds > 0 &&
    seconds < Number.MAX_SAFE_INTEGER / 1000
      ? Math.round(seconds * 1000)
      : track.duration;
  const owner =
    data.owner && typeof data.owner === "object"
      ? (data.owner as { name?: unknown; mid?: unknown })
      : null;
  const artists =
    typeof owner?.name === "string" && owner.name.trim()
      ? [{ name: owner.name.trim().slice(0, 100) }]
      : track.artists;
  return {
    ...track,
    title,
    artists,
    duration,
    ...(art ?? {}),
    album: { ...track.album, name: title, cover: art?.cover ?? track.album?.cover },
  };
};

/**
 * 使用 B 站隔离会话读取公开视频资料，失败保留现有信息且不影响音频
 * @param input - 当前或历史队列中的哔哩Song
 * @param signal - 所属播放任务的取消信号
 * @param sourceSession - 当前文档使用的隔离会话
 * @returns 保留身份与自定义字段的轻量曲目
 */
export const resolveBilibiliSong = async (
  input: Track,
  signal?: AbortSignal,
  sourceSession?: Session,
): Promise<Track> => {
  signal?.throwIfAborted();
  const generation = cacheGeneration;
  const canonical = createBilibiliSong(input.bilibili?.url ?? "", input.title);
  if (input.source !== "bilibili" || input.id !== canonical.id)
    throw new Error("哔哩Song 身份无效");
  const track = {
    ...input,
    ...canonical,
    duration: input.duration,
    artists: input.artists,
    album: input.album,
    cover: bilibiliArtwork(input.coverOriginal ?? input.cover)?.cover,
    coverOriginal: bilibiliArtwork(input.coverOriginal ?? input.cover)?.coverOriginal,
  };
  if (
    track.cover &&
    track.coverOriginal &&
    track.duration > 0 &&
    track.artists.some((artist) => !artist.name.startsWith("哔哩Song"))
  )
    return track;
  const cached = cache.get(track.id);
  if (cached && cached.until > Date.now()) {
    cache.delete(track.id);
    cache.set(track.id, cached);
    return { ...track, ...cached.track };
  }
  cache.delete(track.id);
  try {
    const video = new URL(canonical.bilibili!.url).pathname.split("/").filter(Boolean).at(-1)!;
    const api = new URL("https://api.bilibili.com/x/web-interface/view");
    api.searchParams.set(video.startsWith("av") ? "aid" : "bvid", video.replace(/^av/, ""));
    const dedicated = sourceSession ?? session.fromPartition(BILIBILI_PARTITION);
    const userAgent = dedicated
      .getUserAgent()
      .replace(/\s(?:Electron|Cplayer|carbonv_player|CarbonVPlayer)\/[^\s]+/gi, "");
    const response = await dedicated.fetch(api.toString(), {
      headers: { "User-Agent": userAgent },
      referrerPolicy: "no-referrer",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
        : AbortSignal.timeout(5000),
    });
    const json = JSON.parse((await readBody(response, 1024 * 1024)).toString("utf8"));
    if (
      json.code !== 0 ||
      !json.data ||
      (video.startsWith("av") ? String(json.data.aid) !== video.slice(2) : json.data.bvid !== video)
    )
      throw new Error("B 站公开视频资料不可用");
    signal?.throwIfAborted();
    if (generation !== cacheGeneration) return track;
    const resolved = enrich(track, json.data);
    cache.set(track.id, {
      until: Date.now() + 30 * 60_000,
      track: {
        title: resolved.title,
        artists: resolved.artists,
        duration: resolved.duration,
        cover: resolved.cover,
        coverOriginal: resolved.coverOriginal,
        album: resolved.album,
      },
    });
    if (cache.size > 32) cache.delete(cache.keys().next().value!);
    return resolved;
  } catch (error) {
    signal?.throwIfAborted();
    coreLog.warn(
      "哔哩Song 元数据补充失败，保留当前信息",
      error instanceof Error ? error.message : String(error),
    );
    return track;
  }
};

/**
 * 入队时读取当前页面公开资料，快照只适用于点击时的视频
 * @param contents - 无特权 B 站浏览视图
 * @param signal - 播放任务的取消信号
 * @returns 含安全封面与公开元数据的轻量曲目
 */
export const readBilibiliSongFromPage = async (
  contents: WebContents,
  signal?: AbortSignal,
): Promise<Track> => {
  signal?.throwIfAborted();
  const generation = cacheGeneration;
  const url = contents.getURL();
  let track = createBilibiliSong(url, contents.getTitle());
  try {
    const data = await contents.executeJavaScript(
      `(()=>{const v=window.__INITIAL_STATE__?.videoData;const meta=document.querySelector('meta[property="og:image"]')?.content;const video=document.querySelector('video');return {bvid:v?.bvid,aid:v?.aid,title:v?.title,pic:v?.pic||meta||video?.poster,owner:v?.owner,duration:v?.duration,pages:v?.pages};})()`,
    );
    const id = new URL(track.bilibili!.url).pathname.split("/").filter(Boolean).at(-1)!;
    const same =
      data &&
      typeof data === "object" &&
      (id.startsWith("av") ? String(data.aid) === id.slice(2) : data.bvid === id);
    if (same && parseBilibiliSong(contents.getURL()).id === track.id) track = enrich(track, data);
  } catch {
    /* 页面切换或元数据未就绪时由公开接口补充 */
  }
  signal?.throwIfAborted();
  return generation === cacheGeneration
    ? resolveBilibiliSong(track, signal, contents.session)
    : track;
};

/**
 * 为系统媒体控件读取小封面，不传递账号 Cookie 或任意远端地址
 * @param track - 已解析封面的曲目
 * @param signal - 所属播放任务的取消信号
 * @param sourceSession - 当前文档使用的隔离会话
 * @returns 有界图片字节，失败时保持界面 URL 封面
 */
export const resolveBilibiliArtworkData = async (
  track: Track,
  signal?: AbortSignal,
  sourceSession?: Session,
): Promise<Buffer | undefined> => {
  const generation = cacheGeneration;
  const art = bilibiliArtwork(track.coverOriginal ?? track.cover);
  if (!art || signal?.aborted) return undefined;
  try {
    const dedicated = sourceSession ?? session.fromPartition(BILIBILI_PARTITION);
    const userAgent = dedicated
      .getUserAgent()
      .replace(/\s(?:Electron|Cplayer|carbonv_player|CarbonVPlayer)\/[^\s]+/gi, "");
    const response = await dedicated.fetch(art.cover, {
      headers: { "User-Agent": userAgent },
      referrerPolicy: "no-referrer",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(4000)])
        : AbortSignal.timeout(4000),
    });
    if (!response.headers.get("content-type")?.startsWith("image/")) return undefined;
    const bytes = await readBody(response, 2 * 1024 * 1024);
    return generation === cacheGeneration ? bytes : undefined;
  } catch {
    return undefined;
  }
};

/** 清除网站浏览数据时一并释放公开元数据缓存，不修改音乐队列 */
export const clearBilibiliSongMetadataCache = (): void => {
  cacheGeneration++;
  cache.clear();
};
