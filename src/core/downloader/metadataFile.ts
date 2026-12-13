import type { DownloadInputConfig, UserPayload } from "#src/common/types.ts";
import type { MediaInfo } from "#src/core/ffmpeg.ts";
import fs from "node:fs/promises";
import path from "node:path";

export const metadataVersion = 1;
export const metadataFileName = "download_metadata.json";

export interface DownloadMetadata {
    version: number;
    createdAt: string;
    updatedAt: string;
    originalPayload: UserPayload;
    payload: DownloadInputConfig;
    playlist: {
        totalSegments: number;
        selectedSegments: number;
        totalDuration: number;
        selectedDuration: number;
        hasMap: boolean;
        selectedIndices?: number[];
    };
    media: MediaInfo;
}

// 配置初始化和缓存校验共用，不能依赖 CLI 的运行时配置。
export async function readMetadata(tempDir: string): Promise<DownloadMetadata | undefined> {
    try {
        const data = JSON.parse(await fs.readFile(path.join(tempDir, metadataFileName), "utf8")) as DownloadMetadata;
        if (
            data?.version === metadataVersion &&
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
