package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type rig struct {
	t                           *testing.T
	s                           *Store
	v                           View
	dir, path, lib, b, aid, bid string
	clock                       time.Time
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(path, []byte(text), 0600); e != nil {
		t.Fatal(e)
	}
}
func read(t *testing.T, path string) string {
	t.Helper()
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}
func setup(t *testing.T) *rig {
	d := t.TempDir()
	r := &rig{t: t, dir: d, path: filepath.Join(d, "game", "hero.sav"), b: filepath.Join(d, "extra", "slot.sav"), lib: filepath.Join(d, "backups"), clock: time.Now()}
	write(t, r.path, "A-before")
	write(t, r.b, "B-before")
	r.reopen()
	t.Cleanup(func() {
		if r.s != nil {
			r.s.Close()
		}
	})
	r.do("connect", Request{Path: r.path})
	return r
}
func (r *rig) reopen() {
	if r.s != nil {
		r.s.Close()
	}
	s, e := New(r.lib)
	if e != nil {
		r.t.Fatal(e)
	}
	r.s = s
	s.now = func() time.Time { return r.clock }
	r.do("status", Request{})
}
func (r *rig) req(q Request) Request {
	q.Revision = r.v.Revision
	if r.v.Live != nil {
		q.Expected = r.v.Live.Hash
	}
	if p := r.v.Active; p != nil && p.Session != nil && q.ID == "" {
		q.ID = p.Session.ID
	}
	return q
}
func (r *rig) do(op string, q Request) View {
	r.t.Helper()
	v, e := r.s.Do(op, r.req(q))
	if e != nil {
		r.t.Fatalf("%s: %v", op, e)
	}
	r.v = v
	return v
}
func (r *rig) bad(op string, q Request, code string) {
	r.t.Helper()
	if _, e := r.s.Do(op, r.req(q)); Code(e) != code {
		r.t.Fatalf("%s: expected %s, got %v", op, code, e)
	}
}
func (r *rig) prepare() {
	r.bid = r.do("import", Request{Path: r.b}).Created
	r.do("prepare", Request{A: "live", B: r.bid})
}
func (r *rig) entry(kind string) Entry {
	r.t.Helper()
	for _, e := range r.v.Active.Entries {
		if e.Kind == kind {
			return e
		}
	}
	r.t.Fatal("no " + kind)
	return Entry{}
}
func (r *rig) expect(data string) {
	r.t.Helper()
	if got := read(r.t, r.path); got != data {
		r.t.Fatalf("live file %q, expected %q", got, data)
	}
}
func TestManualSaveAutoBackupAndRestore(t *testing.T) {
	r := setup(t)
	a := r.do("save", Request{Label: "Before boss"}).Created
	write(t, r.path, "checkpoint-2")
	r.bad("restore", Request{ID: a, Confirmed: true}, "changed")
	r.expect("checkpoint-2")
	r.do("status", Request{})
	r.bad("restore", Request{ID: a}, "confirm")
	r.do("restore", Request{ID: a, Confirmed: true})
	r.expect("A-before")
	before := r.entry("previous")
	if before.Until != 0 || before.Hash == r.v.Live.Hash {
		t.Fatal(before)
	}
	r.do("auto", Request{Auto: false})
	r.do("restore", Request{ID: before.ID, Confirmed: true})
	r.expect("checkpoint-2")
	temp := r.entry("previous")
	if temp.Until != r.clock.Add(72*time.Hour).UnixMilli() {
		t.Fatal("deadline")
	}
	r.do("pin", Request{ID: temp.ID, Label: "keep this"})
	r.clock = r.clock.Add(Retain + time.Minute)
	r.do("status", Request{})
	if r.v.Active.find(temp.ID) == nil {
		t.Fatal("pinned save expired")
	}
	r.reopen()
	if r.v.Active.Auto {
		t.Fatal("manual mode was not saved")
	}
}
func TestTrialsProtectBothCopiesAutosavesAndOriginal(t *testing.T) {
	r := setup(t)
	r.prepare()
	session := r.v.Active.Session
	if session == nil || session.Phase != "ready" {
		t.Fatal(session)
	}
	r.bad("trial", Request{Side: "B", Confirmed: true}, "phase")
	r.do("trial", Request{Side: "A", Confirmed: true})
	r.expect("A-before")
	r.bad("finish", Request{Side: "B", Confirmed: true}, "phase")
	write(t, r.path, "A-autosaved")
	r.do("status", Request{})
	r.do("end", Request{Confirmed: true})
	r.expect("A-before")
	trial := r.entry("played")
	if read(t, r.s.object(trial.Hash)) != "A-autosaved" || trial.Side != "A" {
		t.Fatal(trial)
	}
	r.do("trial", Request{Side: "B", Confirmed: true})
	r.expect("B-before")
	write(t, r.path, "B-autosaved")
	r.reopen()
	if r.v.Active.Session.Phase != "b" {
		t.Fatal("lost session")
	}
	r.do("end", Request{Confirmed: true})
	r.expect("A-before")
	if r.v.Active.Session.Phase != "decision" {
		t.Fatal("missing decision")
	}
	if data, e := r.s.ReadMain(r.v.Revision, "b"); e != nil || string(data) != "B-before" {
		t.Fatal("trial polluted B")
	}
	r.do("finish", Request{Side: "B", Confirmed: true})
	r.expect("B-before")
	if r.v.Active.Session != nil || r.entry("unchosen").Side != "A" || r.entry("retained").Side != "B" {
		t.Fatal("decision")
	}
	if read(t, r.b) != "B-before" {
		t.Fatal("source was modified")
	}
}
func TestThreeDayClockStartsOnDecisionAndOnlyCollectsDiscardedObjects(t *testing.T) {
	r := setup(t)
	r.prepare()
	first := r.v.Active.Session.A
	r.clock = r.clock.Add(8 * 24 * time.Hour)
	r.do("status", Request{})
	if r.v.Active.find(r.bid) != nil {
		t.Fatal("unreferenced import metadata retained")
	}
	r.do("finish", Request{Side: "B", Confirmed: true})
	rejected := r.entry("unchosen")
	if rejected.Hash != first.Hash || rejected.Until != r.clock.Add(Retain).UnixMilli() {
		t.Fatal(rejected)
	}
	r.clock = r.clock.Add(Retain - time.Millisecond)
	r.do("status", Request{})
	if !exists(r.s.object(rejected.Hash)) || r.v.Active.find(rejected.ID) == nil {
		t.Fatal("expired early")
	}
	r.clock = r.clock.Add(time.Millisecond)
	r.do("status", Request{})
	if r.v.Active.find(rejected.ID) != nil || exists(r.s.object(rejected.Hash)) {
		t.Fatal("failed to collect unchosen")
	}
	r.expect("B-before")
	if !exists(r.s.object(r.entry("retained").Hash)) {
		t.Fatal("removed kept copy")
	}
}
func TestKeepBothAndSwitchLater(t *testing.T) {
	r := setup(t)
	r.prepare()
	r.do("finish", Request{Side: "A", Both: true, Confirmed: true})
	r.expect("A-before")
	r.clock = r.clock.Add(90 * 24 * time.Hour)
	r.do("status", Request{})
	if len(r.v.Active.Entries) != 2 {
		t.Fatal(r.v.Active.Entries)
	}
	for _, row := range r.v.Active.Entries {
		if row.Until != 0 || row.Kind != "retained" {
			t.Fatal(row)
		}
		if row.Side == "B" {
			r.do("restore", Request{ID: row.ID, Confirmed: true})
			r.expect("B-before")
		}
	}
}
func TestCancellationRetainsGameChanges(t *testing.T) {
	r := setup(t)
	r.prepare()
	r.do("trial", Request{Side: "A", Confirmed: true})
	r.do("end", Request{Confirmed: true})
	r.do("trial", Request{Side: "B", Confirmed: true})
	write(t, r.path, "played")
	r.do("status", Request{})
	r.do("cancel", Request{Confirmed: true})
	r.expect("A-before")
	if r.v.Active.Session != nil || read(t, r.s.object(r.entry("played").Hash)) != "played" {
		t.Fatal("cancel")
	}
}
func TestConcurrentChangesBlockPublication(t *testing.T) {
	r := setup(t)
	r.prepare()
	old := r.v.Revision
	r.do("save", Request{})
	if _, e := r.s.Do("save", Request{Revision: old}); Code(e) != "stale" {
		t.Fatal(e)
	}
	write(t, r.path, "game writes")
	r.do("status", Request{})
	r.bad("finish", Request{Side: "A", Confirmed: true}, "baseline")
	r.do("cancel", Request{Confirmed: true})
	r.expect("game writes")
	id := r.do("import", Request{Path: r.b}).Created
	r.s.failpoint = func(step string) error {
		if step == "staged" {
			write(t, r.path, "racing")
		}
		return nil
	}
	r.bad("restore", Request{ID: id, Confirmed: true}, "changed")
	r.expect("racing")
}
func TestRecoveryAtEveryMoveBoundary(t *testing.T) {
	for _, step := range []string{"staged", "journal", "aside", "published", "committed"} {
		t.Run(step, func(t *testing.T) {
			r := setup(t)
			id := r.do("import", Request{Path: r.b}).Created
			sim := errors.New("interrupted")
			r.s.failpoint = func(where string) error {
				if where == step {
					return sim
				}
				return nil
			}
			if _, e := r.s.Do("restore", r.req(Request{ID: id, Confirmed: true})); e != sim {
				t.Fatalf("fault %s %v", step, e)
			}
			r.reopen()
			if step == "committed" {
				r.expect("B-before")
				r.entry("previous")
			} else {
				r.expect("A-before")
			}
			list, e := os.ReadDir(filepath.Dir(r.path))
			if e != nil || len(list) != 1 {
				t.Fatal("staging residue", list, e)
			}
		})
	}
}
func TestRefuseUnrecognizedFoldersLinksTamperedArchivesAndStalePaths(t *testing.T) {
	r := setup(t)
	for _, name := range []string{"something.cmd", "notes.txt", "evil.exe", "bad.iso"} {
		f := filepath.Join(r.dir, name)
		write(t, f, "unrelated")
		r.bad("connect", Request{Path: f}, "format")
	}
	r.bad("connect", Request{Path: filepath.Dir(r.path)}, "folder")
	r.bad("connect", Request{Path: r.lib}, "path")
	r.bad("import", Request{Path: r.path}, "overlap")
	t.Run("symbolic file", func(t *testing.T) {
		link := filepath.Join(r.dir, "symlink.sav")
		if e := os.Symlink(r.b, link); e != nil {
			t.Skip("symlink unsupported", e)
		}
		if _, err := os.Lstat(link); os.IsNotExist(err) {
			r.bad("import", Request{Path: link}, "missing")
			t.Skip("filesystem did not create the symlink")
		}
		r.bad("import", Request{Path: link}, "link")
	})
	r.bad("save", Request{Label: strings.Repeat("x", 80)}, "label")
	id := r.do("import", Request{Path: r.b}).Created
	write(t, r.s.object(r.v.Active.find(id).Hash), "damaged")
	r.bad("restore", Request{ID: id, Confirmed: true}, "corrupt")
	r.expect("A-before")
	if second, err := New(r.lib); err == nil {
		second.Close()
		t.Fatal("duplicate lock")
	}
}
func TestFarmDirectoryRestoresAllCompanions(t *testing.T) {
	r := setup(t)
	const name = "Lake_2093"
	live := filepath.Join(r.dir, "Saves", name)
	backup := filepath.Join(r.dir, "Laptop", "yesterday")
	for i, root := range []string{live, backup} {
		str := []string{"today", "yesterday"}[i]
		write(t, filepath.Join(root, name), "<SaveGame><player>"+str+"</player></SaveGame>")
		write(t, filepath.Join(root, "SaveGameInfo"), "<Farmer><name>"+str+"</name></Farmer>")
		write(t, filepath.Join(root, "extra", "data"), "mod-"+str)
	}
	r.do("connect", Request{Path: live})
	id := r.do("import", Request{Path: backup}).Created
	r.do("restore", Request{ID: id, Confirmed: true})
	if read(t, filepath.Join(live, "extra", "data")) != "mod-yesterday" || read(t, filepath.Join(live, "SaveGameInfo")) != "<Farmer><name>yesterday</name></Farmer>" {
		t.Fatal("partial directory")
	}
	t.Run("symbolic child", func(t *testing.T) {
		link := filepath.Join(live, "escape")
		if e := os.Symlink(r.b, link); e != nil {
			t.Skip("symlink unsupported", e)
		}
		if _, err := os.Lstat(link); os.IsNotExist(err) {
			t.Skip("filesystem did not create the symlink")
		}
		r.do("status", Request{})
		if r.v.Live != nil || r.v.Issue != "link" {
			t.Fatal("symlink accepted")
		}
	})
}
func TestManualVersionSurvivesDedupAndExpiration(t *testing.T) {
	r := setup(t)
	permanent := r.do("save", Request{}).Created
	r.prepare()
	r.do("finish", Request{Side: "B", Confirmed: true})
	r.clock = r.clock.Add(Retain + time.Hour)
	r.do("status", Request{})
	r.do("restore", Request{ID: permanent, Confirmed: true})
	r.expect("A-before")
}
