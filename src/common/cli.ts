import { logger } from "#src/common/logger.ts";
import type { DownloadInputConfig, DownloadOptions, DownloadRuntimeConfig, UserPayload } from "#src/common/types.ts";
import { ATOB, safetyExit, sanitizeFilename, typedEntries } from "#src/common/utils.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

function getSettingPath(fileName: string): string {
    if (isSea()) {
        return path.join(path.dirname(process.execPath), "config", fileName);
    } else {
        return fileURLToPath(import.meta.resolve(`#config/${fileName}`));
    }
}

const defaultConfig: DownloadOptions = {
    browser: "chrome",
    proxyUrl: "",
    headers: {},
    range: "",
    concurrency: 16,
    maxRetries: 3,
    skipFailedSegments: false,
    maxFailedSegments: 0,
    timeout: 60000,
    totalTimeout: 600000,
    streamMerge: false,
    streamMergeFMP4: false,
    streamMergeForceMerge: false,
    noMerge: false,
    forceMerge: false,
    forceRedownload: false,
    enableDelAfterDone: false,
    pauseAfterDone: true,
    debug: false,
};

export const { config, originalPayload, payload } = await initConfig().catch(async (err) => {
    console.error(err);
    process.exitCode = 1;
    return await safetyExit(true);
});

logger.init(config.tempDir);

async function initConfig(): Promise<{
    config: Readonly<DownloadRuntimeConfig>;
    originalPayload: UserPayload;
    payload: DownloadInputConfig;
}> {
    // 解析命令行参数
    const { values } = parseArgs({
        options: {
            arg: { type: "string" },
            url: { type: "string" },
            saveName: { type: "string" },
            workDir: { type: "string" },
            ...buildOptions(defaultConfig),
        },
        strict: true,
    });

    // 读取全局配置
    const globalConfigPath = getSettingPath("worker.setting.json");
    const globalConfig: Partial<DownloadOptions> = JSON.parse(
        await fs.readFile(globalConfigPath, "utf-8").catch(() => {
            console.log("⚠️ 未读取到 config/worker.setting.json 将使用 Payload 或默认设置");
            return "{}";
        })
    );

    const userConfig: UserPayload = parseUserConfig(values, defaultConfig);

    const payload = {
        ...defaultConfig,
        ...globalConfig,
        ...userConfig,
    };
    const config = await formatConfig(payload);

    if (!config.url || !config.saveName || !config.workDir) {
        throw new Error("❌ 错误：配置中缺少核心参数 url / saveName / workDir");
    }
    return { config, originalPayload: userConfig, payload: { ...payload, saveName: config.saveName, workDir: config.workDir } };
}

async function formatConfig(config: DownloadInputConfig): Promise<DownloadRuntimeConfig> {
    const { skipFailedSegments, maxFailedSegments, totalTimeout } = config;
    if (typeof config.forceRedownload !== "boolean") {
        throw new Error("forceRedownload 必须是布尔值");
    }
    if (typeof skipFailedSegments !== "boolean") {
        throw new Error("skipFailedSegments 必须是布尔值");
    }
    const validLimit =
        typeof maxFailedSegments === "number"
            ? Number.isFinite(maxFailedSegments) && (maxFailedSegments < 1 || Number.isSafeInteger(maxFailedSegments))
            : typeof maxFailedSegments === "string" &&
              /^\d+(?:\.\d+)?%$/.test(maxFailedSegments) &&
              parseFloat(maxFailedSegments) <= 100;
    if (!validLimit) {
        throw new Error('maxFailedSegments 必须是整数、小于 1 的数值或 0% 到 100% 之间的百分比字符串（例如 "10%"）');
    }
    if (!Number.isInteger(totalTimeout) || totalTimeout < 1 || totalTimeout > 0xffff_ffff) {
        throw new Error("totalTimeout 必须是 1 到 4294967295 之间的整数（毫秒）");
    }

    const saveName = sanitizeFilename(config.saveName);
    const workDir = config.workDir.replace(/\/$/, "");
    const tempDir = path.join(workDir, saveName);
    const tsDir = path.join(tempDir, "tsFile");
    const outputFile = path.join(workDir, `${saveName}.mp4`);

    await fs.mkdir(tsDir, { recursive: true });

    return {
        ...config,
        saveName,
        workDir,
        tempDir,
        tsDir,
        outputFile,
    };
}

type CLIValues = {
    [K in keyof UserPayload]?: string;
} & { arg?: string };

function buildOptions<T extends object>(obj: T) {
    return Object.fromEntries(
        Object.keys(obj).map((key) => [
            key,
            {
                type: "string" as const,
            },
        ])
    ) as {
        [K in keyof T]: {
            type: "string";
        };
    };
}

function parseUserConfig(cliValues: CLIValues, baseConfig: DownloadOptions): UserPayload {
    // 🌟 核心：利用解构赋值，把 arg 剥离出来，剩余的属性自动组合成一个全新的 restCliValues 对象
    const { arg, ...restCliValues } = cliValues;
    if (arg) {
        if (!arg.startsWith("m3u8mimic://")) {
            throw new Error("❌ 错误：缺少必需的命令行输入参数 '--arg'，或参数格式不正确");
        }
        const parsedArg = arg.replace(/^m3u8mimic:\/\//, "").replace(/\/$/, "");
        return JSON.parse(ATOB(parsedArg)) as UserPayload;
    }

    const configRef = {} as UserPayload;

    // 🌟 核心：定义一个精准的泛型设置器，利用 Mapped Type 让 TS 理解 key 和 value 的绑定关系
    const setConfigProperty = <K extends keyof UserPayload>(key: K, value: UserPayload[K]) => {
        configRef[key] = value;
    };

    for (const [key, value] of typedEntries(restCliValues)) {
        if (value === undefined) {
            continue;
        }

        const defaultType = typeof baseConfig[key as keyof DownloadOptions];

        if (key === "maxFailedSegments") {
            setConfigProperty(key, value.endsWith("%") ? value : value.trim() === "" ? NaN : Number(value));
        } else if (defaultType === "number") {
            if (typeof value !== "string") {
                throw new Error(`❌ 错误：'--${String(key)}' 参数必须是数字字符串`);
            }
            setConfigProperty(key, Number(value));
        } else if (defaultType === "boolean") {
            if (value !== "true" && value !== "false") {
                throw new Error(`❌ 错误：'--${String(key)}' 参数必须是 'true' 或 'false'`);
            }
            setConfigProperty(key, value === "true");
        } else if (key === "headers") {
            try {
                setConfigProperty(key, JSON.parse(value) as Record<string, string>);
            } catch {
                throw new Error(`❌ 错误：'--${key}' 参数必须是合法的 JSON 字符串`);
            }
        } else {
            setConfigProperty(key, value as UserPayload[typeof key]);
        }
    }
    return configRef;
}
