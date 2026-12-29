package vault

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func observe(t *testing.T, r *rig, n int) {
	t.Helper()
	for range n {
		if err := r.s.Monitor(); err != nil {
			t.Fatal(err)
		}
	}
	r.do("status", Request{})
}
func TestGameWritesStabilizeAndRoll(t *testing.T) {
	r := setup(t)
	r.do("watch", Request{Auto: true})
	first := r.entry("game")
	if !r.v.Active.Watch || first.Hash != r.v.Live.Hash {
		t.Fatal("missing initial backup")
	}
	observe(t, r, 3)
	if len(r.v.Active.Entries) != 1 {
		t.Fatal("duplicated unchanged data")
	}
	write(t, r.path, "writing...")
	observe(t, r, 1)
	write(t, r.path, "checkpoint complete")
	observe(t, r, 1)
	if len(r.v.Active.Entries) != 1 {
		t.Fatal("stored unstable content")
	}
	observe(t, r, 1)
	if read(t, r.s.object(r.entry("game").Hash)) != "checkpoint complete" {
		t.Fatal("missing latest checkpoint")
	}
	r.do("pin", Request{ID: first.ID})
	for i := 0; i < 9; i++ {
		write(t, r.path, fmt.Sprintf("save-at-stage-%d-%0*d", i, i+1, i))
		observe(t, r, 2)
	}
	if len(r.v.Active.Entries) != GameCopies+1 || r.v.Active.find(first.ID) == nil || r.v.Active.find(first.ID).Kind != "manual" {
		t.Fatal("watch rotation violated")
	}
	write(t, r.path, "")
	if Code(r.s.Monitor()) != "empty" || r.s.Changes().WatchIssue != "empty" {
		t.Fatal("invalid game save did not surface")
	}
	write(t, r.path, "restart")
	r.reopen()
	observe(t, r, 2)
	if r.s.Changes().WatchIssue != "" || read(t, r.s.object(r.entry("game").Hash)) != "restart" {
		t.Fatal("monitor restart")
	}
	r.do("auto", Request{Auto: false})
	before := r.v.Revision
	write(t, r.path, "no longer watching")
	observe(t, r, 3)
	if r.v.Active.Watch || before != r.v.Revision {
		t.Fatal("watch should be disabled in manual mode")
	}
	r.bad("watch", Request{Auto: true}, "request")
}
func TestGameBackupsPauseDuringTrialsAndInactiveSlots(t *testing.T) {
	r := setup(t)
	r.do("watch", Request{Auto: true})
	r.prepare()
	r.do("trial", Request{Confirmed: true, Side: "A"})
	rev := r.v.Revision
	write(t, r.path, "new progress from playing")
	observe(t, r, 3)
	if rev != r.v.Revision {
		t.Fatal("watcher captured trial")
	}
	r.do("cancel", Request{Confirmed: true})
	r.expect("A-before")
	if r.entry("played").Until == 0 {
		t.Fatal("missing temporary trial save")
	}
	r.do("connect", Request{Path: r.b})
	write(t, r.path, "background profile")
	observe(t, r, 3)
	if len(r.v.Active.Entries) != 0 {
		t.Fatal("unexpected automatic backup")
	}
}
func TestVacantRecoveryAndConcurrentPublication(t *testing.T) {
	for _, folder := range []bool{false, true} {
		t.Run(fmt.Sprint("folder-", folder), func(t *testing.T) {
			r := setup(t)
			path := r.path
			if folder {
				r.path = filepath.Join(r.dir, "Saves", "Cloud_17")
				path = filepath.Join(r.path, "Cloud_17")
				write(t, path, "<SaveGame/>")
				write(t, filepath.Join(r.path, "SaveGameInfo"), "<Farmer/>")
				r.do("connect", Request{Path: r.path})
			}
			original := read(t, path)
			id := r.do("save", Request{}).Created
			r.bad("recreate", Request{Confirmed: true, ID: id}, "changed")
			if err := os.RemoveAll(r.path); err != nil {
				t.Fatal(err)
			}
			if !r.do("status", Request{}).Vacant {
				t.Fatal("missing save not detected")
			}
			r.bad("recreate", Request{ID: id}, "confirm")
			r.s.failpoint = func(step string) error {
				if step == "recreate" {
					write(t, path, "replacement")
				}
				return nil
			}
			r.bad("recreate", Request{Confirmed: true, ID: id}, "changed")
			if read(t, path) != "replacement" {
				t.Fatal("overwrote another application")
			}
			if e := os.RemoveAll(r.path); e != nil {
				t.Fatal(e)
			}
			r.s.failpoint = nil
			r.do("recreate", Request{Confirmed: true, ID: id})
			if read(t, path) != original || r.v.Vacant || r.v.Live == nil {
				t.Fatal("failed to recover missing slot")
			}
			write(t, path, "game overwrite")
			archive := r.s.object(r.entry("manual").Hash)
			if folder {
				archive = filepath.Join(archive, "Cloud_17")
			}
			if read(t, archive) != original {
				t.Fatal("archive changed with live edits")
			}
		})
	}
}
func TestUnexpectedMissingTrial(t *testing.T) {
	r := setup(t)
	r.prepare()
	r.do("trial", Request{Side: "A", Confirmed: true})
	r.bad("preserve", Request{Confirmed: true}, "changed")
	write(t, r.path, "")
	r.bad("preserve", Request{}, "confirm")
	r.do("preserve", Request{Confirmed: true})
	r.expect("")
	if r.v.Active.Session != nil || r.v.Vacant {
		t.Fatal("unexpected recovery state")
	}
	r.clock = r.clock.Add(12 * 24 * time.Hour)
	r.do("status", Request{})
	if len(r.v.Active.Entries) != 3 || r.entry("original").Until != 0 {
		t.Fatal("preserved backups removed")
	}
}
func TestNoConcurrentMutations(t *testing.T) {
	r := setup(t)
	cmd := r.req(Request{})
	var wg sync.WaitGroup
	errs := make(chan error, 24)
	for range 24 {
		wg.Add(1)
		go func() { defer wg.Done(); _, e := r.s.Do("save", cmd); errs <- e }()
	}
	wg.Wait()
	close(errs)
	count := 0
	for e := range errs {
		if e == nil {
			count++
		} else if Code(e) != "stale" {
			t.Fatal(e)
		}
	}
	if count != 1 {
		t.Fatal("mutations", count)
	}
}
