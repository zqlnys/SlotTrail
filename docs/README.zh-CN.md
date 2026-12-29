# SlotTrail · 游戏存档对比

[English](../README.md) · [样本和验证方法](evidence.md)

存档冲突时，文件修改时间、游戏内进度和 Steam 上传记录可能指向不同的版本。SlotTrail 把这三件事分开给你看。全程在本机读取，不连接 Steam，不改写存档。

![存档进度对比](compare.png)

## 遇到冲突，先保留两个版本

暂缓覆盖或删除，避免反复启动游戏。把每台设备的整个存档目录复制到不同的、不会被同步的备份目录。若 [Steam 官方远程存储页](https://store.steampowered.com/account/remotestorage) 有文件，可另外备份为第三份。[Steam 云说明](https://help.steampowered.com/zh-cn/faqs/view/68D2-35AB-09A9-7678)

1. 在近期桌面浏览器打开 `index.html` 或构建好的 `SlotTrail.html`。示例里 A 修改得更晚，B 在游戏里多过了六天。
2. 点“看同步记录”。A 的成功回执对应 `SaveGameInfo`，主存档发生冲突。B 有主存档上传成功的记录。两边时间未对齐时不会把记录强行合并。
3. 点“用我的文件”，选择两份存档或文件夹。第一次成功导入会清掉所有演示数据。也可只看日志，无需导入存档。
4. 同步页可按 AppID、完整路径或精确文件名筛选。看不懂日志时，可先预览脱敏报告再决定是否分享。

## 支持范围

- 《星露谷物语》读取未压缩的农场主存档 XML，核对农场编号和日期。请选以农场命名的主文件，`SaveGameInfo` 只有摘要。
- RimWorld 读取 `.rws` 和 `.rws.gz` 中的 `ticksGame`。60,000 刻约为游戏内一天。
- Minecraft Java 读取 `level.dat` 的 `Data.Time`，基岩版读取 `currentTick`。世界时间不等于玩家个人时长，相同种子也不保证是同一世界。
- 未支持的格式仍可以核对 SHA-256、大小和修改时间。复制文件、解压、重新同步都可能改变修改时间。
- 每侧最多 512 个文件，共 256 MiB，单个文件 96 MiB。进度解析上限为 32 MiB，包含解压后数据。文件夹按相对路径和两侧唯一同名文件配对，重名歧义留给用户确认。

## 找日志和导出

Windows 常用 `C:\Program Files (x86)\Steam\logs\cloud_log.txt`。Linux 和 Steam Deck 常用 `~/.local/share/Steam/logs/cloud_log.txt`。macOS 常用 `~/Library/Application Support/Steam/logs/cloud_log.txt`。自定义安装请在 Steam 根目录找 `logs`。

支持时间戳和 `[AppID …]` 开头的英文日志，每份最多 16 MiB 和 60,000 个已映射事件。缺失回执不代表存档已丢失，日志也不能证明当前服务器内容。工具不会替你确认覆盖，没有找回已经丢失存档的能力。

脱敏 JSON 按当前游戏和精确文件名筛选，至多 500 条，不受设备和事件视图过滤影响。报告包含数量、AppID、设备代号、事件类型、行号、匿名文件编号和相对时间。原始路径、文件名、原文、哈希和绝对时间不导出。请预览后决定是否分享。

## 本地开发

只需 Node.js 22 或更高版本。无需安装运行依赖。

```sh
npm test
npm run build
node bin/slottrail.cjs --demo
node bin/slottrail.cjs --demo --json
node examples/generate.cjs
```

`--a` 与 `--b` 指定两台设备日志，`--save-a` 与 `--save-b` 指定两份存档，`--app` 和 `--file` 用于精确筛选。常规终端输出含本地文件名和时间，`--json` 输出脱敏结果。时区参数 `--tz-a`、`--tz-b` 单位为分钟，东八区填 480。目录对比请用浏览器版。
