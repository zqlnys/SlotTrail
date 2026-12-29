# Evidence and limits

## Desktop checks in 0.4.0

- [Detailed results and reproduction steps](verification.zh-CN.md) include OpenTTD 14.1 on Linux, the Windows x64 executable under Wine and an upgrade from 0.3.0. `tests/openttd.py` creates private maps, requires the engine to reject broken controls, then reloads and saves each recovered map. It independently checks the date, map size and hashes of terrain heights and tile types. It also checks the exact previous bytes after restart and ZIP export.
- `python3 -B tests/fixtures.py /path/to/samples` runs offline. Supply each original file using the local label after the dot in the table below. The script verifies SHA-256 before working on a private copy with no prior backups. The auxiliary files for farms and Minecraft are synthetic. The Bedrock sample is raw NBT for which the test independently adds and removes the file header. These are file checks, not full game loads.
- The desktop UI tests cover account selection in a synthetic multi-library Steam installation, cache matches and mismatches, AppID log filtering, links, pinned profiles, stale reports, backup repair, restore, original export and undo. No Steam login or live server check was used.

## Desktop checks in 0.3.0

- Go tests use temporary files, injected interruption points, concurrency and a controllable clock. They cover the last millisecond before 72 hours, expiry, pinned duplicates, regular restores, missing targets, file changes after confirmation and trial recovery.
- `tests/desktop.cjs` runs a real local binary in a temporary profile. A test process checks and updates the actual file. Only window capture, system picker and launcher interactions use stand-ins. The suite covers both save modes, rolling copies, complete farm folders, restarting during a trial, backup exports, selection and recovery.
- `tests/capture.cjs` runs full Chromium with a fresh context. A separate test page reads each temporary save from disk. The browser captures that one named test tab through its native display API. The test checks both frames by pixel color and verifies the installed version. The pictured scene is a test fixture.
- No commercial game, Steam client session or user's personal save directory was used. Linux x64 ran the integration tests. Other operating systems need device testing, including their picker, game launcher and screen-capture permissions.

## Save fixtures

On 2026-12-29 we read these third-party **public test fixtures** locally. The table links to pinned versions. Their files are not redistributed here. We compared the XML fields independently with Python ElementTree, and the relevant numeric NBT tags with a separate byte-level read. For the two Stardew cases the dates were year 1 spring 6 and year 1 summer 7. The in-game day count below starts at 1. The other metrics are the games' tick counters.

| Pinned sample | Format | Bytes | Readout |
|---|---|---:|---:|
| [colecrouter/stardew-save-editor · colecrouter](https://github.com/colecrouter/stardew-save-editor/blob/a428a3ebb260865b9dda3472f32c538a739c25da/tests/TestSave) | stardew | 6,652,242 | 6 |
| [tfitz237/stardew-mp-save-editor · tfitz237](https://github.com/tfitz237/stardew-mp-save-editor/blob/5a7f658b342140ec169b6d4cb62e26a24470fdec/Stardew.MPSaveEditor.Tests/samples/BB_185160008) | stardew | 4,106,171 | 35 |
| [PrismarineJS/prismarine-nbt · level.dat](https://github.com/PrismarineJS/prismarine-nbt/blob/4896b4a2b840be5d061393439aecb81cff48d23a/sample/level.dat) | bedrock | 483 | 116 |
| [dagpunk/rimhistory · dagpunk-1.rws.gz](https://github.com/dagpunk/rimhistory/blob/0df38afbbdb0d535a87590029dd94c68ff3deac2/test_data/demosave%201.rws.gz) | rimworld | 2,908,452 | 41,164,371 |
| [dagpunk/rimhistory · dagpunk-2.rws.gz](https://github.com/dagpunk/rimhistory/blob/0df38afbbdb0d535a87590029dd94c68ff3deac2/test_data/demosave%202.rws.gz) | rimworld | 2,897,015 | 42,922,933 |
| [dagpunk/rimhistory · dagpunk-3.rws.gz](https://github.com/dagpunk/rimhistory/blob/0df38afbbdb0d535a87590029dd94c68ff3deac2/test_data/demosave%203.rws.gz) | rimworld | 3,062,625 | 45,197,193 |
| [EnzoMartin/RimWorld-Save-Editor · EnzoMartin-Test.rws](https://github.com/EnzoMartin/RimWorld-Save-Editor/blob/25866488032313a8247281648b8eb2557658ffd1/test/mocks/Test.rws) | rimworld | 5,799,016 | 361 |
| [EnzoMartin/RimWorld-Save-Editor · EnzoMartin-V15.rws](https://github.com/EnzoMartin/RimWorld-Save-Editor/blob/25866488032313a8247281648b8eb2557658ffd1/test/mocks/V15.rws) | rimworld | 11,681,225 | 1,342 |
| [Querz/mcaselector · Querz-level.dat](https://github.com/Querz/mcaselector/blob/399704b5be04946f715aee350326d452d9741778/src/main/resources/mapping/generator/level.dat) | minecraft | 381 | 0 |
| [Minestom/Minestom · Minestom-level.dat](https://github.com/Minestom/Minestom/blob/f3059ab8d8e52835b39e0dbc39aa0882a6aee9a0/src/test/resources/net/minestom/server/instance/anvil_loader/level.dat) | minecraft | 460 | 4,516 |

Use the original filename for `level.dat` readers. A Java level uses big-endian `Data.Time`. Bedrock uses little-endian `currentTick`. The editor labels shown in the table are local sample labels. The client never uploads a file. The in-game labels and schemas can change between versions. The test set is small and does not cover every build, mod, mobile port or save variant.

Two independently compressed RimWorld files also passed the offline browser flow. The game-time difference between the first and second rimhistory fixtures is 1,758,562 ticks.

## Steam log evidence

[Steam Support](https://help.steampowered.com/en/faqs/view/68D2-35AB-09A9-7678) documents Steam Cloud conflicts. The following community threads illustrate different failure modes. Some reports were closed. A historical thread is evidence of an experience, not a claim about today's client.

We extracted 381 AppID lines from public issue comments. Before replay, names were replaced by aliases, transport details removed and non-transfer messages replaced with inert placeholders. These counts measure event coverage on that transformed input. They cannot be interpreted as parsing accuracy.

| Source | Input lines | Mapped events | Merged repeats | Witness |
|---|---:|---:|---:|---|
| [ValveSoftware/steam-for-linux 12094](https://github.com/ValveSoftware/steam-for-linux/issues/12094) | 155 | 86 | 0 | Per-file upload and download receipts |
| [10447](https://github.com/ValveSoftware/steam-for-linux/issues/10447) | 62 | 51 | 0 | Six data errors remain visible despite a batch OK |
| [13746](https://github.com/ValveSoftware/steam-for-linux/issues/13746) | 164 | 20 | 3 | Duplicate receipts, conflict and upload failure |

The examples in [samples.js](../src/samples.js) and [log tests](../tests/logs.test.cjs) are synthetic. They illustrate the same distinctions without retaining forum participants' logs.

## What to use alongside SlotTrail

[Ludusavi](https://github.com/mtkennerly/ludusavi) can locate, back up and restore saves for many titles. [Stardew Checkup](https://github.com/MouseyPounds/stardew-checkup) provides deep achievement analysis. [SteamCloudInspector](https://github.com/St1ckyNew/SteamCloudInspector) provides interactive Steam operations on Windows. SlotTrail covers a specific decision between copies you already possess and the local history of their sync events. It cannot prove that any particular remote version is currently recoverable.

## 0.2 preview checks

The two public farm fixtures expose 11 numeric fields each. One has 14 crafting recipes and 14 friendship entries, the other has 29 and 15. These files are separate farms. The checks exercise the reader without pairing unrelated games. The five RimWorld fixtures expose 40, 49 or 411 named research fields. The first two compressed saves differ by 1,758,562 ticks. The Java fixtures need no embedded player data to remain readable.

Synthetic tests cover direction changes, incomplete collections, ambiguous cache paths and backup digest checks. The browser tests also export a ZIP and preview a same-folder backup. Real Steam server access is neither needed nor performed.
