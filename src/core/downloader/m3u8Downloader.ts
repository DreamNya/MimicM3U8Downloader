import { config } from "#src/common/cli.ts";
import { logger } from "#src/common/logger.ts";
import { formatTime, getErrorMessage } from "#src/common/utils.ts";
import { M3u8Parser, type Segment } from "#src/core/m3u8Parser.ts";
import { progressTracker } from "#src/core/progressTracker.ts";
import { getSegmentFailureLimit } from "#src/core/segment/failureLimit.ts";
import { filterSegmentsByRange } from "#src/core/segment/index.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { prepareDownload } from "./metadataHandler.ts";
import { startNormalDownload } from "./normalDownloader.ts";
import { streamMergeWithFFmpeg } from "./streamDownloader.ts";

export class M3U8Downloader {
    readonly #mapFileName = "!MAP.ts";
    readonly #streamMergeStateFileName = "stream_merge_state.json";
    readonly #streamMergeFMP4FileName = "streamMerge.tmp.fmp4.mp4";
    readonly #mapPath: string;
    readonly #stateFilePath: string;
    readonly #fMP4FilePath: string;

    constructor() {
        this.#mapPath = path.join(config.tempDir, this.#mapFileName);
        this.#stateFilePath = path.join(config.tempDir, this.#streamMergeStateFileName);
        this.#fMP4FilePath = path.join(config.tempDir, this.#streamMergeFMP4FileName);
    }
    async start(): Promise<void> {
        try {
            logger.log(`文件名称：${config.saveName}`);
            logger.log(`存储路径：${config.workDir}`);
            logger.log(`开始解析：${config.url}`, { colorful: true });

            const parser = new M3u8Parser(config.url);
            const parsed = await parser.parse();
            const { segments: rawSegments, totalDuration: rawTotalDuration, mapInfo, rawMasterContent, rawMediaContent } = parsed;
            const segments: Segment[] = filterSegmentsByRange(config.range, rawSegments);
            const totalDuration: number = segments.reduce((duration, segment) => duration + segment.duration, 0);
            if (segments.length === 0 || totalDuration === 0) {
                throw new Error("解析失败：分片数量为0 或 分片总时长为0");
            }

            logger.log(`文件时长：${formatTime(rawTotalDuration)}, 选择时长：${formatTime(totalDuration)}`);
            logger.log(`总分片：${rawSegments.length}, 选择分片：${segments.length}`);

            const { firstSegmentPath, streamState } = await prepareDownload(
                parsed,
                segments,
                totalDuration,
                this.#mapPath,
                this.#stateFilePath
            );
            this.#logFiles(segments, rawMasterContent, rawMediaContent);
            const failureLimit = getSegmentFailureLimit(segments.length, config);

            let skipCleanup = false;

            if (config.streamMerge) {
                const result = await streamMergeWithFFmpeg({
                    segments,
                    streamState,
                    mapPath: mapInfo ? this.#mapPath : undefined,
                    firstSegmentPath,
                    stateFilePath: this.#stateFilePath,
                    fMP4FilePath: this.#fMP4FilePath,
                    failureLimit,
                });
                if (result.skipCleanup) {
                    skipCleanup = true;
                }
            } else {
                await startNormalDownload(segments, mapInfo, this.#mapPath, failureLimit);
                skipCleanup = config.skipFailedSegments && config.noMerge;
            }
            await this.#handleDelAfterDone(skipCleanup);
        } catch (err) {
            progressTracker.stop();
            logger.error(`\n💥 运行中断: ${getErrorMessage(err)}`);
            throw err;
        }
    }

    #logFiles(segments: Segment[], rawMasterContent?: string, rawMediaContent?: string): void {
        if (rawMasterContent) {
            logger.file("master.m3u8", rawMasterContent);
        }
        if (rawMediaContent) {
            logger.file("video.m3u8", rawMediaContent);
        }
        if (config.debug) {
            logger.file("segments.json", JSON.stringify(segments, null, 2));
        }
    }

    async #handleDelAfterDone(skipCleanup: boolean): Promise<void> {
        // 是否清理临时文件夹
        if (config.enableDelAfterDone) {
            if (skipCleanup) {
                logger.log("已保留临时文件夹中的下载结果。", { colorful: true });
                return;
            }
            // logger输出在临时文件夹，此时输出已无意义，因此先关闭日志流
            await logger.close();
            await fs.rm(config.tempDir, { recursive: true, force: true });
            logger.log("🧹 已清理临时文件夹及全部缓存分片");
        }
    }
}
