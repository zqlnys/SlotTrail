package vault

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
)

// Automatic game backups are opt-in, limited to the active profile and paused
// from preparation through the end of a review. No service persists after exit.
const GameCopies = 5

type observation struct {
	slot       string
	candidate  string
	captured   string
	issue      string
	last, seen fs.FileInfo
}
type Changes struct {
	Revision   string `json:"revision"`
	WatchIssue string `json:"watchIssue,omitempty"`
}

func (s *Store) Changes() Changes {
	s.mu.Lock()
	defer s.mu.Unlock()
	return Changes{s.data.Revision, s.observed.issue}
}

// Check metadata first. A world is hashed and copied only once two successive
// observations of its tree agree. A different inode also counts as a change.
func fingerprint(p Profile) (string, error) {
	path, e := canonical(p.Path)
	if e != nil || path != p.Path {
		return "", fault("missing")
	}
	list, e := enumerate(path, p.Dir)
	if e != nil {
		return "", e
	}
	h := sha256.New()
	for _, v := range list {
		fmt.Fprintf(h, "%s\x00%d\x00%d\x00%d\x00", v.name, v.info.Size(), v.info.Mode(), v.info.ModTime().UnixNano())
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (s *Store) remember(next state, p *Profile, c Content) error {
	for _, v := range p.Entries {
		if v.Kind == "game" {
			if v.Hash == c.Hash {
				if !s.data.profile(p.ID).Watch {
					return s.commit(next)
				}
				return nil
			}
			break
		}
	}
	p.add(s.now(), c, "game", "", "", false)
	kept := 0
	p.Entries = slices.DeleteFunc(p.Entries, func(v Entry) bool {
		if v.Kind != "game" {
			return false
		}
		kept++
		return kept > GameCopies
	})
	return s.commit(next)
}

// Monitor never writes to a game directory. The first failure is surfaced on
// the next changes poll and is retried after the file settles.
func (s *Store) Monitor() (e error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.data.profile(s.data.Active)
	if p == nil || !p.Auto || !p.Watch || p.Session != nil {
		s.observed = observation{}
		return nil
	}
	w := &s.observed
	if w.slot != p.ID {
		*w = observation{slot: p.ID}
	}
	defer func() {
		if e != nil {
			w.issue = Code(e)
			w.candidate = ""
		}
	}()
	if _, err := os.Lstat(filepath.Join(s.dir, "move.json")); !os.IsNotExist(err) {
		return fault("recovery")
	}
	key, e := fingerprint(*p)
	if e != nil {
		return e
	}
	st, e := os.Lstat(p.Path)
	if e != nil {
		return e
	}
	sameFile := func(v fs.FileInfo) bool { return v != nil && os.SameFile(st, v) }
	if key == w.captured && sameFile(w.last) {
		w.issue = ""
		w.candidate = ""
		return nil
	}
	if key != w.candidate || !sameFile(w.seen) {
		w.candidate = key
		w.seen = st
		return nil
	}
	data, e := s.seal(*p, p.Path, "")
	if e != nil {
		return e
	}
	if check, e := fingerprint(*p); e != nil || check != key {
		return fault("changed")
	}
	next := s.data.clone()
	if e = s.remember(next, next.profile(p.ID), data); e != nil {
		return e
	}
	if e = s.collect(); e != nil {
		return e
	}
	w.captured = key
	w.last = st
	w.candidate = ""
	w.issue = ""
	return nil
}
