// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bilibiliArtwork, createBilibiliSong } from "@shared/bilibiliSong";
import { BILIBILI_PARTITION } from "@shared/constants/bilibili";
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), partition: vi.fn() }));
vi.mock("electron", () => ({ session: { fromPartition: mocks.partition } }));
vi.mock("@main/utils/logger", () => ({ coreLog: { warn: vi.fn() } }));
const url = "https://www.bilibili.com/video/BV1wHWe68Eh3/?p=2";
const pic = "http://i0.hdslb.com/bfs/archive/cover.jpg";
const data = {
  bvid: "BV1wHWe68Eh3",
  aid: 123,
  title: "测试 MV",
  pic,
  owner: { mid: 8, name: "作者" },
  duration: 90,
  pages: [
    { page: 1, duration: 40 },
    { page: 2, duration: 50 },
  ],
};
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.partition.mockReturnValue({
    fetch: mocks.fetch,
    getUserAgent: () => "Chromium Electron/44.10.1 Cplayer/1.4.2",
  });
  mocks.fetch.mockResolvedValue(Response.json({ code: 0, data }));
});
describe("公开 B 站封面与曲目资料", () => {
  it("清理浏览数据后，旧网络结果不能回填缓存", async () => {
    const { resolveBilibiliSong, clearBilibiliSongMetadataCache } =
      await import("./bilibiliSongMetadata");
    let finish!: (response: Response) => void;
    mocks.fetch.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          finish = done;
        }),
    );
    const track = createBilibiliSong(url, "原有队列标题");
    const pending = resolveBilibiliSong(track);
    clearBilibiliSongMetadataCache();
    finish(Response.json({ code: 0, data }));
    expect((await pending).cover).toBeUndefined();
    await resolveBilibiliSong(track);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it("清理发生在页面快照期间，不再发起旧入队请求的补全", async () => {
    const { readBilibiliSongFromPage, clearBilibiliSongMetadataCache } =
      await import("./bilibiliSongMetadata");
    let finish!: (value: unknown) => void;
    const contents = {
      getURL: () => url,
      getTitle: () => "旧页面",
      executeJavaScript: () =>
        new Promise((done) => {
          finish = done;
        }),
    };
    const pending = readBilibiliSongFromPage(contents as never);
    clearBilibiliSongMetadataCache();
    finish(data);
    await pending;
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("缩略图与原图分离，拒绝伪装域名和可执行地址", () => {
    expect(bilibiliArtwork(pic)).toEqual({
      cover: "https://i0.hdslb.com/bfs/archive/cover.jpg@300w_300h_1c.jpg",
      coverOriginal: "https://i0.hdslb.com/bfs/archive/cover.jpg",
    });
    for (const input of [
      "javascript:alert(1)",
      "https://i0.hdslb.com.evil.test/x.jpg",
      "https://i0.hdslb.com@evil.test/x.jpg",
      "file:///tmp/cover",
      "https://evil.test/x",
    ])
      expect(bilibiliArtwork(input)).toBeNull();
  });
  it("使用独立Session，只保存当前分P公开资料，保留自定义字段", async () => {
    const { resolveBilibiliSong } = await import("./bilibiliSongMetadata");
    const track = { ...createBilibiliSong(url, "旧标题"), comment: "保留" };
    const resolved = await resolveBilibiliSong(track);
    expect(mocks.partition).toHaveBeenCalledWith(BILIBILI_PARTITION);
    expect(mocks.fetch.mock.calls[0][0]).toBe(
      "https://api.bilibili.com/x/web-interface/view?bvid=BV1wHWe68Eh3",
    );
    expect(resolved).toMatchObject({
      id: track.id,
      title: "测试 MV",
      comment: "保留",
      duration: 50000,
      artists: [{ name: "作者" }],
      album: { name: "测试 MV", cover: resolved.cover },
    });
    const cached = await resolveBilibiliSong({ ...track, comment: "新字段" });
    expect(cached.comment).toBe("新字段");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
  it("网络失败、错误身份和过大响应均保留当前资料，不插入虚假封面", async () => {
    const { resolveBilibiliSong } = await import("./bilibiliSongMetadata");
    const track = createBilibiliSong(url, "已保存标题");
    for (const response of [
      Response.json({ code: -352 }),
      Response.json({ code: 0, data: { ...data, bvid: "BV0000000000" } }),
      new Response("x".repeat(1024 * 1024 + 1)),
    ]) {
      mocks.fetch.mockResolvedValueOnce(response);
      const resolved = await resolveBilibiliSong(track);
      expect(resolved.title).toBe(track.title);
      expect(resolved.cover).toBeUndefined();
    }
  });
  it("取消请求不缓存结果，旧任务不能借封面回调继续播放", async () => {
    const { resolveBilibiliSong } = await import("./bilibiliSongMetadata");
    const controller = new AbortController();
    mocks.fetch.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ code: 0, data });
    });
    await expect(
      resolveBilibiliSong(createBilibiliSong(url, "旧"), controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await resolveBilibiliSong(createBilibiliSong(url, "新"));
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it("旧队列分P与AV身份解析正确，图片只从受控CDN读取", async () => {
    const { resolveBilibiliSong, resolveBilibiliArtworkData } =
      await import("./bilibiliSongMetadata");
    const resolved = await resolveBilibiliSong(
      createBilibiliSong("https://www.bilibili.com/video/av123/", "MV"),
    );
    expect(mocks.fetch.mock.calls[0][0]).toContain("aid=123");
    expect(resolved.duration).toBe(40000);
    mocks.fetch.mockResolvedValueOnce(
      new Response(Buffer.from([1, 2, 3]), { headers: { "content-type": "image/jpeg" } }),
    );
    expect(await resolveBilibiliArtworkData(resolved)).toEqual(Buffer.from([1, 2, 3]));
    mocks.fetch.mockClear();
    expect(
      await resolveBilibiliArtworkData({
        ...resolved,
        cover: "https://evil.test/image",
        coverOriginal: "https://evil.test/image",
      }),
    ).toBeUndefined();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("页面已切换不使用旧DOM封面，重新读取点击时视频的公开信息", async () => {
    const { readBilibiliSongFromPage } = await import("./bilibiliSongMetadata");
    const contents = {
      getURL: vi
        .fn()
        .mockReturnValueOnce(url)
        .mockReturnValue("https://www.bilibili.com/video/BV1111111111/"),
      getTitle: () => "原标题",
      executeJavaScript: vi.fn(async () => ({ ...data, title: "旧DOM标题" })),
    };
    const track = await readBilibiliSongFromPage(contents as never);
    expect(track.title).toBe("测试 MV");
    expect(track.id).toBe(createBilibiliSong(url, "").id);
  });
});
