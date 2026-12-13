import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, mkdtemp, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { getFixtures, removeRun, run, serveFixtures } from "./fixtures.mjs";
import { checkTimeline } from "./media.mjs";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const requests = [];
const ranges = [];
const missing = new Set();
const mapPrefix = Buffer.from("prefix");
let initMap;
let root;
let server;
let interceptRequest;
let assets;

before(async () => {
    const { files } = await getFixtures(12, "disk");
    assets = files;
    root = await mkdtemp(path.join(os.tmpdir(), "mimic-hls-test-"));
    initMap = files.get("/fmp4/init.mp4");
    const rangedMapPlaylist = files
        .get("/fmp4/media.m3u8")
        .toString()
        .replace('URI="init.mp4"', `URI="init.mp4",BYTERANGE="${initMap.length}@${mapPrefix.length}"`)
        .replace(/^segment-/gm, "/fmp4/segment-");
    files.set("/map-range/media.m3u8", Buffer.from(rangedMapPlaylist));
    files.set("/map-range/init.mp4", Buffer.concat([mapPrefix, initMap, Buffer.from("suffix")]));

    server = await serveFixtures(files, (pathname, range) => {
        requests.push(pathname);
        if (range) {
            ranges.push({ pathname, range });
        }
        return interceptRequest?.(pathname) ?? (missing.has(pathname) ? 404 : undefined);
    });
});

after(async () => {
    try {
        await server?.close();
    } finally {
        if (root) {
            await removeRun(root, os.tmpdir());
        }
    }
});

function failSegments(...paths) {
    requests.length = 0;
    ranges.length = 0;
    missing.clear();
    for (const segment of paths) missing.add(segment);
}

function runWorker(args, nodeArgs = []) {
    return exec(process.execPath, [...nodeArgs, "src/bin/worker.ts", ...args], {
        cwd: repo,
        timeout: 20_000,
        env: { ...process.env, NO_PROXY: "127.0.0.1,localhost" },
    });
}

function startDownload(name, format, options, nodeArgs = []) {
    return runWorker(
        [
            "--url",
            `${server.origin}/${format}/media.m3u8`,
            "--saveName",
            name,
            "--workDir",
            root,
            "--pauseAfterDone",
            "false",
            "--proxyUrl",
            "",
            "--headers",
            "{}",
            "--streamMerge",
            "false",
            "--streamMergeFMP4",
            "false",
            "--streamMergeForceMerge",
            "false",
            "--range",
            "",
            "--noMerge",
            "false",
            "--forceMerge",
            "false",
            "--enableDelAfterDone",
            "false",
            "--debug",
            "false",
            "--skipFailedSegments",
            "true",
            "--concurrency",
            "1",
            "--maxRetries",
            "1",
            ...options,
        ],
        nodeArgs
    );
}

function download(name, format, ...options) {
    return startDownload(name, format, options);
}

async function assertContinuousFile(name, expectedSeconds) {
    const file = path.join(root, `${name}.mp4`);
    await checkTimeline(file, expectedSeconds, { maxAudioInterval: 0.03, durationTolerance: 0.1 });
    await run("ffmpeg", ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"]);
}

test("the Worker fetches only the declared byte range of an fMP4 MAP", async () => {
    failSegments();
    const name = "map-byte-range";
    await download(name, "map-range", "--streamMerge", "true", "--streamMergeFMP4", "true");

    assert.deepEqual(ranges, [
        { pathname: "/map-range/init.mp4", range: `bytes=${mapPrefix.length}-${mapPrefix.length + initMap.length - 1}` },
    ]);
    assert.deepEqual(await readFile(path.join(root, name, "!MAP.ts")), initMap);
    await assertContinuousFile(name, 12);
});

test("ranged cache resumes across URL and encryption changes and only probes the selected first TS", async () => {
    const name = "range-cache";
    const flags = ["--range", "1-3", "--noMerge", "true"];
    failSegments("/ts/segment-3.ts");
    await download(name, "ts", ...flags);
    const metadataPath = path.join(root, name, "download_metadata.json");
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    assert.equal(metadata.payload.forceRedownload, false);
    assert.equal(metadata.originalPayload.range, "1-3");
    assert.equal(metadata.playlist.totalSegments, 6);
    assert.equal(metadata.playlist.selectedSegments, 3);
    assert.deepEqual(metadata.playlist.selectedIndices, [1, 2, 3]);
    assert.deepEqual(metadata.media.streams[0], { type: "video", codec: "h264", width: 320, height: 180 });
    assert.equal(metadata.media.streams[1].sampleRate, 48000);
    failSegments();
    await download(name, "aes-ts", ...flags, "--concurrency", "2", "--streamMergeFMP4", "true", "--forceRedownload", "true");
    assert.deepEqual(requests, ["/aes-ts/media.m3u8", "/aes-ts/key.bin", "/aes-ts/segment-1.ts", "/aes-ts/segment-3.ts"]);
    const updated = JSON.parse(await readFile(metadataPath, "utf8"));
    assert.equal(updated.createdAt, metadata.createdAt);
    assert.equal(updated.payload.concurrency, 2);
});

test("file:// restores the effective payload, ignores target overrides and can resume repeatedly", async () => {
    const name = "续传 #1";
    const dir = path.join(root, name);
    const url = pathToFileURL(dir).href;
    const metadataPath = path.join(dir, "download_metadata.json");
    failSegments("/ts/segment-3.ts");
    await download(name, "ts", "--range", "1-3", "--noMerge", "true", "--headers", '{"X-Old":"value"}');
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    // Simulate a range inherited from global settings instead of a user override.
    delete metadata.originalPayload.range;
    await writeFile(metadataPath, JSON.stringify(metadata));

    failSegments();
    const ignored = path.join(root, "ignored");
    const input = { url, workDir: ignored, saveName: "other", concurrency: 2, headers: {}, skipFailedSegments: false };
    await runWorker(["--arg", "m3u8mimic://" + Buffer.from(JSON.stringify(input)).toString("base64")]);
    assert.deepEqual(requests, ["/ts/media.m3u8", "/ts/segment-1.ts", "/ts/segment-3.ts"]);
    await assert.rejects(stat(ignored), { code: "ENOENT" });
    const updated = JSON.parse(await readFile(metadataPath, "utf8"));
    assert.deepEqual(updated.payload, { ...metadata.payload, concurrency: 2, headers: {}, skipFailedSegments: false });
    assert.equal(updated.originalPayload.url, metadata.payload.url);
    assert.equal(updated.createdAt, metadata.createdAt);

    failSegments();
    await runWorker(["--url", url + "/"]);
    assert.deepEqual(requests, ["/ts/media.m3u8", "/ts/segment-1.ts"]);
    assert.deepEqual(JSON.parse(await readFile(metadataPath)).payload, updated.payload);
});

test("file:// keeps the cache compatibility checks and honors explicit forceRedownload", async () => {
    const name = "resume-conflict";
    const dir = path.join(root, name);
    const args = ["--url", pathToFileURL(dir).href, "--range", "1-2"];
    failSegments();
    await download(name, "ts", "--range", "0-1", "--noMerge", "true");
    const metadataPath = path.join(dir, "download_metadata.json");
    const before = await readFile(metadataPath);
    failSegments();
    await assert.rejects(runWorker(args), (err) => /range/.test(err.stderr) && /forceRedownload/.test(err.stderr));
    assert.deepEqual(requests, ["/ts/media.m3u8"]);
    assert.deepEqual(await readFile(metadataPath), before);
    failSegments();
    await runWorker([...args, "--forceRedownload", "true"]);
    assert.deepEqual(requests, ["/ts/media.m3u8", "/ts/segment-1.ts", "/ts/segment-2.ts"]);
});

test("file:// rejects invalid metadata and mismatched directories before making requests or creating files", async () => {
    const name = "invalid-resume";
    const dir = path.join(root, name);
    const metadataPath = path.join(dir, "download_metadata.json");
    const args = ["--url", pathToFileURL(dir).href, "--forceRedownload", "true"];
    failSegments();
    await download(name, "ts", "--range", "0-1", "--noMerge", "true");
    const metadata = JSON.parse(await readFile(metadataPath));
    failSegments();
    await assert.rejects(runWorker(["--url", pathToFileURL(metadataPath).href]), (err) => /临时目录/.test(err.stderr));
    await assert.rejects(runWorker(["--url", "file://example.test/share"]), (err) => /本地/.test(err.stderr));
    await unlink(metadataPath);
    await assert.rejects(runWorker(args), (err) => /download_metadata.json/.test(err.stderr));
    await writeFile(metadataPath, "{");
    await assert.rejects(runWorker(args), (err) => /download_metadata.json/.test(err.stderr));
    await writeFile(metadataPath, JSON.stringify({ ...metadata, version: 999 }));
    await assert.rejects(runWorker(args), (err) => /版本不兼容/.test(err.stderr));
    await writeFile(metadataPath, JSON.stringify({ ...metadata, payload: { ...metadata.payload, url: args[1] } }));
    await assert.rejects(runWorker(args), (err) => /payload/.test(err.stderr));
    await writeFile(metadataPath, JSON.stringify({ ...metadata, payload: { ...metadata.payload, enableDelAfterDone: "false" } }));
    await assert.rejects(runWorker(args), (err) => /enableDelAfterDone/.test(err.stderr));
    metadata.payload.saveName = "other-task";
    await writeFile(metadataPath, JSON.stringify(metadata));
    await assert.rejects(runWorker(args), (err) => /不匹配/.test(err.stderr));
    await assert.rejects(stat(path.join(root, "other-task")), { code: "ENOENT" });
    assert.deepEqual(requests, []);
});

test("incompatible ranges, segment counts and modes preserve cache until a successful forced probe", async () => {
    const name = "cache-conflict";
    const dir = path.join(root, name);
    const metadataPath = path.join(dir, "download_metadata.json");
    const old = path.join(dir, "tsFile", "000000.ts");
    const partial = path.join(dir, "tsFile", "000002.ts.tmp.source-offset");
    const unrelated = path.join(dir, "tsFile", "keep.ts");
    const flags = ["--range", "0-2", "--noMerge", "true"];
    failSegments();
    await download(name, "ts", ...flags);
    const before = await readFile(metadataPath);
    await writeFile(partial, "42");
    await writeFile(unrelated, "untouched");
    assets.set(
        "/short/media.m3u8",
        Buffer.from(
            assets
                .get("/ts/media.m3u8")
                .toString()
                .replace(/#EXTINF:[^\n]+\nsegment-5.ts/, "")
        )
    );
    failSegments();
    await assert.rejects(download(name, "short", ...flags), (err) => /totalSegments/.test(err.stderr));
    await assert.rejects(download(name, "ts", ...flags, "--streamMerge", "true"), (err) => /streamMerge/.test(err.stderr));
    const changed = ["--range", "1-3", "--noMerge", "true"];
    await assert.rejects(
        download(name, "ts", ...changed),
        (err) => /range/.test(err.stderr) && /forceRedownload/.test(err.stderr)
    );
    assert.ok(requests.every((p) => p.endsWith(".m3u8")));
    failSegments("/ts/segment-1.ts");
    await assert.rejects(download(name, "ts", ...changed, "--forceRedownload", "true"), (err) =>
        /首分片下载失败/.test(err.stderr)
    );
    assert.deepEqual(await readFile(metadataPath), before);
    assert.deepEqual(await readFile(old), assets.get("/ts/segment-0.ts"));
    failSegments();
    await download(name, "ts", ...changed, "--forceRedownload", "true");
    assert.deepEqual(requests, ["/ts/media.m3u8", "/ts/segment-1.ts", "/ts/segment-2.ts", "/ts/segment-3.ts"]);
    await assert.rejects(stat(old), { code: "ENOENT" });
    await assert.rejects(stat(partial), { code: "ENOENT" });
    assert.equal(await readFile(unrelated, "utf8"), "untouched");
});

test("missing or broken metadata requires explicit reset when cached media exists", async () => {
    const name = "legacy-cache";
    const metadata = path.join(root, name, "download_metadata.json");
    const flags = ["--range", "1-2", "--noMerge", "true"];
    failSegments();
    await download(name, "ts", ...flags);
    await unlink(metadata);
    await assert.rejects(download(name, "ts", ...flags), (err) => /元数据缺失/.test(err.stderr));
    await writeFile(metadata, "{");
    await assert.rejects(download(name, "ts", ...flags), (err) => /损坏/.test(err.stderr));
    failSegments();
    await download(name, "ts", ...flags, "--forceRedownload", "true");
    assert.ok(requests.includes("/ts/segment-2.ts"));
    assert.equal(JSON.parse(await readFile(metadata)).version, 1);
});

test("a new TS resolution is detected by FFmpeg before overwriting any cached data", async () => {
    const name = "resolution";
    const flags = ["--range", "0-1", "--noMerge", "true"];
    const dir = path.join(root, name);
    const original = assets.get("/ts/segment-0.ts");
    const small = await run(
        "ffmpeg",
        ["-v", "error", "-i", "pipe:0", "-vf", "scale=160:90", "-c:v", "libx264", "-c:a", "copy", "-f", "mpegts", "pipe:1"],
        original
    );
    failSegments();
    await download(name, "ts", ...flags);
    assets.set("/small/media.m3u8", assets.get("/ts/media.m3u8"));
    assets.set("/small/segment-0.ts", small);
    assets.set("/small/segment-1.ts", small);
    failSegments();
    await assert.rejects(
        download(name, "small", ...flags),
        (err) => /音视频流参数变化/.test(err.stderr) && /160/.test(err.stderr)
    );
    assert.deepEqual(requests, ["/small/media.m3u8", "/small/segment-0.ts"]);
    assert.deepEqual(await readFile(path.join(dir, "tsFile", "000000.ts")), original);
    assert.ok(!(await readdir(dir)).some((f) => f.startsWith("probe-")));
    failSegments();
    await download(name, "small", ...flags, "--forceRedownload", "true");
    assert.deepEqual(requests, ["/small/media.m3u8", "/small/segment-0.ts", "/small/segment-1.ts"]);
    assert.deepEqual(await readFile(path.join(dir, "tsFile", "000001.ts")), small);
});

test("streaming file:// resume probes a fresh MAP and protects the checkpoint on conflicts", async () => {
    const name = "probe-map";
    const dir = path.join(root, name);
    const flags = ["--streamMerge", "true", "--streamMergeFMP4", "true"];
    failSegments("/fmp4/segment-5.m4s");
    await assert.rejects(download(name, "fmp4", ...flags), (err) => /末尾 1/.test(err.stderr));
    const checkpoint = await readFile(path.join(dir, "stream_merge_state.json"));
    const small = await run(
        "ffmpeg",
        [
            "-v",
            "error",
            "-i",
            "pipe:0",
            "-vf",
            "scale=160:90",
            "-c:v",
            "libx264",
            "-c:a",
            "copy",
            "-movflags",
            "empty_moov+frag_keyframe",
            "-f",
            "mp4",
            "pipe:1",
        ],
        Buffer.concat([initMap, assets.get("/fmp4/segment-0.m4s")])
    );
    assets.set("/small-map/media.m3u8", assets.get("/fmp4/media.m3u8"));
    assets.set("/small-map/init.mp4", small.subarray(0, small.indexOf("moof") - 4));
    failSegments();
    await assert.rejects(download(name, "fmp4", ...flags, "--streamMergeFMP4", "false"), (err) =>
        /streamMergeFMP4/.test(err.stderr)
    );
    await assert.rejects(
        download(name, "small-map", ...flags),
        (err) => /音视频流参数变化/.test(err.stderr) && /160/.test(err.stderr)
    );
    assets.set("/small-map/init.mp4", Buffer.from("not a media file"));
    await assert.rejects(download(name, "small-map", ...flags, "--forceRedownload", "true"), (err) =>
        /FFmpeg 未能识别/.test(err.stderr)
    );
    assert.deepEqual(await readFile(path.join(dir, "!MAP.ts")), initMap);
    assert.deepEqual(await readFile(path.join(dir, "stream_merge_state.json")), checkpoint);
    failSegments();
    await runWorker(["--url", pathToFileURL(dir).href]);
    assert.deepEqual(requests, ["/fmp4/media.m3u8", "/fmp4/init.mp4", "/fmp4/segment-5.m4s"]);
    await assertContinuousFile(name, 12);
});

test("forceRedownload discards old streaming output when switching to cached downloads", async () => {
    for (const fmp4 of [true, false]) {
        const name = `reset-stream-${fmp4}`;
        const dir = path.join(root, name);
        const flags = ["--streamMerge", "true", "--streamMergeFMP4", String(fmp4)];
        failSegments("/ts/segment-5.ts");
        await assert.rejects(download(name, "ts", ...flags), (err) => /末尾 1/.test(err.stderr));
        const state = path.join(dir, "stream_merge_state.json");
        const { parts } = JSON.parse(await readFile(state));
        await stat(parts[0]);
        failSegments();
        await download(name, "ts", "--forceRedownload", "true");
        await assert.rejects(stat(state), { code: "ENOENT" });
        await assert.rejects(stat(parts[0]), { code: "ENOENT" });
        assert.equal(requests.filter((p) => p.endsWith(".ts")).length, 6);
        await assertContinuousFile(name, 12);
    }
});

test("a Worker time range includes only the segments overlapping its boundaries", async () => {
    failSegments();
    const name = "time-range";
    await download(name, "ts", "--range", "00:00:02-00:00:06", "--streamMerge", "true", "--streamMergeFMP4", "true");

    assert.deepEqual(requests, ["/ts/media.m3u8", "/ts/segment-1.ts", "/ts/segment-2.ts"]);
    await assertContinuousFile(name, 4);
});

test("cached downloads use the selected range as the percentage denominator", async () => {
    failSegments("/ts/segment-1.ts");
    await assert.rejects(
        download("below-limit", "ts", "--range", "0-4", "--maxFailedSegments", "19%", "--forceMerge", "true"),
        (err) => err.code === 1 && /上限/.test(err.stderr + err.stdout)
    );
    assert.ok(!requests.includes("/ts/segment-2.ts"));
    await assert.rejects(stat(path.join(root, "below-limit.mp4")), { code: "ENOENT" });

    failSegments("/ts/segment-1.ts");
    const { stdout, stderr } = await download("at-limit", "ts", "--range", "0-4", "--maxFailedSegments", "20%");
    assert.match(stdout, /下载进度: 4\/5-1 \(80\.00%\)/);
    assert.match(stderr, /合并时跳过 1 个下载失败的分片，编号为 1\r?\n/);
    assert.ok(requests.includes("/ts/segment-4.ts"));
    assert.ok(!requests.includes("/ts/segment-5.ts"));
    await stat(path.join(root, "at-limit.mp4"));
});

test("streaming MP4 accepts an omitted limit and keeps downloading", async () => {
    failSegments("/ts/segment-2.ts", "/ts/segment-3.ts");
    const { stdout, stderr } = await download("stream-mp4", "ts", "--streamMerge", "true");
    assert.match(stdout, /下载进度: 4\/6-2 \(66\.67%\) -- ([^/\r\n]+)\/\1 \(/);
    assert.doesNotMatch(stdout + stderr, /Input #0|frame=\s*\d+/);
    assert.deepEqual(stderr.match(/分片 \[\d+\] 下载失败(?=\r?$)/gm), ["分片 [2] 下载失败", "分片 [3] 下载失败"]);
    assert.doesNotMatch(stderr, /流式合并中跳过/);
    assert.deepEqual(stderr.match(/本轮流式合并跳过[^\r\n]*/g), ["本轮流式合并跳过 2 个下载失败的分片，编号为 2、3"]);
    assert.ok(requests.includes("/ts/segment-5.ts"));
    await stat(path.join(root, "stream-mp4.mp4"));
    const logDir = path.join(root, "stream-mp4");
    const logFile = (await readdir(logDir)).find((name) => name.endsWith(".log"));
    assert.ok(logFile);
    assert.match(await readFile(path.join(logDir, logFile), "utf8"), /FFmpeg 封装日志/);
});

test("streaming fMP4 compresses a gap and resumes from the recorded media position", async () => {
    failSegments("/ts/segment-2.ts", "/ts/segment-4.ts");
    const flags = ["--streamMerge", "true", "--streamMergeFMP4", "true", "--maxFailedSegments", "1"];
    await assert.rejects(
        download("stream-resume", "ts", ...flags),
        (err) => err.code === 1 && /上限/.test(err.stderr + err.stdout)
    );
    const state = JSON.parse(await readFile(path.join(root, "stream-resume", "stream_merge_state.json"), "utf8"));
    assert.equal(state.nextOffset, 4);
    assert.equal(state.skippedCount, 1);
    assert.equal(Object.keys(state.fmp4.tracks).length, 2);
    await appendFile(state.parts[0], "partial uncommitted write");

    failSegments("/ts/segment-2.ts", "/ts/segment-5.ts");
    await assert.rejects(
        download("stream-resume", "ts", ...flags),
        (err) => err.code === 1 && /上限/.test(err.stderr + err.stdout)
    );
    assert.ok(!requests.includes("/ts/segment-2.ts"));
    assert.ok(!requests.includes("/ts/segment-3.ts"));

    failSegments("/ts/segment-2.ts");
    await unlink(path.join(root, "stream-resume", "tsFile", "000000.ts"));
    const { stdout, stderr } = await download("stream-resume", "ts", ...flags);
    assert.match(stdout, /下载进度: 4\/6-1 \(66\.67%\)/);
    assert.match(stdout, /下载进度: 5\/6-1 \(83\.33%\)/);
    assert.doesNotMatch(stdout, /下载进度: 6\/6/);
    assert.doesNotMatch(stdout + stderr, /Input #0|frame=\s*\d+/);
    assert.deepEqual(stderr.match(/续传前的流式合并已跳过[^\r\n]*/g), ["续传前的流式合并已跳过 1 个下载失败的分片"]);
    assert.doesNotMatch(stderr, /本轮流式合并跳过/);
    assert.ok(requests.includes("/ts/segment-0.ts"));
    assert.ok(requests.includes("/ts/segment-5.ts"));
    assert.ok(!requests.includes("/ts/segment-4.ts"));
    await assertContinuousFile("stream-resume", 10);
});

test("streaming progress combines failures confirmed before and after resuming", async () => {
    const name = "stream-resume-more-failures";
    const flags = ["--streamMerge", "true", "--streamMergeFMP4", "true"];
    failSegments("/ts/segment-1.ts", "/ts/segment-3.ts");
    await assert.rejects(
        download(name, "ts", ...flags, "--maxFailedSegments", "1"),
        (err) => err.code === 1 && /上限/.test(err.stderr)
    );

    failSegments("/ts/segment-4.ts");
    const { stdout } = await download(name, "ts", ...flags, "--maxFailedSegments", "2");
    assert.match(stdout, /下载进度: 2\/6-1 \(33\.33%\)/);
    assert.match(stdout, /下载进度: 4\/6-2 \(66\.67%\) -- ([^/\r\n]+)\/\1 \(/);
});

test("cached download-only mode retains the successful fragments", async () => {
    failSegments("/ts/segment-1.ts");
    const { stderr } = await download("cache-only", "ts", "--noMerge", "true", "--enableDelAfterDone", "true");
    assert.doesNotMatch(stderr, /合并时跳过/);
    await stat(path.join(root, "cache-only", "tsFile", "000005.ts"));
    await assert.rejects(stat(path.join(root, "cache-only.mp4")), { code: "ENOENT" });
});

test("streaming fMP4 includes MAP initialization for each group of successful segments", async () => {
    failSegments("/fmp4/segment-1.m4s", "/fmp4/segment-4.m4s");
    const { stderr } = await download(
        "stream-map",
        "fmp4",
        "--streamMerge",
        "true",
        "--streamMergeFMP4",
        "true",
        "--maxFailedSegments",
        "0.5"
    );
    assert.deepEqual(stderr.match(/分片 \[\d+\] 下载失败(?=\r?$)/gm), ["分片 [1] 下载失败", "分片 [4] 下载失败"]);
    assert.doesNotMatch(stderr, /流式合并中跳过/);
    assert.deepEqual(stderr.match(/本轮流式合并跳过[^\r\n]*/g), ["本轮流式合并跳过 2 个下载失败的分片，编号为 1、4"]);
    await assertContinuousFile("stream-map", 8);
});

test("interrupting a streaming download before the next successful segment leaves the gap retryable", async () => {
    for (const mode of ["mp4", "fmp4"]) {
        const name = `interrupted-${mode}`;
        const flags = ["--streamMerge", "true", "--streamMergeFMP4", String(mode === "fmp4"), "--streamMergeForceMerge", "true"];
        failSegments("/ts/segment-2.ts", "/ts/segment-3.ts");
        const arrival = Promise.withResolvers();
        const release = Promise.withResolvers();
        interceptRequest = (pathname) => {
            if (pathname === "/ts/segment-4.ts") {
                arrival.resolve();
                return release.promise;
            }
        };
        // Notify only the worker so FFmpeg can finish its current output normally on Windows and Unix.
        const handler = encodeURIComponent(
            "process.stdin.once('data', () => { process.stdin.pause(); process.emit('SIGINT'); });"
        );
        const running = startDownload(name, "ts", flags, ["--import", `data:text/javascript,${handler}`]);
        let stderr;
        try {
            await Promise.race([arrival.promise, running.then(() => assert.fail("worker exited before the held request"))]);
            running.child.stdin.end("interrupt");
            ({ stderr } = await running);
        } finally {
            interceptRequest = undefined;
            release.resolve(404);
        }
        assert.match(stderr, /分片 \[2\] 下载失败\r?\n/);
        assert.doesNotMatch(stderr, /流式合并中跳过|本轮流式合并跳过/);
        const checkpoint = JSON.parse(await readFile(path.join(root, name, "stream_merge_state.json"), "utf8"));
        assert.equal(checkpoint.nextOffset, 2);
        assert.equal(checkpoint.skippedCount, 0);
        if (mode === "fmp4") {
            const videoTrack = Object.values(checkpoint.fmp4.tracks).find(({ timescale }) => timescale === 90_000);
            assert.equal(Number(videoTrack.decodeEnd) / videoTrack.timescale, 4);
        }

        failSegments();
        await download(name, "ts", ...flags);
        assert.ok(requests.includes("/ts/segment-2.ts"));
        assert.ok(requests.includes("/ts/segment-3.ts"));
        assert.ok(!requests.includes("/ts/segment-1.ts"));
        if (mode === "fmp4") await assertContinuousFile(name, 12);
        else await stat(path.join(root, `${name}.mp4`));
    }
});

test("a concurrent Worker resumes at the first unconfirmed tail segment", async () => {
    const name = "concurrent-tail";
    const flags = [
        "--streamMerge",
        "true",
        "--streamMergeFMP4",
        "true",
        "--concurrency",
        "3",
        "--timeout",
        "2500",
        "--totalTimeout",
        "5000",
    ];
    failSegments("/ts/segment-5.ts");
    const tailRequested = Promise.withResolvers();
    interceptRequest = (pathname) => {
        if (pathname === "/ts/segment-5.ts") {
            tailRequested.resolve(true);
        }
        if (pathname === "/ts/segment-4.ts") {
            return tailRequested.promise.then((requested) => (requested ? 404 : 503));
        }
    };
    try {
        await assert.rejects(
            download(name, "ts", ...flags),
            (err) => err.code === 1 && /末尾 2 个分片下载失败，已保存断点/.test(err.stderr)
        );
        assert.ok(requests.includes("/ts/segment-5.ts"));
        const checkpoint = JSON.parse(await readFile(path.join(root, name, "stream_merge_state.json"), "utf8"));
        assert.equal(checkpoint.nextOffset, 4);
        assert.equal(checkpoint.skippedCount, 0);
    } finally {
        interceptRequest = undefined;
        tailRequested.resolve(false);
    }

    failSegments();
    await download(name, "ts", ...flags);
    assert.deepEqual([...requests].sort(), ["/ts/media.m3u8", "/ts/segment-0.ts", "/ts/segment-4.ts", "/ts/segment-5.ts"]);
    await assertContinuousFile(name, 12);
});

test("a streaming download preserves the checkpoint before an unconfirmed failed tail", async () => {
    failSegments("/ts/segment-4.ts", "/ts/segment-5.ts");
    const flags = ["--streamMerge", "true", "--streamMergeFMP4", "true"];
    await assert.rejects(download("failed-tail", "ts", ...flags), (err) => {
        assert.match(err.stdout, /下载进度: 4\/6 \(66\.67%\)/);
        assert.doesNotMatch(err.stdout, /下载进度: \d+\/6-\d+/);
        assert.doesNotMatch(err.stderr, /本轮流式合并跳过/);
        return err.code === 1 && /末尾 2 个分片下载失败，已保存断点/.test(err.stderr);
    });
    const state = JSON.parse(await readFile(path.join(root, "failed-tail", "stream_merge_state.json"), "utf8"));
    assert.equal(state.nextOffset, 4);
    assert.equal(state.skippedCount, 0);
    await assert.rejects(stat(path.join(root, "failed-tail.mp4")), { code: "ENOENT" });

    failSegments();
    await download("failed-tail", "ts", ...flags);
    assert.ok(requests.includes("/ts/segment-4.ts"));
    assert.ok(requests.includes("/ts/segment-5.ts"));
    await assertContinuousFile("failed-tail", 12);
});

test("unconfirmed failures count toward the streaming limit without advancing the checkpoint", async () => {
    failSegments("/ts/segment-2.ts", "/ts/segment-3.ts", "/ts/segment-4.ts");
    await assert.rejects(
        download("unconfirmed-limit", "ts", "--streamMerge", "true", "--streamMergeFMP4", "true", "--maxFailedSegments", "2"),
        (err) => err.code === 1 && /上限/.test(err.stderr)
    );
    assert.ok(!requests.includes("/ts/segment-5.ts"));
    const state = JSON.parse(await readFile(path.join(root, "unconfirmed-limit", "stream_merge_state.json"), "utf8"));
    assert.equal(state.nextOffset, 2);
    assert.equal(state.skippedCount, 0);
});

test("streaming fMP4 can read a checkpoint created before track times were stored", async () => {
    failSegments("/ts/segment-3.ts");
    const flags = ["--streamMerge", "true", "--streamMergeFMP4", "true", "--skipFailedSegments", "false"];
    await assert.rejects(download("old-checkpoint", "ts", ...flags), (err) => err.code === 1);
    const checkpointPath = path.join(root, "old-checkpoint", "stream_merge_state.json");
    const { nextOffset, totalSegments, useFMP4, parts } = JSON.parse(await readFile(checkpointPath, "utf8"));
    await writeFile(checkpointPath, JSON.stringify({ nextOffset, totalSegments, useFMP4, parts }));

    failSegments();
    await download("old-checkpoint", "ts", ...flags);
    assert.ok(requests.includes("/ts/segment-3.ts"));
    assert.ok(!requests.includes("/ts/segment-2.ts"));
    await assertContinuousFile("old-checkpoint", 12);
});

test("the first media segment and MAP are required even with unlimited skips", async () => {
    failSegments("/fmp4/init.mp4");
    await assert.rejects(
        download("missing-map", "fmp4", "--streamMerge", "true"),
        (err) => err.code === 1 && /MAP 文件下载失败/.test(err.stderr + err.stdout)
    );
    assert.ok(!requests.includes("/fmp4/segment-0.m4s"));

    failSegments("/fmp4/segment-0.m4s");
    await assert.rejects(
        download("missing-first", "fmp4", "--streamMerge", "true"),
        (err) => err.code === 1 && /首分片下载失败/.test(err.stderr + err.stdout)
    );
    assert.ok(!requests.includes("/fmp4/segment-1.m4s"));
});
