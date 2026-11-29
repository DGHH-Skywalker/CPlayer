import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBilibiliSong } from "@shared/bilibiliSong";
import type { Track } from "@shared/types/player";
const mocks = vi.hoisted(() => ({
  allowed: true,
  school: { value: { generation: 4 } },
  media: { track: null as Track | null, parsedLyric: [], activeLyric: null, setTrack: vi.fn() },
  queue: { value: [] as Track[] },
  save: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/stores/media", () => ({ useMediaStore: () => mocks.media }));
vi.mock("@/stores/school", () => ({
  canRequestNow: () => mocks.allowed,
  schoolState: mocks.school,
}));
vi.mock("@/stores/queue", () => ({ queue: mocks.queue, updateQueueTracks: mocks.save }));
import { applyBilibiliSongMetadata } from "./bilibiliSongMetadata";
const base = createBilibiliSong("https://www.bilibili.com/video/BV1wHWe68Eh3/", "MV");
const event = {
  token: "current",
  generation: 4,
  track: {
    ...base,
    cover: "https://i0.hdslb.com/image.jpg@300w_300h_1c.jpg",
    coverOriginal: "https://i0.hdslb.com/image.jpg",
    album: { name: "MV", cover: "https://i0.hdslb.com/image.jpg@300w_300h_1c.jpg" },
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.allowed = true;
  mocks.school.value.generation = 4;
  mocks.media.track = base;
  mocks.queue.value = [base];
  Object.assign(window, { api: { nowPlaying: { update: mocks.update } } });
});
describe("封面迟到回写与课间清理", () => {
  it("只更新已有曲目并同步当前显示、队列持久化与系统曲目信息", () => {
    expect(applyBilibiliSongMetadata(event, () => true)).toBe(true);
    expect(mocks.media.setTrack).toHaveBeenCalledWith(
      expect.objectContaining({ cover: event.track.cover, album: event.track.album }),
    );
    expect(mocks.save).toHaveBeenCalledWith([
      expect.objectContaining({ id: base.id, cover: event.track.cover }),
    ]);
    expect(mocks.update).toHaveBeenCalled();
  });
  it("上课、代次改变、切歌和旧token均拒绝回写", () => {
    mocks.allowed = false;
    expect(applyBilibiliSongMetadata(event, () => true)).toBe(false);
    mocks.allowed = true;
    mocks.school.value.generation = 5;
    expect(applyBilibiliSongMetadata(event, () => true)).toBe(false);
    mocks.school.value.generation = 4;
    expect(applyBilibiliSongMetadata(event, () => false)).toBe(false);
    mocks.media.track = { ...base, id: "other" };
    expect(applyBilibiliSongMetadata(event, () => true)).toBe(false);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.media.setTrack).not.toHaveBeenCalled();
  });
  it("队列已空时封面回调不重新插入曲目", () => {
    mocks.queue.value = [];
    applyBilibiliSongMetadata(event, () => true);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
