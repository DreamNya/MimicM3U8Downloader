import { logger } from "#src/common/logger.ts";
import { progressTracker } from "#src/core/progressTracker.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

test("download and merge events share a 500 ms throttle without delaying speed samples or final progress", (t) => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    t.mock.timers.enable({ apis: ["setInterval"] });
    const advance = (ms) => {
        now += ms;
        t.mock.timers.tick(ms);
    };
    const lines = [];
    t.mock.method(logger, "print", (line) => lines.push(line));
    progressTracker.start(3, { completedBeforeRun: 0, bytesBeforeRun: 0, failedBeforeRun: 0 });
    t.after(() => progressTracker.stop());

    progressTracker.recordChunk(1024);
    progressTracker.recordSegmentDownloaded("1.ts", 1024);
    progressTracker.printThrottled();
    assert.match(lines[0], /0\+1\/3/);

    advance(499);
    progressTracker.recordStreamSegmentWritten();
    assert.equal(lines.length, 1);
    advance(1);
    progressTracker.recordSegmentDownloaded("2.ts", 1024);
    progressTracker.printThrottled();
    assert.match(lines[1], /1\+1\/3/);

    advance(499);
    progressTracker.recordStreamSegmentWritten();
    assert.equal(lines.length, 2);
    advance(1);
    assert.match(lines[2], /2\/3 .*1 KB\/s/);

    progressTracker.recordSegmentDownloaded("3.ts", 1024);
    progressTracker.printThrottled();
    progressTracker.recordStreamSegmentWritten();
    assert.equal(lines.length, 4);
    progressTracker.stop();
    assert.equal(lines.length, 5);
    assert.match(lines[4], /3\/3 \(100\.00%\)/);
});
