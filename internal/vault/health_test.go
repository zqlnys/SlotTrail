package vault

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ulikunitz/xz"
)

const colony = `<savegame><game><tickManager><ticksGame>60400</ticksGame></tickManager></game></savegame>`

func (r *rig) checkHealth(id, status, code string) Check {
	r.t.Helper()
	d, e := r.s.Check(r.v.Revision, id)
	if e != nil || d.Health.Status != status || d.Health.Code != code {
		r.t.Fatalf("expected %s/%s, got %+v (%v)", status, code, d.Health, e)
	}
	return d
}
func (r *rig) repairCandidate(method string) Entry {
	r.t.Helper()
	if r.v.Raw == nil {
		r.t.Fatalf("no damaged preimage: %+v", r.v.Health)
	}
	hash := r.v.Raw.Hash
	id := r.do("repair", Request{Expected: hash}).Created
	c := r.v.Active.find(id)
	if c == nil || c.Method != method || c.BasedOn != hash || c.Until == 0 || c.Raw || r.v.Raw.Hash != hash {
		r.t.Fatalf("wrong candidate: %+v", c)
	}
	return *c
}
func (r *rig) apply(v Entry) {
	r.t.Helper()
	r.do("restore", Request{ID: v.ID, Expected: v.BasedOn, Confirmed: true})
}

func TestXMLAndChecksums(t *testing.T) {
	r := setup(t)
	r.checkHealth("live", "partial", "unknown")
	r.bad("repair", Request{}, "not-damaged")
	r.path = filepath.Join(r.dir, "town.rws")
	for body, code := range map[string]string{
		"": "empty", "\x00\x00\x00": "zeros", "<savegame>": "xml", "<savegame>\n<game>xx</savegame>": "xml", colony + "<other/>": "root", colony + "extra": "xml",
		"<wrong/>": "root", "<!DOCTYPE bad><savegame/>": "xml", "<savegame><ticksGame>-1</ticksGame></savegame>": "ticks",
	} {
		write(t, r.path, body)
		r.do("connect", Request{Path: r.path})
		c := r.checkHealth("live", "bad", code)
		if strings.Contains(body, "\n") && c.Health.Line != 2 {
			t.Fatal(c.Health)
		}
		r.bad("repair", Request{Expected: r.v.Raw.Hash}, "unrepairable")
		r.expect(body)
	}
	write(t, r.path, colony)
	r.do("status", Request{})
	if f := r.checkHealth("live", "ok", ""); f.Health.Field != "ticks" || f.Health.Value != "60400" {
		t.Fatal(f.Health)
	}
	copy := r.do("save", Request{}).Created
	c := r.checkHealth(copy, "ok", "")
	if !c.Verified {
		t.Fatal("missing integrity check")
	}
	write(t, r.s.object(c.Hash), strings.Replace(colony, "60400", "50400", 1))
	if r.checkHealth(copy, "bad", "corrupt").Verified {
		t.Fatal("tampered backup")
	}
	r.bad("restore", Request{ID: copy, Confirmed: true}, "corrupt")
	r.expect(colony)
}
func TestXMLRepairAndPreservation(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "slot.rws")
	bad := colony + "\x00\x00"
	write(t, r.path, bad)
	r.do("connect", Request{Path: r.path})
	r.do("auto", Request{Auto: false})
	if r.checkHealth("live", "bad", "xml").Health.Method != "padding" {
		t.Fatal("not repairable")
	}
	v := r.repairCandidate("padding")
	r.expect(bad)
	r.checkHealth(v.ID, "ok", "")
	r.bad("restore", Request{ID: v.ID, Expected: v.BasedOn}, "confirm")
	r.apply(v)
	r.expect(colony)
	pre := r.entry("quarantine")
	if !pre.Raw || pre.Until != 0 || read(t, r.s.object(pre.Hash)) != bad {
		t.Fatal("lost original")
	}
	if r.v.Active.Last.After != v.Hash || r.v.Active.Last.Entry != pre.ID || r.v.Active.Last.Method != "padding" {
		t.Fatal("wrong receipt")
	}
	r.clock = r.clock.Add(Retain + 7*24*time.Hour)
	r.reopen()
	if r.v.Active.find(v.ID) == nil || !r.checkHealth(pre.ID, "bad", "xml").Verified {
		t.Fatal("expired or damaged")
	}
	r.bad("restore", Request{ID: pre.ID, Confirmed: true}, "unsafe-copy")
	r.bad("prepare", Request{A: pre.ID, B: "live"}, "unsafe-copy")
}
func TestRepairChangedAndInterrupted(t *testing.T) {
	for _, phase := range []string{"stale", "staged", "journal", "aside", "published", "committed"} {
		t.Run(phase, func(t *testing.T) {
			r := setup(t)
			r.path = filepath.Join(r.dir, "town.rws")
			broken := colony + "\x00"
			write(t, r.path, broken)
			r.do("connect", Request{Path: r.path})
			v := r.repairCandidate("padding")
			if phase == "stale" {
				write(t, r.path, colony+"\x00\x00")
				r.bad("restore", Request{Expected: v.BasedOn, ID: v.ID, Confirmed: true}, "changed")
				r.do("status", Request{})
				r.bad("restore", Request{Expected: r.v.Raw.Hash, ID: v.ID, Confirmed: true}, "changed")
				r.expect(colony + "\x00\x00")
				return
			}
			r.s.failpoint = func(step string) error {
				if step == phase {
					return fault("cut")
				}
				return nil
			}
			r.bad("restore", Request{Expected: v.BasedOn, ID: v.ID, Confirmed: true}, "cut")
			r.reopen()
			if phase == "committed" {
				r.expect(colony)
				if read(t, r.s.object(r.entry("quarantine").Hash)) != broken {
					t.Fatal("original missing")
				}
			} else {
				r.expect(broken)
			}
		})
	}
}
func TestGzipCrcAndFallback(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "slot.rws.gz")
	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	w.Write([]byte(colony))
	w.Close()
	good := buf.String()
	write(t, r.path, good)
	r.do("connect", Request{Path: r.path})
	r.checkHealth("live", "ok", "")
	b := buf.Bytes()
	b[len(b)-8] ^= 1
	write(t, r.path, string(b))
	write(t, r.path+".bak", good)
	r.do("status", Request{})
	r.checkHealth("live", "bad", "gzip")
	v := r.repairCandidate("sibling")
	r.expect(string(b))
	r.apply(v)
	r.expect(good)
}

func TestProfileSteamBindings(t *testing.T) {
	r := setup(t)
	r.bad("configure", Request{Binding: SteamBinding{ID: "steam://run/50//bad"}}, "appid")
	r.do("configure", Request{Alias: " 存档一 ", Pinned: true, Binding: SteamBinding{ID: "https://store.steampowered.com/app/42/Game/"}})
	r.reopen()
	p := r.v.Active
	if !p.Pinned || p.Alias != "存档一" || p.App() != "42" || r.v.Profiles[0].AppID != "42" {
		t.Fatal("binding lost")
	}
	path := filepath.Join(r.dir, "Steam", "userdata", "12345", "99", "remote", "saves", "hero.sav")
	write(t, path, "local slot")
	r.do("connect", Request{Path: path})
	if r.v.Active.Binding.Account != "12345" || r.v.Active.App() != "99" {
		t.Fatal("not linked")
	}
	f, e := r.v.Active.SteamFile()
	if e != nil || f.Name != "saves/hero.sav" || len(f.SHA) != 40 || f.Digest != r.v.Live.Primary {
		t.Fatal(f, e)
	}
	r.bad("configure", Request{Binding: SteamBinding{ID: "99", Account: "55555"}}, "steam-account")
	r.bad("configure", Request{Binding: SteamBinding{ID: "98"}}, "wrong-app")
}
func TestFarmRepairRequiresAPair(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "Saves", "Moon_45")
	main, info := filepath.Join(r.path, "Moon_45"), filepath.Join(r.path, "SaveGameInfo")
	farm := `<SaveGame><player><farmName>Moon</farmName></player><year>2</year><currentSeason>fall</currentSeason><dayOfMonth>15</dayOfMonth><uniqueIDForThisGame>45</uniqueIDForThisGame></SaveGame>`
	meta := `<Farmer><farmName>Moon</farmName></Farmer>`
	broken := "<SaveGame><player>"
	write(t, main, broken)
	write(t, info, meta)
	write(t, main+"_old", farm)
	write(t, filepath.Join(r.path, "Mods", "config.dat"), "unchanged")
	r.do("connect", Request{Path: r.path})
	r.bad("configure", Request{Binding: SteamBinding{ID: "294100"}}, "wrong-app")
	r.bad("repair", Request{Expected: r.v.Raw.Hash}, "unrepairable")
	write(t, info+"_old", strings.Replace(meta, "Moon", "Lake", 1))
	r.do("status", Request{})
	r.bad("repair", Request{Expected: r.v.Raw.Hash}, "unrepairable")
	write(t, info+"_old", meta)
	r.do("status", Request{})
	v := r.repairCandidate("farm-old")
	if c := r.checkHealth(v.ID, "ok", ""); c.Health.Value != "2/fall/15" {
		t.Fatal("farm metadata")
	}
	r.apply(v)
	raw := r.s.object(r.entry("quarantine").Hash)
	if read(t, main) != farm || read(t, info) != meta || read(t, filepath.Join(raw, "Moon_45")) != broken || read(t, filepath.Join(raw, "Mods", "config.dat")) != "unchanged" {
		t.Fatal("farm contents changed")
	}
	write(t, main, strings.Replace(farm, ">45<", ">99<", 1))
	r.checkHealth("live", "bad", "identity")
	write(t, main, farm)
	write(t, info, strings.Replace(meta, "Moon", "River", 1))
	r.checkHealth("live", "bad", "pair")
}
func TestWorldRepairRespectsRegionData(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "World")
	level := filepath.Join(r.path, "level.dat")
	region := filepath.Join(r.path, "region", "r.0.0.mca")
	valid := "\x0a\x00\x00\x0a\x00\x04Data\x04\x00\x04Time\x00\x00\x00\x00\x00\x00\x00\x0f\x00\x00"
	write(t, level+"_old", valid)
	write(t, region, string(make([]byte, 8192)))
	r.do("connect", Request{Path: r.path})
	r.checkHealth("live", "bad", "missing")
	v := r.repairCandidate("world-old")
	r.apply(v)
	if f := r.checkHealth("live", "ok", ""); f.Health.Value != "15" || f.Health.Regions != 1 {
		t.Fatal(f)
	}
	original := r.s.object(r.entry("quarantine").Hash)
	if exists(filepath.Join(original, "level.dat")) || !regular(filepath.Join(original, "level.dat_old")) {
		t.Fatal("did not preserve layout")
	}
	write(t, level, valid[:len(valid)-1])
	r.checkHealth("live", "bad", "nbt")
	write(t, level, valid)
	b := make([]byte, 12288)
	binary.BigEndian.PutUint32(b, 2<<8|1)
	binary.BigEndian.PutUint32(b[8192:], 2)
	b[8196] = 2
	write(t, region, string(b))
	r.checkHealth("live", "ok", "")
	binary.BigEndian.PutUint32(b[4:], 2<<8|1)
	write(t, region, string(b))
	r.checkHealth("live", "bad", "region")
	binary.BigEndian.PutUint32(b[4:], 3<<8|2)
	write(t, region, string(b))
	r.checkHealth("live", "bad", "region")
}
func TestBedrockMetadataAndDatabase(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "World")
	level := filepath.Join(r.path, "level.dat")
	header := "\x08\x00\x00\x00\x04\x00\x00\x00\x0a\x00\x00\x00"
	write(t, level, header)
	write(t, filepath.Join(r.path, "db", "CURRENT"), "MANIFEST-987\n")
	r.do("connect", Request{Path: r.path})
	r.checkHealth("live", "bad", "database")
	write(t, filepath.Join(r.path, "db", "MANIFEST-987"), "world index")
	r.checkHealth("live", "partial", "bedrock")
	write(t, level, header+"x")
	r.checkHealth("live", "bad", "length")
}
func packedTTD(body []byte, x bool) string {
	var b bytes.Buffer
	if x {
		b.WriteString("OTTX\x01\x4e\x00\x00")
		w, _ := xz.NewWriter(&b)
		w.Write(body)
		w.Close()
	} else {
		b.WriteString("OTTZ\x01\x4e\x00\x00")
		z := zlib.NewWriter(&b)
		z.Write(body)
		z.Close()
	}
	return b.String()
}
func TestFooterRepairOnlyForCompleteStreams(t *testing.T) {
	// Synthetic chunks for framing tests. Real load & save runs live in tests/openttd.py.
	var body bytes.Buffer
	for _, id := range []string{"MAPS", "MAPH", "MAPT", "DATE"} {
		fmt.Fprintf(&body, "%s\x00\x00\x00\x04data", id)
	}
	body.Write(make([]byte, 4))
	for _, x := range []bool{true, false} {
		good := packedTTD(body.Bytes(), x)
		fix, limit, codec := completeZlibTrailer, 4, "zlib"
		if x {
			fix, limit, codec = completeXZTrailer, 12, "xz"
		}
		for n := 1; n <= limit; n++ {
			fixed, ok := fix([]byte(good[:len(good)-n]))
			if !ok || string(fixed) != good {
				t.Fatal(codec, n)
			}
		}
		for _, n := range []int{limit + 1, limit + 4, limit + 12, limit + 18} {
			if _, ok := fix([]byte(good[:len(good)-n])); ok {
				t.Fatal("repaired incomplete payload")
			}
		}
		fail := []byte(good)
		fail[len(fail)-limit] ^= 1
		if _, ok := fix(fail[:len(fail)-2]); ok {
			t.Fatal("mismatched prefix accepted")
		}
		for _, bad := range []string{"not a map", "MAPS\x01\x80", body.String() + "x", body.String()[:body.Len()-1]} {
			data := packedTTD([]byte(bad), x)
			if _, ok := fix([]byte(data[:len(data)-limit])); ok {
				t.Fatal("accepted broken chunk table")
			}
		}
		r := setup(t)
		r.path = filepath.Join(r.dir, "train.sav")
		write(t, r.path, good)
		r.do("connect", Request{Path: r.path})
		r.checkHealth("live", "ok", "")
		r.do("save", Request{})
		write(t, r.path, string(fail))
		r.do("status", Request{})
		r.checkHealth("live", "bad", codec)
		v := r.repairCandidate("backup")
		r.apply(v)
		r.expect(good)
	}
}
func TestWatchRejectsMalformedSnapshots(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "colony.rws")
	write(t, r.path, colony)
	r.do("connect", Request{Path: r.path})
	r.do("watch", Request{Auto: true})
	good := r.entry("game").Hash
	write(t, r.path, "<savegame><game>")
	if e := r.s.Monitor(); e != nil {
		t.Fatal(e)
	}
	if e := r.s.Monitor(); Code(e) != "unsafe-copy" {
		t.Fatalf("captured malformed XML: %v", e)
	}
	r.do("status", Request{})
	if r.entry("game").Hash != good || len(r.v.Active.Entries) != 1 {
		t.Fatal("healthy snapshot was displaced")
	}
	if e := os.Remove(r.path); e != nil {
		t.Fatal(e)
	}
	r.checkHealth("live", "missing", "missing")
}

func TestGzipFooterOnlyAndJavaWorld(t *testing.T) {
	for _, row := range []struct{ file, text string }{
		{"slot.rws.gz", colony},
		{"level.dat", "\x0a\x00\x00\x0a\x00\x04Data\x04\x00\x04Time\x00\x00\x00\x00\x00\x00\x00\x0f\x00\x00"},
	} {
		t.Run(row.file, func(t *testing.T) {
			r := setup(t)
			var buf bytes.Buffer
			w := gzip.NewWriter(&buf)
			w.Name = "slot"
			w.Write([]byte(row.text))
			w.Close()
			full := buf.String()
			for n := 1; n <= 8; n++ {
				got, ok := completeGzipTrailer([]byte(full[:len(full)-n]))
				if !ok || string(got) != full {
					t.Fatal("missing tail", n)
				}
			}
			if _, ok := completeGzipTrailer([]byte(full[:len(full)-9])); ok {
				t.Fatal("truncated body")
			}
			wrong := []byte(full)
			wrong[len(full)-8] ^= 1
			if _, ok := completeGzipTrailer(wrong[:len(full)-2]); ok {
				t.Fatal("overwritten CRC")
			}
			main := filepath.Join(r.dir, "candidate", row.file)
			r.path = main
			if row.file == "level.dat" {
				r.path = filepath.Dir(main)
				write(t, filepath.Join(r.path, "region", "r.0.0.mca"), string(make([]byte, 8192)))
			}
			write(t, main, full[:len(full)-6])
			r.do("connect", Request{Path: r.path})
			r.checkHealth("live", "bad", "gzip-tail")
			v := r.repairCandidate("gzip-tail")
			r.do("restore", Request{ID: v.ID, Expected: v.BasedOn, Confirmed: true})
			if read(t, main) != full {
				t.Fatal("not byte-identical")
			}
		})
	}
}

func TestArchiveRepairDoesNotReplaceOriginal(t *testing.T) {
	for _, mode := range []string{"active", "footer", "missing", "manual", "interrupted"} {
		t.Run(mode, func(t *testing.T) {
			r := setup(t)
			r.path = filepath.Join(r.dir, "town.rws")
			write(t, r.path, colony)
			r.do("connect", Request{Path: r.path})
			id := r.do("save", Request{}).Created
			v := r.entry("manual")
			original := r.s.object(v.Hash)
			damaged := colony + "\x00\x00"
			write(t, original, damaged)
			live := strings.Replace(colony, "60400", "140000", 1)
			if mode == "active" {
				live = colony
			}
			write(t, r.path, live)
			if mode == "missing" {
				os.RemoveAll(filepath.Dir(original))
			}
			if mode == "manual" {
				write(t, original, "<savegame>")
				damaged = "<savegame>"
			}
			r.do("status", Request{})
			r.checkHealth(id, "bad", "corrupt")
			q := Request{Revision: r.v.Revision, Expected: v.Hash, ID: id}
			if mode == "interrupted" {
				r.s.failpoint = func(step string) error {
					if step == "replica" {
						return fault("cut")
					}
					return nil
				}
				if _, e := r.s.Do("repairBackup", q); Code(e) != "cut" {
					t.Fatal(e)
				}
				r.reopen()
				r.expect(live)
				if read(t, original) != damaged {
					t.Fatal("unexpected overwrite")
				}
				r.checkHealth(id, "bad", "corrupt")
				return
			}
			if mode == "manual" || mode == "missing" {
				if _, e := r.s.Do("repairBackup", q); Code(e) != "archive-source" {
					t.Fatal(e)
				}
				q.Path = filepath.Join(r.dir, "other.rws")
				write(t, q.Path, live)
				if _, e := r.s.Do("repairBackup", q); Code(e) != "wrong-archive" {
					t.Fatal(e)
				}
				write(t, q.Path, colony)
			}
			if _, e := r.s.Do("repairBackup", q); e != nil {
				t.Fatal(e)
			}
			r.reopen()
			if !r.checkHealth(id, "ok", "").Verified || r.v.Active.find(id).Rebuilt == 0 {
				t.Fatal("replica unavailable")
			}
			if mode != "missing" && read(t, original) != damaged {
				t.Fatal("original modified")
			}
			r.expect(live)
			if mode != "active" {
				r.do("restore", Request{ID: id, Confirmed: true})
				r.expect(colony)
				if read(t, r.s.object(r.entry("previous").Hash)) != live {
					t.Fatal("lost preimage")
				}
			}
		})
	}
}

func TestBedrockHeaderReconstruction(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "levels", "world")
	level := filepath.Join(r.path, "level.dat")
	payload := "\x0a\x00\x00\x03\x0e\x00StorageVersion\x04\x00\x00\x00\x04\x0b\x00currentTick\x74\x00\x00\x00\x00\x00\x00\x00\x08\x09\x00LevelName\x03\x00Bay\x00"
	write(t, level, payload)
	write(t, filepath.Join(r.path, "db", "CURRENT"), "MANIFEST-000034\n")
	write(t, filepath.Join(r.path, "db", "MANIFEST-000034"), "metadata")
	r.do("connect", Request{Path: r.path})
	if d := r.checkHealth("live", "bad", "bedrock-header"); d.Health.Value != "116" {
		t.Fatal("clock")
	}
	v := r.repairCandidate("bedrock-header")
	r.apply(v)
	var header [8]byte
	binary.LittleEndian.PutUint32(header[:4], 4)
	binary.LittleEndian.PutUint32(header[4:], uint32(len(payload)))
	if read(t, level) != string(header[:])+payload {
		t.Fatal("payload changed")
	}
	r.checkHealth("live", "partial", "bedrock")
	for _, bad := range []string{payload[:len(payload)-1], strings.Replace(payload, "LevelName", "LevelNone", 1), payload + "x", strings.Replace(payload, "\x04\x00\x00\x00", "\xff\x00\x00\x00", 1)} {
		if wrapBedrock([]byte(bad)) != nil {
			t.Fatal("invalid metadata accepted")
		}
	}
}
func TestLostMainKeepsOtherFiles(t *testing.T) {
	for _, farm := range []bool{false, true} {
		r := setup(t)
		r.path = filepath.Join(r.dir, "world")
		main := "level.dat"
		if farm {
			main = "Bay_12"
			r.path = filepath.Join(r.dir, main)
			write(t, filepath.Join(r.path, main), "<SaveGame><year>1</year><dayOfMonth>3</dayOfMonth><uniqueIDForThisGame>12</uniqueIDForThisGame></SaveGame>")
			write(t, filepath.Join(r.path, "SaveGameInfo"), "<Farmer/>")
		} else {
			write(t, filepath.Join(r.path, main), "\x0a\x00\x00\x0a\x00\x04Data\x00\x00")
			write(t, filepath.Join(r.path, "region", "r.0.0.mca"), string(make([]byte, 8192)))
			write(t, filepath.Join(r.path, "session.lock"), "locked")
			write(t, filepath.Join(r.path, "playerdata", "hero.dat"), "player")
		}
		path := filepath.Join(r.path, main)
		original := read(t, path)
		r.do("connect", Request{Path: r.path})
		r.do("save", Request{})
		if e := os.Remove(path); e != nil {
			t.Fatal(e)
		}
		write(t, filepath.Join(r.path, "extra.bin"), "added by game")
		r.do("status", Request{})
		r.checkHealth("live", "bad", "missing")
		r.apply(r.repairCandidate("backup"))
		old := r.s.object(r.entry("quarantine").Hash)
		if read(t, path) != original || exists(filepath.Join(old, main)) || read(t, filepath.Join(old, "extra.bin")) != "added by game" {
			t.Fatal("incomplete recovery")
		}
	}
}
func TestCacheDoesNotOverrideFingerprint(t *testing.T) {
	r := setup(t)
	r.path = filepath.Join(r.dir, "town.rws")
	write(t, r.path, colony)
	r.do("connect", Request{Path: r.path})
	r.checkHealth("live", "ok", "")
	timeStamp := time.Now().Add(-time.Minute)
	if e := os.Chtimes(r.path, timeStamp, timeStamp); e != nil {
		t.Fatal(e)
	}
	r.do("status", Request{})
	write(t, r.path, colony[:len(colony)-1]+"x")
	if e := os.Chtimes(r.path, timeStamp, timeStamp); e != nil {
		t.Fatal(e)
	}
	r.do("status", Request{})
	if r.v.Raw == nil || r.v.Health.Code != "xml" {
		t.Fatal("cache depends on time/size")
	}
}
