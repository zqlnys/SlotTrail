package vault

import (
	"os"
	"path/filepath"
)

type transaction struct {
	Nonce    string  `json:"nonce"`
	Profile  string  `json:"profile"`
	Revision string  `json:"revision"`
	Before   Content `json:"before"`
	After    Content `json:"after"`
}

func (t transaction) paths(p Profile) (string, string) {
	base := filepath.Join(filepath.Dir(p.Path), ".slottrail-"+t.Nonce)
	return base + "-original", base + "-incoming"
}
func matches(p Profile, path string, expected Content) bool {
	actual, e := scanMode(p, path, "", expected.Raw)
	return e == nil && actual.Hash == expected.Hash && actual.Primary == expected.Primary
}
func exists(path string) bool { _, e := os.Lstat(path); return !os.IsNotExist(e) }
func (s *Store) check(step string) error {
	if s.failpoint != nil {
		return s.failpoint(step)
	}
	return nil
}

// The old live slot remains intact beside the destination until publication and
// library commit have both succeeded. The journal makes interruption recoverable.
func (s *Store) replace(next state, before, after Content) error {
	p := *s.data.profile(next.Active)
	if after.Raw {
		return fault("unsafe-copy")
	}
	if before.Hash == after.Hash {
		if !matches(p, p.Path, before) {
			return fault("changed")
		}
		return s.commit(next)
	}
	if e := s.verify(p, before); e != nil {
		return e
	}
	if e := s.verify(p, after); e != nil {
		return e
	}
	t := transaction{token(), p.ID, s.data.Revision, before, after}
	old, tmp := t.paths(p)
	if exists(old) || exists(tmp) {
		return fault("busy")
	}
	installed := false
	defer func() {
		if !installed && !exists(filepath.Join(s.dir, "move.json")) {
			_ = os.RemoveAll(tmp)
		}
	}()
	copied, e := scan(p, s.object(after.Hash), tmp)
	if e != nil {
		return e
	}
	if copied.Hash != after.Hash || !matches(p, tmp, after) {
		return fault("corrupt")
	}
	if e = s.check("staged"); e != nil {
		return e
	}
	if !matches(p, p.Path, before) {
		return fault("changed")
	}
	if e = s.checkManifest(); e != nil {
		return e
	}
	if e = s.write("move.json", t); e != nil {
		return e
	}
	installed = true
	rollback := func(reason error) error {
		if er := s.recover(); er != nil {
			return er
		}
		return reason
	}
	if e = s.check("journal"); e != nil {
		return e
	}
	if e = os.Rename(p.Path, old); e != nil {
		return rollback(fault("in-use"))
	}
	syncDir(filepath.Dir(p.Path))
	if e = s.check("aside"); e != nil {
		return e
	}
	if !matches(p, old, before) || exists(p.Path) {
		return rollback(fault("changed"))
	}
	if e = os.Rename(tmp, p.Path); e != nil {
		return rollback(fault("in-use"))
	}
	syncDir(filepath.Dir(p.Path))
	if e = s.check("published"); e != nil {
		return e
	}
	if !matches(p, p.Path, after) || !s.healthFor(p, p.Path, after, true).publishable() {
		return rollback(fault("changed"))
	}
	if e = s.commit(next); e != nil {
		return rollback(e)
	}
	if e = s.check("committed"); e != nil {
		return e
	}
	return s.recover()
}

// Never remove an unknown path. Recovery keeps both sides if the game or another
// app has changed one of the files after the move began.
func (s *Store) recover() error {
	journal := filepath.Join(s.dir, "move.json")
	var t transaction
	if e := readJSON(journal, &t); os.IsNotExist(e) {
		return nil
	} else if e != nil {
		return fault("recovery")
	}
	if e := s.checkManifest(); e != nil {
		return e
	}
	profile := s.data.profile(t.Profile)
	if profile == nil || s.data.Active != t.Profile || !tokenPattern.MatchString(t.Nonce) || !tokenPattern.MatchString(t.Revision) || !objectID.MatchString(t.Before.Hash) || !objectID.MatchString(t.After.Hash) {
		return fault("recovery")
	}
	p := *profile
	old, tmp := t.paths(p)
	if parent, e := filepath.EvalSymlinks(filepath.Dir(p.Path)); e != nil || parent != filepath.Dir(p.Path) {
		return fault("recovery")
	}
	if exists(old) && !matches(p, old, t.Before) {
		return fault("recovery")
	}
	if exists(tmp) && !matches(p, tmp, t.After) {
		return fault("recovery")
	}
	if t.Revision == s.data.Revision {
		if exists(old) {
			if exists(p.Path) {
				if exists(tmp) || !matches(p, p.Path, t.After) || os.Rename(p.Path, tmp) != nil {
					return fault("recovery")
				}
			}
			if os.Rename(old, p.Path) != nil {
				return fault("recovery")
			}
		}
		if !matches(p, p.Path, t.Before) {
			return fault("recovery")
		}
	} else {
		if !exists(p.Path) || s.verify(p, t.Before) != nil {
			return fault("recovery")
		}
		if exists(old) && os.RemoveAll(old) != nil {
			return fault("recovery")
		}
	}
	if exists(tmp) && os.RemoveAll(tmp) != nil {
		return fault("recovery")
	}
	syncDir(filepath.Dir(p.Path))
	if e := os.Remove(journal); e != nil {
		return fault("recovery")
	}
	syncDir(s.dir)
	return nil
}
