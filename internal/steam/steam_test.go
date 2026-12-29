package steam

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func put(t *testing.T, base, name, content string) {
	t.Helper()
	path := filepath.Join(base, filepath.FromSlash(name))
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(path, []byte(content), 0600); e != nil {
		t.Fatal(e)
	}
}
func TestSteamAppID(t *testing.T) {
	for _, link := range []string{"220", " 220 ", "https://store.steampowered.com/app/220/HalfLife_2/?l=schinese", "https://steamcommunity.com/app/220", "steam://rungameid/220", "steam://run/220/", "steam://nav/games/details/220"} {
		if AppID(link) != "220" {
			t.Errorf("cannot parse %q", link)
		}
	}
	for _, link := range []string{"", "0", "023", "4294967296", "123/", "-22", "steam://rungameid/220//+foo", "steam://run/220?cmd", "file:///x/220", "https://store.steampowered.com.attacker.test/app/220", "https://someuser@steamcommunity.com/app/220", "steam://nav/games/details/22%2F2", "steam://open/console", "https://store.steampowered.com/bundle/220", "steam://rungameid/22\n0"} {
		if AppID(link) != "" {
			t.Errorf("accepted %q", link)
		}
	}
}
func TestMetadataConstraints(t *testing.T) {
	data := "\ufeff// library\n\"LibraryFolders\"\r\n" + `{ "0" "C:\\Games" "1" { "path" "F:\\Steam Library" } }`
	v, e := parse([]byte(data), "libraryfolders")
	if e != nil || v.get("0") != `C:\Games` || v.children["1"].get("path") != `F:\Steam Library` {
		t.Fatal(v, e)
	}
	for _, bad := range []string{`"AppState"{}garbage`, `"AppState"{"id" "1" "Id" "2"}`, `"AppState"{"n"`, "\"AppState\"{\x00}", `"AppState" { "x" "v"`, `"AppState"` + strings.Repeat(`{ "a" `, 22) + `"v"` + strings.Repeat("}", 22)} {
		if _, e = parse([]byte(bad), "appstate"); e == nil {
			t.Errorf("bad metadata accepted: %q", bad)
		}
	}
}

func TestLibraryAndAccountIsolation(t *testing.T) {
	root := t.TempDir()
	remote := filepath.Join(t.TempDir(), "另一块硬盘")
	put(t, root, "steamapps/libraryfolders.vdf", fmt.Sprintf(`"libraryfolders" { "0" { "path" %q } "1" { "path" %q "apps" { "413150" "153" } } }`, root, remote))
	put(t, root, "steamapps/appmanifest_42.acf", `"AppState"{"name" "wrong" "appid" "43"}`)
	put(t, root, "steamapps/appmanifest_413150.acf", `"AppState"{"name" "old" "appid" "413150" "StateFlags" "4" "installdir" "Old"}`)
	put(t, remote, "steamapps/appmanifest_413150.acf", `"AppState"{"name" "星露谷物语" "appid" "413150" "StateFlags" "4" "installdir" "Stardew Valley" "LastUpdated" "1743311000"}`)
	put(t, remote, "steamapps/common/Stardew Valley/game", "")
	put(t, remote, "steamapps/compatdata/413150/pfx/drive_c/users/steamuser/AppData/Roaming/StardewValley/Saves/Moon_22/SaveGameInfo", "")
	const log = "[2026-02-02 20:10:03] [AppID 413150] Upload OK for file A.sav\n"
	put(t, root, "logs/cloud_log.txt", "[2026-02-02 20:10:01] [AppID 4131509] Upload OK for file other.sav\n"+log+strings.Repeat("x", 9000))
	for _, account := range []string{"10001", "20002"} {
		put(t, root, "userdata/"+account+"/413150/remotecache.vdf", account)
		put(t, root, "userdata/"+account+"/413150/remote/sub/save.sav", "private")
	}
	put(t, root, "userdata/10001/12345/remote/other.sav", "not installed")
	catalog, e := Scan(filepath.Join(root, "steamapps"))
	if e != nil || len(catalog.Libraries) != 2 || len(catalog.Games) != 2 || catalog.Skipped != 1 {
		t.Fatal(catalog, e)
	}
	a := catalog.Games[0]
	if a.ID != "413150" || a.Name != "星露谷物语" || !a.Installed || a.Updated != 1743311000000 || a.Library != remote || !slices.Equal(a.Accounts, []string{"10001", "20002"}) {
		t.Fatal(a)
	}
	if _, e = Read(root, "413150", ""); !errors.Is(e, ErrAccount) {
		t.Fatal("account needed")
	}
	if _, e = Read(root, "413150", "30003"); !errors.Is(e, ErrAccount) {
		t.Fatal("do not substitute another user")
	}
	history, e := Read(root, "413150", "20002")
	if e != nil || history.Cache != "20002" || history.Log != strings.TrimSpace(log) || !history.Limited {
		t.Fatal(history, e)
	}
	locations, e := Locations(root, "413150", "20002")
	if e != nil || len(locations["stardew"]) != 1 || len(locations["steam"]) != 2 {
		t.Fatal(locations, e)
	}
	for _, path := range locations["steam"] {
		base, user, id := Userdata(filepath.Join(path, "save.sav"))
		if base != root || user != "20002" || id != "413150" {
			t.Fatal(base, user, id)
		}
	}
	single, e := Read(root, "12345", "")
	if e != nil || single.Account != "10001" || single.CacheIssue != "missing" || single.Log != "" {
		t.Fatal(single, e)
	}
}
func TestSteamBoundedReadAndLinks(t *testing.T) {
	root := t.TempDir()
	put(t, root, "userdata/123/45/remotecache.vdf", strings.Repeat("x", 4<<20+1))
	put(t, root, "logs/cloud_log.txt", strings.Repeat("x", 8<<20+4)+"\n[2025-12-02 11:22:59] [AppID: 45] Starting sync\n")
	h, e := Read(root, "45", "")
	if e != nil || h.CacheIssue != "limit" || !h.Limited || !strings.Contains(h.Log, "Starting sync") {
		t.Fatal(e, h.CacheIssue)
	}
	file := filepath.Join(root, "userdata/123/45/remotecache.vdf")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	t.Run("symbolic cache", func(t *testing.T) {
		if err := os.Symlink(filepath.Join(root, "logs/cloud_log.txt"), file); err != nil {
			t.Skip("symlink unavailable")
		}
		if _, err := os.Lstat(file); os.IsNotExist(err) {
			h, e = Read(root, "45", "")
			if e != nil || h.Cache != "" || h.CacheIssue != "missing" {
				t.Fatal(h, e)
			}
			t.Skip("filesystem did not create the symlink")
		}
		h, e = Read(root, "45", "")
		if e != nil || h.Cache != "" || h.CacheIssue != "unreadable" {
			t.Fatal(h, e)
		}
	})
	if _, err := Read(root, "../../99", ""); err == nil {
		t.Fatal("unsafe app")
	}
	if _, err := Scan("."); err == nil {
		t.Fatal("relative path")
	}
}
