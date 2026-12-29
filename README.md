# SlotTrail

**When a newer file contains less progress, which copy should you investigate?**

[简体中文](docs/README.zh-CN.md) · [Validation cases](docs/evidence.md) · [Add a game reader](CONTRIBUTING.md)

Compare two game saves or folders and examine per-file Steam Cloud receipts offline. No account, server, installer or write access is needed. Keep independent backups of both versions.

![SlotTrail shows a newer file with an earlier in-game date](docs/compare.png)

## Try the conflict in 30 seconds

Open `index.html` in a recent desktop browser. Or run `npm run build` and take the single file `dist/SlotTrail.html` to either machine. Select **EN** for English.

1. In the synthetic example, A was modified later. B is **six in-game days ahead** in the same Stardew Valley farm.
2. Select **Check receipts**. A has an upload receipt for `SaveGameInfo` and a conflict for the main save. B has an explicit upload receipt for the main save.
3. Clear the filter to see batch events. Enter both UTC offsets only if you know them. The clocks otherwise stay separate.
4. Try your own copies. A successful first import clears all demo files and events. The app keeps data in memory until the session is cleared or the page is closed.

![Two devices, selected main file, anonymized report available](docs/logs.png)

## Before you choose a side

Avoid confirming an overwrite or repeatedly launching the game. Copy the complete save folder from each device to separate places outside sync. If the title offers remote files, save a third copy via [Steam Remote Storage](https://store.steampowered.com/account/remotestorage). See [Steam Support](https://help.steampowered.com/en/faqs/view/68D2-35AB-09A9-7678). SlotTrail cannot contact Steam, recover an already lost file, or decide which branch of a playthrough you prefer.

| Format | Fields compared | Caution |
|---|---|---|
| Stardew Valley main XML | Farm ID, year, season and day | Use the full farm file. `SaveGameInfo` is a summary |
| RimWorld `.rws` or `.rws.gz` | `ticksGame`, about 60,000 ticks per game day | The same seed can be used in different games |
| Minecraft Java `level.dat` | `Data.Time`, version and optional world seed | World ticks differ from personal play time |
| Minecraft Bedrock `level.dat` | Little-endian `currentTick` | Java and Bedrock are treated as separate formats |
| Other local files | SHA-256, size and modification time | Changed bytes alone cannot indicate progress |

Directories match by relative path, then by a basename that is unique on both sides. Ambiguous names remain unpaired. For a single file on each side, you choose the pair. Limit each side to 512 files, 256 MiB total and 96 MiB per file. Specialized readers use at most 32 MiB of input or decompressed data. Choose the relevant save files instead of a whole game installation or a large Minecraft world folder.

## Steam logs and privacy

Common paths are listed below. Custom libraries and Flatpak layouts may differ.

- Windows `C:\Program Files (x86)\Steam\logs\cloud_log.txt`
- Steam Deck / Linux `~/.local/share/Steam/logs/cloud_log.txt`
- Flatpak `~/.var/app/com.valvesoftware.Steam/.local/share/Steam/logs/cloud_log.txt`
- macOS `~/Library/Application Support/Steam/logs/cloud_log.txt`

A request, a file acknowledgement and a batch result carry different information. Unrecognized lines do not count as success. Missing evidence does not establish loss or a current cloud state. The reader supports timestamped English `[AppID …]` messages, 16 MiB and 60,000 mapped events per log. Older or localized formats may be unrecognized.

**Anonymous report** lets you preview the JSON before saving. It contains comparison counts, the selected AppID, device letters, event types, file aliases, line numbers and relative times. Only the current AppID and filename query apply to the export. It excludes raw paths, filenames, save content, hashes, absolute times and raw logs. Review it before sharing. Steam links open an external browser page only when you choose them.

## Command line

Node.js 22 or later. No runtime npm packages.

```sh
npm test
npm run build
node bin/slottrail.cjs --demo
node examples/generate.cjs
node bin/slottrail.cjs --save-a dist/examples/A/Northbank_725001 --save-b dist/examples/B/Northbank_725001
node bin/slottrail.cjs --a dist/examples/A/cloud_log.txt --b dist/examples/B/cloud_log.txt --app 413150 --file Northbank_725001 --tz-a 480 --tz-b 0 --json
```

The regular CLI prints local names and times. Use `--json` for the redacted `slottrail/v1` report. Offsets are minutes east of UTC at the time of the log. The CLI accepts individual saves and logs. Folder comparison is available in the browser. Exit 0 means read, 1 means no recognized log event, 2 means invalid options or read failure.

The optional `npm run test:ui` suite uses a separately installed Playwright and Chromium, with `CHROMIUM` selecting a custom executable.

[Save readers](src/formats.js) · [Matching](src/core.js) · [Log analysis](src/logs.js) · [Browser UI](src/app.js)
