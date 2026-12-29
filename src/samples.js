/* Synthetic examples. These partial XML documents cannot be used to play a game. */
(function (root, create) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = create();
  else root.SlotSamples = create();
})(globalThis, function () {
  'use strict';
  function farm(day) {
    const a = day === 17;
    const named = (value) =>
      '<item><key><string>' + value + '</string></key><value><int>1</int></value></item>';
    const extra =
      '<money>' +
      (a ? 8400 : 14200) +
      '</money><farmingLevel>' +
      (a ? 6 : 8) +
      '</farmingLevel><fishingLevel>' +
      (a ? 8 : 6) +
      '</fishingLevel><deepestMineLevel>' +
      (a ? 70 : 90) +
      '</deepestMineLevel>' +
      '<cookingRecipes>' +
      named('Omelet') +
      (a ? named('Trout Soup') : '') +
      '</cookingRecipes><craftingRecipes>' +
      named('Chest') +
      (a ? '' : named('Sprinkler')) +
      '</craftingRecipes>' +
      '<friendshipData><item><key><string>Robin</string></key><value><Friendship><Points>' +
      (a ? 1250 : 750) +
      '</Points></Friendship></value></item></friendshipData>';

    return (
      '<?xml version="1.0" encoding="utf-8"?>\n<SaveGame>\n  <player><farmName>Northbank</farmName><millisecondsPlayed>' +
      (day === 17 ? 93600000 : 129600000) +
      '</millisecondsPlayed>' +
      extra +
      '</player>\n  <year>2</year><currentSeason>fall</currentSeason>' +
      '<dayOfMonth>' +
      day +
      '</dayOfMonth>\n  <uniqueIDForThisGame>725001</uniqueIDForThisGame>\n</SaveGame>'
    );
  }
  const logs = [
    `[2026-08-15 21:06:30] [AppID 413150] Starting sync (up,AC Exit,)
[2026-08-15 21:06:30] [AppID 413150] Need to upload file Northbank_725001/SaveGameInfo
[2026-08-15 21:06:31] [AppID 413150] HTTP upload for file 'Northbank_725001/SaveGameInfo' beginning . . .
[2026-08-15 21:06:32] [AppID 413150] Upload OK for file Northbank_725001/SaveGameInfo
[2026-08-15 21:06:32] [AppID 413150] Northbank_725001/Northbank_725001 has local changes but mismatch - creating a conflict.
[2026-08-15 21:06:32] [AppID 413150] Sync conflict for file Northbank_725001/Northbank_725001
[2026-08-15 21:06:33] [AppID 413150] Upload failed due to conflicts in build list
[2026-08-15 21:07:00] [AppID 294100] Starting sync (up,)
[2026-08-15 21:07:01] [AppID 294100] Upload OK for file Saves/Harbor.rws
[2026-08-15 21:07:02] [AppID 294100] Upload complete, result OK`,
    `[2026-08-15 18:30:16] [AppID 413150] Starting sync (down,)
[2026-08-15 18:30:17] [AppID 413150] Need to download file Northbank_725001/Northbank_725001
[2026-08-15 18:30:19] [AppID 413150] Download OK for file Northbank_725001/Northbank_725001
[2026-08-15 18:30:20] [AppID 413150] Download complete, result OK
[2026-08-15 19:12:07] [AppID 413150] Starting sync (up,AC Exit,)
[2026-08-15 19:12:08] [AppID 413150] Need to upload file Northbank_725001/Northbank_725001
[2026-08-15 19:12:09] [AppID 413150] Upload OK for file Northbank_725001/Northbank_725001
[2026-08-15 19:12:10] [AppID 413150] Upload complete, result OK
[2026-08-15 19:12:10] [AppID 413150] Successfully synced to ChangeNumber 52`,
  ];
  function saves() {
    return [17, 23].map((day, i) => {
      const bytes = new TextEncoder().encode(farm(day));
      return {
        name: 'Northbank_725001',
        size: bytes.length,
        bytes,
        lastModified: Date.parse(i ? '2026-08-15T19:12:06Z' : '2026-08-15T21:06:28Z'),
      };
    });
  }
  function cacheText(copy) {
    return (
      '"413150" {"Northbank_725001/Northbank_725001" { "size" "' +
      copy.size +
      '" "sha" "' +
      copy.steamSHA +
      '" "remotetime" "1786821129" }}'
    );
  }
  return { saves, logs, farm, cacheText };
});
