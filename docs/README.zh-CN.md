# SlotTrail · 本地存档管理与进度对比

[English](../README.md) · [桌面版操作指南](Desktop.zh-CN.md) · [样本与测试](evidence.md)

## 桌面版

解压后，Windows 双击 `SlotTrail.exe`。macOS 和 Linux 在终端运行 `./SlotTrail`。界面会在本机浏览器打开。保留程序窗口，退出时按 Ctrl+C。测试版未经开发者证书签名或 Apple 公证。

![手动存档、覆盖和自动备份](library.png)

- **手动存档**　在游戏中保存后，给磁盘上的版本加备注并长期备份。点「覆盖存档」可写回对应槽位。
- **备份被覆盖的存档**　自动模式长期保留普通覆盖前的旧档。手动模式在覆盖时选择是否长期保留。未勾选的旧档也能在 3 天内恢复。另可勾选「游戏保存时也备份」，在程序开启时滚动保留最近 5 份。
- **进度实况**　先关闭游戏并暂停云同步，备份 A、B 和原档。按顺序载入两份副本，每次在游戏内选择当前槽位。可共享游戏窗口并截图，退出游戏后再结束本轮。试玩产生的新进度独立保留 72 小时。
- **保留版本**　选 A、选 B，或两份都留并指定游戏使用的版本。未选择的副本从确认起保留 72 小时，到期前可恢复或转为长期。已长期保留的副本不受影响。

![进度实况选择页，画面来自独立测试场景](live-review.png)

上图由本机测试场景分别读取第 4 关和第 8 关的临时存档生成。实际游戏需要先安装并自行读档。截图仅保留在当前页面。详细的存档位置、支持范围和中断处理见[桌面版操作指南](Desktop.zh-CN.md)。

## 只读对比与 Steam 记录

双击 `SlotTrail.html` 即可离线对比文件、核对 Steam 同步记录和导出 ZIP。写入游戏槽位、自动备份和进度实况需要桌面版。

![存档进度对比](compare.png)

## 遇到冲突，先保留两个版本

暂缓覆盖或删除，避免反复启动游戏。把每台设备的整个存档目录复制到不同的、不会被同步的备份目录。若 [Steam 官方远程存储页](https://store.steampowered.com/account/remotestorage) 有文件，可另外备份为第三份。[Steam 云说明](https://help.steampowered.com/zh-cn/faqs/view/68D2-35AB-09A9-7678)

1. 在近期桌面浏览器打开 `index.html` 或构建好的 `SlotTrail.html`。示例里 A 修改得更晚，B 在游戏里多过了六天。
2. 点「同步记录」。A 的成功回执对应 `SaveGameInfo`，主存档发生冲突。B 有主存档上传成功的记录。两边时间未对齐时不会把记录强行合并。
3. 点“用我的文件”，选择两份存档或文件夹。第一次成功导入会清掉所有演示数据。也可只看日志，无需导入存档。
4. 同步页可按 AppID、完整路径或精确文件名筛选。看不懂日志时，可先预览脱敏报告再决定是否分享。

## 游戏日期、技能与物品差异

[查看完整对比示例](impact.png)

- 点「查看差异」，用「A → B」和「B → A」切换方向。示例里 B 的日期晚 6 天，钓鱼等级从 8 变成 6，还少一道配方和 500 点好感度。只有两边都能读取的字段才会参加计算。余额和角色状态变化有时只是正常消耗。
- 只有一台设备也能对照。选择含主文件和 `_old`、`.old` 或 `.bak` 备份的同一目录，选择“对照同目录备份”。此处的 A 指当前文件，B 指备份文件。文件名需唯一，世界标识冲突时不会配对。
- “打包两份原文件”会复核 SHA-256，在本机生成 ZIP，内含 `A/`、`B/` 和 `SHA256SUMS.txt`。无法安全保留的文件名会改成 `save.bin`。此包包含私人存档，只覆盖当前文件对。还应完整备份所在游戏目录和相关文件。
- 在每台设备导入 Steam 的 `userdata/<账户>/<AppID>/remotecache.vdf`，也可与存档一起选中。每份缓存最多 4 MiB。优先按相对路径，再按唯一文件名，用文件大小和 Steam 记录的 SHA-1 核对两份内容。缓存只反映当时的本机记录，无法确认目前云端版本。

## 对比页支持的格式

- 《星露谷物语》读取未压缩的农场主存档 XML，核对农场编号、日期、钱包、技能、矿井深度、配方、成就和好感度等。请选以农场命名的主文件，`SaveGameInfo` 只有摘要。
- RimWorld 读取 `.rws` 和 `.rws.gz` 中的 `ticksGame` 和双方都有记录的研究项目点数。60,000 刻约为游戏内一天。
- Minecraft Java 读取 `level.dat` 的 `Data.Time` 及可用的经验、生命、饱食度、分数，基岩版读取 `currentTick`。世界时间不等于玩家个人时长，相同种子也不保证是同一世界。
- 未支持的格式仍可以核对 SHA-256、大小和修改时间。复制文件、解压、重新同步都可能改变修改时间。
- 每侧最多 512 个文件，共 256 MiB，单个文件 96 MiB。进度解析上限为 32 MiB，包含解压后数据。文件夹按相对路径和两侧唯一同名文件配对，重名歧义留给用户确认。

## 找日志和导出

Windows 常用 `C:\Program Files (x86)\Steam\logs\cloud_log.txt`。Linux 和 Steam Deck 常用 `~/.local/share/Steam/logs/cloud_log.txt`。macOS 常用 `~/Library/Application Support/Steam/logs/cloud_log.txt`。自定义安装请在 Steam 根目录找 `logs`。

支持时间戳和 `[AppID …]` 开头的英文日志，每份最多 16 MiB 和 60,000 个已映射事件。缺失回执不代表存档已丢失，日志也不能证明当前服务器内容。需要找回存档时，请检查桌面版备份库或其他独立副本。

脱敏 JSON 按当前游戏和精确文件名筛选，至多 500 条，不受设备和事件视图过滤影响。报告包含数量、AppID、设备代号、事件类型、行号、匿名文件编号和相对时间。原始路径、文件名、原文、哈希和绝对时间不导出。请预览后决定是否分享。

## 本地开发

网页和命令行使用 Node.js 22+。桌面版使用 Go 1.25+ 标准库。界面测试另需 Playwright 和 Chromium。

```sh
npm test
npm run build
go test ./...
npm run build:desktop
npm run test:desktop:ui
node bin/slottrail.cjs --demo
node bin/slottrail.cjs --demo --keep B
node bin/slottrail.cjs --save-a fileA --save-b fileB --cache-a deviceA/remotecache.vdf --keep A
node bin/slottrail.cjs --demo --json
node examples/generate.cjs
```

`--a` 与 `--b` 指定两台设备日志，`--save-a` 与 `--save-b` 指定两份存档，`--app` 和 `--file` 用于精确筛选。常规终端输出含本地文件名和时间，`--json` 输出脱敏结果。时区参数 `--tz-a`、`--tz-b` 单位为分钟，东八区填 480。目录对比请用浏览器版。
