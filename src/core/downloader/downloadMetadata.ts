import { config, originalPayload, payload } from "#src/common/cli.ts";
import { logger } from "#src/common/logger.ts";
import type { MediaInfo } from "#src/core/ffmpeg.ts";
import type { ParsedM3u8, Segment } from "#src/core/m3u8Parser.ts";
import { getSegmentFailureLimit } from "#src/core/segment/failureLimit.ts";
import { initStreamMergeState, type StreamMergeState } from "#src/core/segment/storage.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const metadataPath = path.join(config.tempDir, "download_metadata.json");
const version = 1;

export function describePlaylist(parsed: ParsedM3u8, segments: Segment[], selectedDuration: number) {
    return {
        totalSegments: parsed.segments.length,
        selectedSegments: segments.length,
        totalDuration: parsed.totalDuration,
        selectedDuration,
        hasMap: Boolean(parsed.mapInfo),
        // 时间范围相同也可能选中不同的分片。
        selectedIndices: config.range ? segments.map(({ index }) => index) : undefined,
    };
}

type Playlist = ReturnType<typeof describePlaylist>;
interface DownloadMetadata {
    version: number;
    createdAt: string;
    updatedAt: string;
    originalPayload: typeof originalPayload;
    payload: typeof payload;
    playlist: Playlist;
    media: MediaInfo;
}

// 仅信任本地目录中符合下载器命名规则的文件，不能根据历史 JSON 中的路径删除文件。
async function listCacheFiles() {
    const files = (await fs.readdir(config.tempDir)).filter((name) =>
        /^(?:!MAP\.ts(?:\.tmp(?:\.source-offset)?)?|stream_merge_state\.json(?:\.tmp)?|streamMerge\.tmp\.fmp4\.mp4|part_\d+\.mp4)$/.test(
            name
        )
    );
    const segments = (await fs.readdir(config.tsDir)).filter((name) => /^\d{6,}\.ts(?:\.tmp(?:\.source-offset)?)?$/.test(name));
    return [...files.map((name) => path.join(config.tempDir, name)), ...segments.map((name) => path.join(config.tsDir, name))];
}

async function readMetadata(): Promise<DownloadMetadata | undefined> {
    try {
        const data = JSON.parse(await fs.readFile(metadataPath, "utf8")) as DownloadMetadata;
        if (
            data?.version === version &&
            data.payload &&
            data.playlist &&
            typeof data.media?.description === "string" &&
            Array.isArray(data.media?.streams) &&
            data.media.streams.length
        ) {
            return data;
        }
    } catch (err) {
        if (!(err instanceof SyntaxError) && (err as NodeJS.ErrnoException).code !== "ENOENT") {
            throw err;
        }
    }
}

function checkConflicts(conflicts: string[]) {
    if (conflicts.length && !config.forceRedownload) {
        throw new Error(
            `下载任务与历史缓存不兼容：\n${conflicts.join("\n")}\n已保留原缓存。请恢复原参数，或设置 forceRedownload=true 清理缓存并重新下载。`
        );
    }
}

export async function inspectCache(playlist: Playlist, stateFilePath: string) {
    const files = await listCacheFiles();
    const previous = files.length ? await readMetadata() : undefined;
    const conflicts: string[] = [];
    if (previous) {
        for (const key of ["range", "streamMerge", "streamMergeFMP4"] as const) {
            if (key === "streamMergeFMP4" && !payload.streamMerge) {
                continue;
            }
            if (previous.payload[key] !== payload[key]) {
                conflicts.push(`${key}: ${JSON.stringify(previous.payload[key])} → ${JSON.stringify(payload[key])}`);
            }
        }
        for (const key of ["totalSegments", "selectedSegments", "hasMap"] as const) {
            if (previous.playlist[key] !== playlist[key]) {
                conflicts.push(`${key}: ${previous.playlist[key]} → ${playlist[key]}`);
            }
        }
        if (!isDeepStrictEqual(previous.playlist.selectedIndices, playlist.selectedIndices)) {
            conflicts.push("选中的分片索引发生变化");
        }
    } else if (files.length) {
        conflicts.push("下载元数据缺失、损坏或版本不兼容");
    }
    let streamState: StreamMergeState | null = null;
    if (!conflicts.length && files.includes(stateFilePath)) {
        streamState = await initStreamMergeState(stateFilePath, playlist.selectedSegments, config.streamMergeFMP4);
        if (!config.streamMerge || !streamState) {
            conflicts.push("流式断点损坏或合并文件缺失");
        } else if ((streamState.skippedCount ?? 0) > (getSegmentFailureLimit(playlist.selectedSegments, config) ?? 0)) {
            conflicts.push("历史流式断点已跳过的分片数超过本次允许的上限");
        }
    }
    checkConflicts(conflicts);
    return { files, previous, playlist, conflicts, streamState };
}

// 先完成密钥预检和独立探测，即使允许重下也不因网络或探测失败清空旧缓存。
export async function saveMetadata(cache: Awaited<ReturnType<typeof inspectCache>>, media: MediaInfo, probeDir: string) {
    const { files, previous, playlist, conflicts, streamState } = cache;
    if (previous && !isDeepStrictEqual(previous.media.streams, media.streams)) {
        conflicts.push(`音视频流参数变化：\n原缓存：\n${previous.media.description}\n本次下载：\n${media.description}`);
    }
    checkConflicts(conflicts);
    const now = new Date().toISOString();
    const metadata: DownloadMetadata = {
        version,
        createdAt: conflicts.length ? now : (previous?.createdAt ?? now),
        updatedAt: now,
        originalPayload,
        payload,
        playlist,
        media,
    };
    const temp = path.join(probeDir, "download_metadata.json.tmp");
    await fs.writeFile(temp, JSON.stringify(metadata, null, 2), { mode: 0o600 });
    if (conflicts.length) {
        logger.warn(`下载任务与历史缓存不兼容：\n${conflicts.join("\n")}\n已启用 forceRedownload，清理缓存并重新下载`);
        const extra = (await fs.readdir(config.tempDir)).filter((name) =>
            /^(?:concat_parts_\d+\.txt|master\.m3u8|video\.m3u8|segments\.json|filelist\.json)$/.test(name)
        );
        await Promise.all([...files, ...extra.map((name) => path.join(config.tempDir, name))].map((file) => fs.unlink(file)));
    }
    await fs.rename(temp, metadataPath);
    return conflicts.length ? null : streamState;
}
