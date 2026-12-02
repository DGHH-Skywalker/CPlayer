import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { open } from "yauzl";
import type { ZipFile as Archive } from "yauzl";
import type { BuildResult } from "electron-builder";
import afterAllArtifactBuild from "./after-all-artifact-build";

const deadline = setTimeout(() => {
  console.error("便携 ZIP 后处理超过20秒");
  process.exit(1);
}, 20_000);

/**
 * 检查重写后的每个文件内容，避免只验证文件名却遗漏截断
 * @param file - 待验证的 ZIP 路径
 * @returns 每个条目的名称和实际解压摘要
 */
const inspect = async (file: string): Promise<Array<{ name: string; sha256?: string }>> => {
  const archive = await new Promise<Archive>((resolve, reject) =>
    open(file, { lazyEntries: true }, (error, archive) =>
      error || !archive ? reject(error ?? new Error("无法读取测试ZIP")) : resolve(archive),
    ),
  );
  return new Promise((resolve, reject) => {
    const entries: Array<{ name: string; sha256?: string }> = [];
    archive.on("error", reject);
    archive.on("end", () => resolve(entries));
    archive.on("entry", (entry) => {
      void (async () => {
        if (entry.fileName.endsWith("/")) entries.push({ name: entry.fileName });
        else {
          const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) =>
            archive.openReadStream(entry, (error, stream) =>
              error || !stream ? reject(error ?? new Error("无法读取测试条目")) : resolve(stream),
            ),
          );
          const hash = createHash("sha256");
          for await (const chunk of stream) hash.update(chunk);
          entries.push({ name: entry.fileName, sha256: hash.digest("hex") });
        }
        archive.readEntry();
      })().catch(reject);
    });
    archive.readEntry();
  });
};

test("便携ZIP后处理保留内容、注入标记且再次处理不重复", { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "carbonv-portable-archive-"));
  try {
    const file = join(directory, "Cplayer-test-portable.zip");
    const zip = new ZipFile();
    const payload = randomBytes(512 * 1024);
    zip.addBuffer(payload, "Cplayer.exe");
    zip.addBuffer(payload, "resources/app.asar");
    const writing = pipeline(zip.outputStream, createWriteStream(file));
    zip.end();
    await writing;
    const result = { artifactPaths: [file] } as BuildResult;
    await afterAllArtifactBuild(result);
    const entries = await inspect(file);
    assert.equal(entries.filter((entry) => entry.name === ".portable").length, 1);
    assert.equal(entries.filter((entry) => entry.name === "UserData/").length, 1);
    const expected = createHash("sha256").update(payload).digest("hex");
    assert.equal(entries.find((entry) => entry.name === "Cplayer.exe")?.sha256, expected);
    assert.equal(entries.find((entry) => entry.name === "resources/app.asar")?.sha256, expected);
    await afterAllArtifactBuild(result);
    const repeated = await inspect(file);
    assert.equal(repeated.filter((entry) => entry.name === ".portable").length, 1);
    assert.equal(repeated.filter((entry) => entry.name === "UserData/").length, 1);
    assert.deepEqual(
      repeated
        .filter((entry) => entry.sha256 === expected)
        .map((entry) => entry.name)
        .sort(),
      ["Cplayer.exe", "resources/app.asar"],
    );
  } finally {
    clearTimeout(deadline);
    await rm(directory, { recursive: true, force: true });
  }
});
