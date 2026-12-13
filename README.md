# MimicM3U8Downloader 拟态M3U8下载器

🚀 **一款可对抗防爬策略的反TLS指纹 M3U8 视频流下载器**

本项目基于 `impit` 库，能够**完美模拟真实浏览器的 TLS 指纹**，绕过人机验证，实现稳定、高速的m3u8分片下载与自动合并

GitHub: <https://github.com/DreamNya/MimicM3U8Downloader>

---

## ✨ 项目特性

- **TLS 指纹混淆**：模拟 Chrome 等主流浏览器的 TLS 握手特征，绕过 Cloudflare 防爬校验
- **多级 M3U8 嵌套解析**：支持 Master Playlist 递归解析，自动提取 BaseURL 并精准锁定最高清晰度视频流
- **动态 AES 解密**：流式解密标准 AES-128 加密分片，支持多密钥自动识别与平滑切换
- **自动处理伪装字节**：下载非标准加密分片时，尝试全自动处理伪装字节（文件头）
- **精准区间下载**： 支持解析并下载指定范围（Range）的分片，满足按需下载需求
- **流式断点续传**：集成分片完整性校验机制，支持中断进度秒传，大幅减少重复磁盘 I/O 损耗
- **多线程高效并发**：采用多线程异步并发请求，最大化利用网络带宽，提升下载吞吐量
- **高性能流式合并**：支持分片内存暂存并实时写入 FFmpeg 管道，跳过中间产物损耗，降低约 50% 磁盘 I/O 开销，有效提升合并效率并延长 SSD 使用寿命
- **FFmpeg 自动封装**：分片下载完成后自动调用 FFmpeg，实现无损、快速的合并与封装
- **三模一体化运行**

  1. **CLI 模式**：直接通过 Node.js 调用下载器
  2. **URL Protocol 协议**：支持浏览器或外部网页通过URL Protocol 协议唤醒下载器
  3. **HTTP 本地服务**：通过本地服务器 http 请求，一键唤醒下载器

### 预览

![preview](./preview/output.gif)

---

## 📦 安装

本项目有2种安装/使用方式可选，可根据自己实际情况选择

- Node.js模式需要在本地环境中安装Node.js，但可直接运行模块
- 编译模式无需安装Node.js，但编译文件解压后文件体积较大

### Node.js模式

克隆项目

```bash
git clone https://github.com/DreamNya/MimicM3U8Downloader.git
cd MimicM3U8Downloader
npm install
```

### 编译模式

下载编译后的文件

- **GitHub Release（多平台）**

```text
https://github.com/DreamNya/MimicM3U8Downloader/releases
```

- **蓝奏云分流（仅windows）**

```text
https://wwbwh.lanzouw.com/b01d72je4h
密码:496r
```

---

## 🛠️ 前置准备

### Node.js

> 编译模式可跳过

直接运行源码需要 **Node.js v23.6.0 或更高版本**，推荐使用 **Node.js v26 LTS**

（低版本Node.js请手动添加flag`--experimental-strip-types`或使用`ts-node`）

### FFmpeg

无论是Node.js模式还是编译模式均需安装FFmpeg

请确保本地环境中已经安装 FFmpeg，且正确配置**环境变量**

---

## 📝 配置文件说明

项目包含两个全局配置文件，位于 `config/` 目录

### 📂 config/server.setting.json

> 请将 `config/[example]server.setting.json` 复制为 `config/server.setting.json` 以正确生效用户配置

本地 http 服务器配置参数

| 参数   | 类型   | 默认值  | 说明                   |
| ------ | ------ | ------- | ---------------------- |
| `Port` | string | `12345` | 本地 http 服务监听端口 |

---

### 📂 config/worker.setting.json

> 请将 `config/[example]worker.setting.json` 复制为 `config/worker.setting.json` 以正确生效用户配置

下载器全局配置参数

| 参数                    | 类型             | 默认值     | 说明                                                                                                                                             |
| ----------------------- | ---------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `browser`               | string           | `"chrome"` | 模拟 TLS 指纹浏览器名称 <br> 详见 [<https://apify.github.io/impit/js/types/Browser.html>]                                                        |
| `proxyUrl`              | string           | `""`       | 代理服务器地址，例如 `http://127.0.0.1:10808`                                                                                                    |
| `headers`               | object           | `{}`       | 请求头（同时用于请求m3u8文件及分片）<br />（Referer、Cookies 等）                                                                                |
| `range`                 | string           | `""`       | 分片选择范围 详见 [[range设置格式](#range设置格式)]                                                                                              |
| `concurrency`           | number           | `16`       | 分片并发请求数                                                                                                                                   |
| `maxRetries`            | number           | `3`        | 网络请求失败时自动重试次数（403 404时不会重试）                                                                                                  |
| `timeout`               | number           | `60000`    | 数据下载超时（毫秒）<br />分片创建请求后，若超过 timeout 未收到响应，则判定为超时<br />分片收到响应后，若连续 timeout 未收到新数据，则判定为超时 |
| `totalTimeout`          | number           | `600000`   | 分片连接超时（毫秒）<br />分片创建请求后，若超过 totalTimout 未完成下载，则判定为超时<br />（可防止长时间低速下载）                              |
| `streamMerge`           | boolean          | `false`    | 流式合并（启用后忽略`noMerge`, `forceMerge`） <br>流式合并模式参数作用 详见 [[下载模式对比](#下载模式对比)] （下同）                             |
| `streamMergeFMP4`       | boolean          | `false`    | 流式合并时输出格式为fMP4<br />（启用后忽略`streamMergeForceMerge`）                                                                              |
| `streamMergeForceMerge` | boolean          | `false`    | 流式合并断点续传时强制将多个mp4片段合并为1个mp4文件                                                                                              |
| `noMerge`               | boolean          | `false`    | 分片下载完毕不自动合并                                                                                                                           |
| `forceMerge`            | boolean          | `false`    | 分片下载不完整时强制合并                                                                                                                         |
| `forceRedownload`       | boolean          | `false`    | 断点续传缓存校验失败后是否强制清空缓存重新下载                                                                                                   |
| `skipFailedSegments`    | boolean          | `false`    | 分片下载失败后是否跳过                                                                                                                           |
| `maxFailedSegments`     | number \| string | `0`        | 最多可跳过的失败分片数<br />整数 `3` 允许跳过 3 片，`"10%"` 按 `range` 选中的媒体分片数计算并向下取整<br />省略或传入小于 1 的数值表示无上限     |
| `enableDelAfterDone`    | boolean          | `false`    | 下载完毕后删除临时文件夹                                                                                                                         |
| `pauseAfterDone`        | boolean          | `true`     | 下载完毕后暂停交互窗口                                                                                                                           |
| `debug`                 | boolean          | `false`    | 记录debug中间产物                                                                                                                                |

---

### 🌐 Payload

每次调用下载器时必须传递的参数

| 参数       | 类型   | 是否必须传递 | 说明                                                               |
| ---------- | ------ | ------------ | ------------------------------------------------------------------ |
| `url`      | string | 必须         | m3u8 请求地址                                                      |
| `saveName` | string | 必须         | 视频存储文件名（不包括后缀）<br>（如果文件名不合法则降级为时间戳） |
| `workDir`  | number | 必须         | 视频存储目录（临时文件也会存储在该目录下）                         |

其余非必须传递参数与下载器全局配置参数规则相同，如果传递则在该次调用中覆盖全局配置中对应的配置

### 📎 配置附录

#### 下载模式对比

| 模式对比     | 缓存后再合并（默认模式） | 流式实时合并                                                                                                                 | 流式实时合并(fMP4)                                             |
| ------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **配置项**   | `streamMerge: false`     | `streamMerge: true`<br/>`streamMergeFMP4: false`                                                                             | `streamMerge: true`<br>`streamMergeFMP4: true`                 |
| **视频格式** | 标准mp4                  | 标准mp4                                                                                                                      | fMP4                                                           |
| **磁盘写入** | 总是 **2 倍** 视频大小   | 正常下载：**1 倍** 视频大小<br>断点续传不合并：**1 倍** 视频大小<br>断点续传后合并：**2 倍** 视频大小                        | 总是 **1 倍** 视频大小                                         |
| **断点续传** | **支持**                 | **有限支持***                                                                                                                | **有限支持***                                                  |
| **内存占用** | 无额外占用               | 最多额外占用<br /> `[并发数 * 分片平均大小]` 内存                                                                            | 最多额外占用<br /> `[并发数 * 分片平均大小]` 内存              |
| **备注**     | 无                       | 仅**断点续传**时<br />如果`streamMergeForceMerge`<br />为`false`：生成多个独立mp4片段<br />为`true`：将所有片段合并为完整mp4 | 该模式仍在测试中\*\*<br>可能存在未知Bug<br>欢迎在 ISSUE 中反馈 |

> \* 仅在下载过程中发生网络错误、连接异常等下载流中断时支持断点续传继续下载（此时FFmpeg合并的均为干净数据）  
> \- 若发生校验/合并异常则不支持断点续传（说明此时FFmpeg合并数据已被污染）  
> \- 受Node.js限制，如果模块被用户强行退出将不支持断点续传（无法通知并等待FFmpeg进行EOL截断）  
> \- 如需手动中断下载，请在CLI中按下Ctrl+C，如此模块可以安全退出并保留断点
>
> \** fMP4模式原理涉及元数据校验及重写，非常复杂，可能存在极端边界情况、非预期情况  
> \- 详见 [src/core/transform/fMP4.ts](src/core/transform/fMP4.ts)

#### 下载模式工作原理

- 缓存后再合并：流式下载分片 ➔ **流式写入硬盘缓存** ➔ 读取所有缓存 ➔ 调用 FFmpeg 合并 ➔ **写入最终视频**
- 流式实时合并：流式下载分片 ➔ **未合并分片暂存内存** ➔ 按顺序推入 FFmpeg 流 ➔ **实时流式合并写入最终视频**

> 默认（传统）模式，先将分片下载到磁盘缓存再进行合并，这样会进行2倍读写I/O
>
> 流式实时合并模式，会将分片下载到内存，然后直接通过管道传递给FFmpeg进行合并且流式写入磁盘，这样则减少了额外的读写I/O  
> 流式实时合并最多将[并发数]个分片暂存在内存中（而非所有分片），无需担心内存溢出  
> 假设并发数为16、分片平均大小500KB，则最多额外占用16*500KB=8MB内存

#### 断点续传与缓存校验

同一 `workDir` 和 `saveName` 共用一个临时目录

> 请避免不同视频任务使用相同 `workDir` 和 `saveName`

- 下载器在临时目录的 `download_metadata.json` 中保存原始 Payload、生效配置、分片总数、选中数量、时长、MAP 标记以及 FFmpeg 解析的音视频信息
- 每次断点续传时会先校验视频合并关键参数 `range`、实际选中的分片索引、原始和选中分片数、是否有 MAP、`streamMerge`、流式模式下的 `streamMergeFMP4`以及通过 FFmpeg 比较音视频流的数量、顺序、编码、视频分辨率、音频采样率和声道布局
  - 视频合并非关键参数不会进行校验，例如：URL、鉴权信息、密钥、IV、并发数等
  - 关键参数校验**通过**后，下载器会将当前任务和断点续传任务*视为*同一任务，继续进行下载合并
  - 关键参数校验**失败**后，如果参数`forceRedownload`仍默认为`false`则抛出错误终止下载，显式传入`true`后将清空旧缓存重新下载

#### 通过本地临时目录恢复任务断点续传

当 `url` 以 `file:///` 开头，则本次下载将从本地临时目录恢复任务

> `url` 指向的目录必须包含原任务元数据 `download_metadata.json`

- 传入的以 `file:///` 开头的 `url` 仅用于定位临时目录
  - 实际下载`url`、`workDir` 和 `saveName` 均取自临时目录的`download_metadata.json`
  - 对于动态或鉴权 M3U8 请传入完整`url`，而非以这种方式断点续传
- 其余参数按「本次显式传入 > 历史生效配置 `payload` > 当前全局配置 > 默认值」覆盖
  - `headers` 将整体替换，传入 `{}` 可清空
- 元数据缺失、损坏、版本不兼容或目录与历史路径不符时将抛出错误终止下载

##### 请求示例

```bash
node src/bin/worker.ts --url "file:///D:/m3u8/测试视频"

MimicM3U8Downloader --url  "file:///D:/m3u8/测试视频"

GM_xmlhttpRequest({
    url: "http://127.0.0.1:12345",
    method: "POST",
    headers: {
        "Content-Type": "application/json",
    },
    data: JSON.stringify({
        url: "file:///D:/m3u8/测试视频",
    }),
    onload: (xhr) => console.log(xhr),
});

curl -X POST "http://127.0.0.1:12345" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "file:///D:/m3u8/测试视频",
  }'
```

> CLI、URL Protocol 和 HTTP Server 均支持通过本地临时目录恢复任务断点续传

#### range设置格式

*以下格式2选1，不可混用

| 范围分类       | 示例格式                                | 实际下载范围 / 行为说明                                                              |
| -------------- | --------------------------------------- | ------------------------------------------------------------------------------------ |
| **索引格式**   | `"123,128,130"`                         | 仅下载索引为 123、128、130 的分片（多分片用 `,` 分割）                               |
| (数字索引)     | `"120-"`                                | 下载从第 120 分片开始的所有后续分片                                                  |
|                | `"120-200"`                             | 下载闭区间 120 ~ 200 之间的所有分片                                                  |
|                | `"-200"`                                | 下载从开头第 0 分片到第 200 分片的所有分片                                           |
|                | `"110,120-130,150-180,185"`             | 支持复合区间（用`,`分隔）： <br> 同时下载 110、120～130、150～180 以及 185 分片      |
| **时间轴格式** | `"00:00:28-"`                           | 下载视频 28 秒之后的所有分片                                                         |
| (时间文本)     | `"-00:10:00"`                           | 下载视频 10 分钟之前的所有分片                                                       |
|                | `"00:00:28-00:10:00"`                   | 下载视频 28 秒到 10 分钟之间的所有分片                                               |
|                | `"00:00:28-00:10:00,00:15:00-00:16:00"` | 支持复合时间（用`,`分隔）： <br> 下载 28 秒～10 分钟 和 15 分钟～16 分钟内的所有分片 |

#### 配置优先级

同一配置项存在多个来源时，按以下优先级覆盖（高 → 低）：

1. `Payload` 传递的参数
2. `worker.setting.json` 中配置的全局静态参数
3. 下载器默认兜底参数

## 🚀 使用方法

下载器接收的数据格式为：

```text
m3u8mimic://<Base64(JSON Payload)>
```

Payload 格式参考

```json
{
  "url": "https://example.com/target.m3u8",
  "saveName": "视频保存名称",
  "workDir": "D:/m3u8",
  "headers": {
    "Referer": "https://example.com/",
    "Origin": "https://example.com/",
    "Cookie": "XXX"
  }
}
```

中文Base64编码参考

```ts
function BTOA(str: string): string {
  return btoa(String.fromCodePoint(...new TextEncoder().encode(str)));
}
```

---

### 模式一：CLI 命令行

直接在CLI中通过`--`传递参数  
_--headers必须为标准JSON_

- **Node.js模式**

```bash
node src/bin/worker.ts --url "https://example.com/target.m3u8" --saveName "视频保存名称" --workDir "D:/m3u8" --headers "{\"Referer\":\"https://example.com/\",\"Origin\":\"https://example.com/\"}'
```

- **编译模式**

```bash
MimicM3U8Downloader --url "https://example.com/target.m3u8" --saveName "视频保存名称" --workDir "D:/m3u8" --headers "{\"Referer\":\"https://example.com/\",\"Origin\":\"https://example.com/\"}'
```

---

### 模式二：URL Protocol 唤醒

注册 Windows URL Protocol 后，可以直接在浏览器或其他程序中访问`m3u8mimic://`协议链接启动下载器

#### 调用方式

在浏览器或本地直接打开协议链接即可

```text
m3u8mimic://<Base64(JSON Payload)>
```

例如：

```text
m3u8mimic://eyJ1cmwiOiJodHRwczovL2V4YW1wbGUuY29tL3RhcmdldC5tM3U4Iiwic2F2ZU5hbWUiOiLop4bpopHkv53lrZjlkI3np7AiLCJ3b3JrRGlyIjoiRDovbTN1OCIsImhlYWRlcnMiOnsiUmVmZXJlciI6Imh0dHBzOi8vZXhhbXBsZS5jb20ifX0=
```

#### 注册/更新/卸载协议

> 仅需注册一次、无需管理员权限、模块会自动配置调用路径

- **Node.js模式**

注册/更新协议

```bash
npm run registerUrlProtocol
```

卸载协议：

```bash
npm run unregisterUrlProtocol
```

- **编译模式**

注册/更新协议

```bash
MimicM3U8Downloader --register
```

卸载协议：

```bash
MimicM3U8Downloader --unregister
```

---

### 模式三：HTTP 本地服务

适合作为浏览器脚本或其他应用调用

> http本地监听模块与下载模块进程间互相独立，一方关闭不会影响另一方

默认监听（监听端口可通过`config/server.setting.json`修改）

```text
http://127.0.0.1:12345
```

#### 启动服务

- **Node.js模式**

```bash
npm run server
```

- **编译模式**

> 不要传递任何 -- 参数，否则视为CLI命令行模式直接调用下载模块（windows系统中直接双击运行即可）

```bash
MimicM3U8Downloader
```

#### 请求示例（UserScript）

```javascript
GM_xmlhttpRequest({
  url: "http://127.0.0.1:12345",
  method: "POST",
  headers: {
    "Content-Type": "application/json",
  },
  data: JSON.stringify({
    url: "https://example.com/target.m3u8",
    saveName: "视频保存名称",
    workDir: "D:/m3u8",
    headers: {
      Referer: location.href,
      Origin: location.origin,
    },
  }),
  onload: (xhr) => console.log(xhr),
});
```

#### 请求示例（curl）

```bash
curl -X POST "http://127.0.0.1:12345" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://example.com/target.m3u8",
    "saveName": "视频保存名称",
    "workDir": "D:/m3u8",
    "headers": {
      "Referer": "https://example.com",
      "Origin": "https://example.com",
    }
  }'
```

---

## 💻 开发

本项目在部分设计方面参考了`N_m3u8DL-CLI`项目

### npm 命令

| 用途             | 命令                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------- |
| 日常入口         | `npm run server` 启动服务，`npm run build` 构建，`npm run check` 检查代码             |
| 测试总入口       | `npm test` 依次运行代码回归和快速 HLS 测试                                            |
| 代码回归测试     | `npm run test:code` 检查播放列表、AES 解密、分片续传、Worker 选段和失败恢复等行为     |
| HLS 测试         | `npm run test:hls` 快速 HLS 测试，`test:hls:*` 提供长视频、续传、素材与本地服务等入口 |
| 单项代码维护     | `typecheck`、`lint`、`format:check`、`format`、`knip`                                 |
| Windows URL 协议 | `registerUrlProtocol`、`unregisterUrlProtocol`                                        |

### SEA单文件编译

使用 **Node.js v26 LTS（最低 v26.9.0）** 在目标平台构建  
SEA 将 TypeScript 源码和运行依赖嵌入可执行文件，启动时由 Node.js 擦除类型  
Worker 会将内置的 `impit` 原生模块提取到系统临时目录  
Windows 会复用已提取的模块，Linux 和 macOS 会在进程退出时清理

- **手动SEA编译方法（单平台）**

```bash
npm ci
npm run build
```

- **GitHub Action（多平台）**

```bash
.github\workflows\build.yml
```

### 本地 HLS 模拟下载测试

需要 Node.js 以及 PATH 上带 `drawtext` 和 `libx264` 的 FFmpeg、FFprobe  
生成器使用带画面计时的 H.264 + AAC 视频，每 2 秒切一片，提供明文 TS、明文 fMP4、AES-128 TS 和 加密MAP AES-128 fMP4

```bash
npm run test:hls:build           # 生成 12 秒和 5 分钟基准视频（仅需首次运行，后续所有测试可复用）

npm test                         # 依次运行以下两组测试
npm run test:code                # 播放列表、AES、磁盘续传和 Worker 端到端回归
npm run test:hls                 # 快速 HLS 测试（仅运行在内存、不写入磁盘）
npm run test:hls:5min            # 5 分钟 AES-128 fMP4，抽查 2 张关键帧
npm run test:hls:serve:cached    # 读取缓存并启动本地服务
npm run test:hls:resume          # 完整 Worker 的 AES-128 fMP4 续传
```

- 更多测试参数见 [本地 HLS 测试入口](./tests/local-hls/cli.mjs)

### TODO

- [ ] SAMPLE-AES解密 （不含DRM）
- [ ] 前端GUI

---

## 📄 开源协议

本项目基于 **MIT License** 开源
