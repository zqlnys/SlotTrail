# SlotTrail

Check a damaged save, try a repair on a separate copy and keep the file you replace. Browse local Steam libraries and compare versions in-game.

[简体中文](docs/README.zh-CN.md) · [桌面版操作指南](docs/Desktop.zh-CN.md) · [Validation](docs/evidence.md) · [Add a reader](CONTRIBUTING.md)

## Desktop 0.4.0

Extract the package for your CPU. Run `SlotTrail.exe` on Windows or `./SlotTrail` on macOS and Linux. The interface opens in your browser on a private loopback address. Keep the terminal open, keep its URL private and exit with Ctrl+C. Builds are unsigned and have no Apple notarization. Start with spare copies.

### Check a save and recover it

1. Exit the game, pause cloud sync and make an independent copy. Select the slot and choose **Check save**. Use **Check all** to verify backups for this slot. Archives are matched to their original SHA-256 fingerprints. Structure checks are format-specific.
2. Choose **Try repair**. Inspect the source and in-game progress before applying anything. A missing trailer can sometimes be regenerated from a complete payload. If only an earlier save is available, the app labels this as a rollback. With no usable source, the game files stay untouched.
3. Confirm the destination to apply a copy. SlotTrail stores the displaced files first, then reads back the installed slot. A damaged original is kept indefinitely for inspection and ZIP export. An unused candidate expires after 72 hours. Once applied, both versions are kept. **Undo restore** requires a usable previous copy and an unchanged destination.
4. Load the slot in the game, save under another name and reopen it before resuming sync. Matching bytes and valid structure alone cannot establish compatibility with a game version, account or mod set.

![Repairing a copy of a test save](docs/repair.png)

The desktop checker reads Stardew Valley XML and paired metadata, RimWorld XML and gzip saves, Minecraft Java and Bedrock metadata, Java region indexes, and common OpenTTD formats. Unrecognized formats and oversized payloads get limited checks. The detailed parser handles up to 96 MiB per main file and 128 MiB after expansion. Bedrock database contents are outside the check. If an archived copy is damaged, **Try backup repair** requires an exact match to the original slot fingerprint and preserves the damaged source.

**Games** supports search, custom names, pinned slots and local Steam installation discovery. Choose an account when needed. Use a numeric AppID or a Steam game link. Cache comparisons use the chosen account. Cloud log events can span accounts on this computer. SlotTrail reads local records only. The [test report](docs/verification.zh-CN.md) covers real OpenTTD loads and re-saves, ten public format samples, and Steam fixtures.

### Manage saves and try two versions

![Live review of two temporary save files read by a separate test scene](docs/live-review.png)

1. **Library** · Select the game's active slot. Use one complete Stardew Valley farm with its matching main file and `SaveGameInfo`, a Minecraft Java or Bedrock world folder, a RimWorld `.rws` or `.rws.gz` file, an OpenTTD `.sav`, or a supported single file like `.sav`, `.ess` or `.sl2`. Use trusted saves for the same game, edition, slot and account. A file extension cannot establish compatibility.
2. **Save now** · Save inside the game first. This button archives the files already written to disk. Give the backup a label. To install a backup, exit the game, pause cloud sync, select **Restore** and check the target path before confirming.
3. **Backups** · Auto retains the displaced save permanently before ordinary restores. Manual mode asks at restore time and keeps unarchived versions for 72 hours. The separate in-game backup checkbox tracks the active slot while the program runs. It keeps the last five stable copies and pauses during live review. Each poll is four seconds apart. Changes between polls can be missed. Pin a copy for permanent storage.
4. **Live review** · Pick two existing versions or import backups. Protect both candidates and the original slot before testing. Load A, launch the installed game and select the slot in-game. Optionally share just that window to take a screenshot. Exit the game and end the trial to restore the original. Repeat for B. During-trial saves stay in Backups for 72 hours. The screenshot above uses an isolated test scene.
5. **Choose saves to keep** · Keep the pre-trial A or B, or keep both permanently and choose one for the active slot. The other version can be recovered or pinned for 72 hours from confirmation. Existing permanent backups stay independent. The app checks deadlines at startup, each minute and during library operations. Closed-app expiry is handled on next launch. Screenshots stay in page memory and disappear when the review ends or the page reloads.

Review progress uses only the primary file. A world backup, restore or trial covers the entire selected folder. The limit is 32 GiB and 75,000 file and directory entries per slot. Links and special files are rejected. Keep enough disk space for independent copies. Single-file profiles cannot protect companion data outside the selected file. Always keep an external backup before changing slots. Recheck the chosen save in-game before enabling sync.

### Recovery and storage

Before upgrading from 0.3.0, close the program and make a separate copy of the entire library. Keep the original copy if you need to downgrade. The older version may reject newer records. Include all `objects` subfolders, including restored `verified` copies.

A stopped trial can leave its test copy installed. Restart using the same library, close the game and finish or cancel the session. If the slot is missing, keep all protected copies and use **Recreate** on a vacant path. Single-file recreation needs a file system with hard-link support. Export a ZIP for independent recovery. If interrupted publication encounters unrelated changes, the app stops. Preserve the library including `library.json`, `objects`, `move.json` if present, and all `.slottrail-*` siblings.

Defaults are `%LOCALAPPDATA%\SlotTrail\Library` on Windows, `~/Library/Application Support/SlotTrail/Library` on macOS and `$XDG_CONFIG_HOME/SlotTrail/Library` on Linux (usually `~/.config/SlotTrail/Library`). Use `--library <absolute path>` to choose a different location outside the save tree. `--no-open` prints a private link, `--notices` shows the Go and XZ licenses. Backups contain private data. The service only listens on 127.0.0.1. Launchers and games may have their own network behavior.

Build with Go 1.25+ and the XZ module pinned in `go.sum`. Use `go mod download` before building offline. Node.js 22+ is required for the npm commands. UI suites additionally require Playwright and Chromium. `CHROMIUM` can select a custom executable. The capture suite uses a full Chromium build selected by `FULL_CHROMIUM`.

```sh
go test ./...
go vet ./...
go build -o SlotTrail .
npm run build:desktop
npm run test:desktop:ui
npm run test:capture
```

## Offline file comparison

The standalone HTML reader works without a server. It reads selected files locally and never writes into the game's folders.

![SlotTrail shows a newer file with an earlier in-game date](docs/compare.png)

### Example farm

Open `index.html` in a recent desktop browser. Or run `npm run build` and take the single file `dist/SlotTrail.html` to either machine. Select **EN** for English.

1. In the synthetic example, A was modified later. B is **six in-game days ahead** in the same Stardew Valley farm.
2. Switch between **A to B** and **B to A**. B lacks a recipe from A and has two fewer fishing levels and 500 fewer friendship points. These buttons only change the comparison direction.
3. Select **Check receipts**. A has an upload receipt for `SaveGameInfo` and a conflict for the main save. B has an explicit upload receipt for the main save.
4. Clear the filter to see batch events. Enter both UTC offsets only if you know them. The clocks otherwise stay separate.
5. Try your own copies. A successful first import clears all demo files and events. The standalone reader keeps data in memory until the session is cleared or the page is closed.

![Two devices, selected main file, anonymized report available](docs/logs.png)

## Preview, trace and protect

[See both sides of the example](docs/impact.png)

- **Compare a local backup** appears when the same folder contains a readable save and a unique companion ending in `_old`, `.old` or `.bak`. The preview labels its current file A and its backup B. Confirm they belong to the same playthrough.
- **Back up both files** creates a private, uncompressed ZIP with the two selected byte streams under `A/` and `B/` and a SHA-256 manifest. SlotTrail rechecks both digests and stops if a source changed. Unsafe base names become `save.bin`. The ZIP contains real save data. Keep it private and separately back up the whole folder, including companion files.
- **Import VDF** accepts each machine’s `Steam/userdata/<account>/<AppID>/remotecache.vdf`, up to 4 MiB. You can also select it alongside the saves. The app compares size and Steam’s stored SHA-1 to both copies. An exact path wins, then a unique basename. This describes one local cache snapshot. Logs and hashes cannot identify what is currently on the server.
- Fields missing on one side are skipped. A recipe or achievement counts as absent only if both collections are readable. Spending, current stats and friendship changes may be normal. Matching seeds alone cannot identify a playthrough.

## Before you choose a side

Avoid confirming an overwrite or repeatedly launching the game. Copy the complete save folder from each device to separate places outside sync. If the title offers remote files, save a third copy via [Steam Remote Storage](https://store.steampowered.com/account/remotestorage). See [Steam Support](https://help.steampowered.com/en/faqs/view/68D2-35AB-09A9-7678). SlotTrail cannot contact Steam, recover an already lost file, or decide which branch of a playthrough you prefer.

| Format | Fields compared | Caution |
|---|---|---|
| Stardew Valley main XML | Farm ID, dates, skills, funds, mine depth, upgrades, recipes, achievements and friendship | Use the full farm file. `SaveGameInfo` is a summary |
| RimWorld `.rws` or `.rws.gz` | `ticksGame` and point changes for shared research projects | The same seed can be used in different games |
| Minecraft Java `level.dat` | `Data.Time`, seed, optional XP, health, food and score | World ticks differ from personal play time |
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
node bin/slottrail.cjs --demo --keep B
node bin/slottrail.cjs --save-a fileA --save-b fileB --cache-a deviceA/remotecache.vdf --keep A
node examples/generate.cjs
node bin/slottrail.cjs --save-a dist/examples/A/Northbank_725001 --save-b dist/examples/B/Northbank_725001
node bin/slottrail.cjs --a dist/examples/A/cloud_log.txt --b dist/examples/B/cloud_log.txt --app 413150 --file Northbank_725001 --tz-a 480 --tz-b 0 --json
```

The regular CLI prints local names, fields and times. Use `--keep A` or `--keep B` to preview a single direction and `--cache-a` or `--cache-b` to compare local VDFs. Use `--json` for the redacted `slottrail/v1` report. Offsets are minutes east of UTC at the time of the log. The CLI accepts individual saves and logs. Folder comparison is available in the browser. Exit 0 means read, 1 means no recognized log event, 2 means invalid options or read failure.

The optional `npm run test:ui` suite uses a separately installed Playwright and Chromium, with `CHROMIUM` selecting a custom executable.

[Save readers](src/formats.js) · [Matching](src/core.js) · [Log analysis](src/logs.js) · [Browser UI](src/app.js)
