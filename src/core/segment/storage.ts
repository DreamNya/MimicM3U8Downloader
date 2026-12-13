import { config } from "#src/common/cli.ts";
import { logger } from "#src/common/logger.ts";
import type { Segment } from "#src/core/m3u8Parser.ts";
import { progressTracker } from "#src/core/progressTracker.ts";
import type { FMP4Checkpoint } from "#src/core/transform/fMP4.ts";
import fs from "node:fs/promises";
import path from "node:path";

export function formatFileInfo(index: number, dir: string): { fileName: string; filePath: string };
export function formatFileInfo(index: number, dir?: undefined): { fileName: string; filePath: undefined };
export function formatFileInfo(index: number, dir?: string): { fileName: string; filePath?: string } {
    const fileName = `${String(index).padStart(6, "0")}.ts`;
    const filePath = dir ? path.join(dir, fileName) : undefined;
    return { fileName, filePath };
}

export async function initResumableDownload(segments: Segment[]): Promise<void> {
    const files = new Set(await fs.readdir(config.tsDir));
    await Promise.all(
        segments.map(async ({ index }) => {
            const { fileName, filePath } = formatFileInfo(index, config.tsDir);
            if (files.has(fileName)) {
                const stat = await fs.lstat(filePath);
                if (stat.isFile() && stat.size > 0) {
                    progressTracker.recordSegmentDownloaded(fileName, stat.size);
                    progressTracker.recordChunk(stat.size);
                }
            } else if (files.has(`${fileName}.tmp`)) {
                progressTracker.add("cache", `${path.parse(fileName).name}.tmp`);
            }
        })
    );

    const count = progressTracker.size("success");
    if (count > 0) {
        logger.log(`➔ 断点续传分片数：${count}`);
    }
}

export interface StreamMergeState {
    nextOffset: number;
    totalSegments: number;
    useFMP4: boolean;
    parts: string[];
    skippedCount?: number;
    fmp4?: FMP4Checkpoint;
}

/**
 * 读取并校验流式断点状态
 */
export async function initStreamMergeState(
    stateFilePath: string,
    currentTotalSegments: number,
    useFMP4: boolean
): Promise<StreamMergeState | null> {
    try {
        const content = await fs.readFile(stateFilePath, "utf-8");
        const state = JSON.parse(content) as Partial<StreamMergeState>;

        // 校验结构、当前分片总数是否与历史记录完全一致
        if (
            useFMP4 === state?.useFMP4 &&
            typeof state.nextOffset === "number" &&
            Number.isSafeInteger(state.nextOffset) &&
            state.nextOffset > 0 &&
            state.nextOffset <= currentTotalSegments &&
            typeof state.totalSegments === "number" &&
            state.totalSegments === currentTotalSegments &&
            Array.isArray(state.parts) &&
            state.parts.length > 0 &&
            (!useFMP4 || state.parts.length === 1) &&
            state.parts.every((part, index) => {
                const name = useFMP4 ? "streamMerge.tmp.fmp4.mp4" : `part_${index}.mp4`;
                return typeof part === "string" && path.resolve(part) === path.resolve(config.tempDir, name);
            }) &&
            (state.skippedCount === undefined ||
                (Number.isSafeInteger(state.skippedCount) && state.skippedCount >= 0 && state.skippedCount < state.nextOffset))
        ) {
            for (const part of state.parts) {
                const stat = await fs.lstat(part);
                if (!stat.isFile() || !stat.size || (useFMP4 && state.fmp4 && stat.size < state.fmp4.byteLength)) {
                    return null;
                }
            }
            return {
                useFMP4: state.useFMP4,
                nextOffset: state.nextOffset,
                totalSegments: state.totalSegments,
                parts: state.parts,
                skippedCount: state.skippedCount,
                fmp4: state.fmp4,
            };
        }
    } catch (err) {
        // 权限和磁盘错误不能当作缓存冲突处理。
        if (!(err instanceof SyntaxError) && (err as NodeJS.ErrnoException).code !== "ENOENT") {
            throw err;
        }
    }
    return null;
}

/**
 * 持久化写入流式断点状态
 */
export async function writeStreamMergeState(stateFilePath: string, state: StreamMergeState): Promise<void> {
    const temporaryPath = `${stateFilePath}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(state, null, 2), "utf-8");
    await fs.rename(temporaryPath, stateFilePath);
}
