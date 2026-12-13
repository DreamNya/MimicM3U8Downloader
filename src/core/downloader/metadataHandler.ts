import { config } from "#src/common/cli.ts";
import { logger } from "#src/common/logger.ts";
import { parseSegmentInfo } from "#src/core/ffmpeg.ts";
import type { ParsedM3u8, Segment } from "#src/core/m3u8Parser.ts";
import { progressTracker } from "#src/core/progressTracker.ts";
import { downloadSegment, formatFileInfo, initResumableDownload, preflightKeys } from "#src/core/segment/index.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { describePlaylist, inspectCache, saveMetadata } from "./downloadMetadata.ts";

async function downloadFirstSegment(segment: Segment, filePath: string, sanitizeMpegTs: boolean) {
    logger.log("下载首分片...");
    const result = await downloadSegment({
        url: segment.url,
        filePath,
        fileName: path.basename(filePath),
        maxRetries: config.maxRetries,
        keyInfo: segment.keyInfo,
        sanitizeMpegTs,
    });
    if (!result.ok) {
        throw new Error(`首分片下载失败：${result.failedMessage}`);
    }
    return result.bytes;
}

async function downloadMap(map: NonNullable<ParsedM3u8["mapInfo"]>, filePath: string) {
    logger.log("下载 MAP 文件...");
    const headers: Record<string, string> = {};
    if (map.byteRange) {
        const [length, offset = 0] = map.byteRange.split("@").map(Number);
        headers.Range = `bytes=${offset}-${offset + length - 1}`;
    }
    const result = await downloadSegment({
        url: map.url,
        filePath,
        fileName: path.basename(filePath),
        headers,
        maxRetries: config.maxRetries,
        keyInfo: map.keyInfo,
    });
    if (!result.ok) {
        throw new Error("MAP 文件下载失败");
    }
    return result.bytes;
}

export async function prepareDownload(
    parsed: ParsedM3u8,
    segments: Segment[],
    selectedDuration: number,
    mapPath: string,
    stateFilePath: string
) {
    const { mapInfo } = parsed;
    const cache = await inspectCache(describePlaylist(parsed, segments, selectedDuration), stateFilePath);
    await preflightKeys(segments, mapInfo?.keyInfo);

    const first = segments[0];
    const { fileName, filePath: firstSegmentPath } = formatFileInfo(first.index, config.tsDir);
    const target = mapInfo ? mapPath : firstSegmentPath;
    const probeDir = await fs.mkdtemp(path.join(config.tempDir, "probe-"));
    const probePath = path.join(probeDir, path.basename(target));
    let bytes: number;
    let streamState;
    try {
        bytes = mapInfo ? await downloadMap(mapInfo, probePath) : await downloadFirstSegment(first, probePath, true);
        const media = await parseSegmentInfo(probePath);
        logger.log(`读取文件信息...\n${media.description}`, { colorful: true });
        streamState = await saveMetadata(cache, media, probeDir);
        await fs.rename(probePath, target);
    } finally {
        await fs.rm(probeDir, { recursive: true, force: true });
    }

    if (!config.streamMerge) {
        await initResumableDownload(mapInfo ? segments : segments.slice(1));
    }
    if (streamState) {
        // 探测流量不是新增的合并进度。
        progressTracker.rollbackBytes(bytes);
    } else if (!mapInfo) {
        progressTracker.recordSegmentDownloaded(fileName, bytes);
    } else if (!progressTracker.has("success", fileName)) {
        const firstBytes = await downloadFirstSegment(first, firstSegmentPath, false);
        progressTracker.recordSegmentDownloaded(fileName, firstBytes);
    }
    return { firstSegmentPath, streamState };
}
