import { toRaw } from "vue";
import type { BilibiliSongMetadataEvent } from "@shared/types/bilibili";
import { useMediaStore } from "@/stores/media";
import { queue, updateQueueTracks } from "@/stores/queue";
import { canRequestNow, schoolState } from "@/stores/school";

/**
 * 封面仅补充当前代次，更新队列已有项而不重新插入已清理的歌曲
 * @param event - 主进程公开元数据
 * @param isCurrent - 当前播放所有者检查
 * @returns 是否应用到当前曲目
 */
export const applyBilibiliSongMetadata = (
  event: BilibiliSongMetadataEvent,
  isCurrent: (event: BilibiliSongMetadataEvent) => boolean,
): boolean => {
  if (!canRequestNow() || event.generation !== schoolState.value.generation || !isCurrent(event))
    return false;
  const media = useMediaStore();
  const current = media.track;
  if (
    !current ||
    current.source !== "bilibili" ||
    event.track.source !== "bilibili" ||
    current.id !== event.track.id
  )
    return false;
  const track = {
    ...current,
    title: event.track.title,
    artists: event.track.artists,
    album: event.track.album,
    cover: event.track.cover,
    coverOriginal: event.track.coverOriginal,
    duration: event.track.duration || current.duration,
  };
  media.setTrack(track);
  if (queue.value.some((item) => item.id === track.id)) updateQueueTracks([track]);
  window.api.nowPlaying.update({
    track: toRaw(track),
    lyric: toRaw(media.parsedLyric),
    source: toRaw(media.activeLyric),
  });
  return true;
};
