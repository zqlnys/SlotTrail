package vault

import (
	"os"
	"path/filepath"
)

// Recovery is offered only for the exact, previously registered location with
// its original parent still present. A broken symlink is not an empty slot.
func vacant(p Profile) bool {
	parent := filepath.Dir(p.Path)
	real, e := filepath.EvalSymlinks(parent)
	if e != nil || real != parent || !directory(parent) {
		return false
	}
	_, e = os.Lstat(p.Path)
	return os.IsNotExist(e)
}

// A missing save has no original to move aside. Publish only into a vacant
// path. Existing files are never opened for writing, even if the game creates a
// new save during staging. The source remains protected until after publication.
func (s *Store) recreate(next state, p Profile, after Content) error {
	if !vacant(p) {
		return fault("changed")
	}
	parent := filepath.Dir(p.Path)
	temp := filepath.Join(parent, ".slottrail-"+token()+"-incoming")
	if exists(temp) {
		return fault("busy")
	}
	defer os.RemoveAll(temp)
	copied, e := scan(p, s.object(after.Hash), temp)
	if e != nil {
		return e
	}
	if copied.Hash != after.Hash || !matches(p, temp, after) {
		return fault("corrupt")
	}
	if e = s.check("recreate"); e != nil {
		return e
	}
	if !vacant(p) {
		return fault("changed")
	}
	if p.Dir {
		// Go refuses to replace an existing directory; a directory cannot be
		// renamed over a regular file.
		e = os.Rename(temp, p.Path)
	} else {
		// Link the staged copy, never the immutable library object itself.
		// Hard link creation always fails if a file is already there.
		e = os.Link(temp, p.Path)
	}
	if e != nil {
		return fault("in-use")
	}
	syncDir(parent)
	if !matches(p, p.Path, after) || !s.healthFor(p, p.Path, after, true).publishable() {
		return fault("changed")
	}
	return s.commit(next)
}

// If a trial is interrupted by an unreadable or missing live save, the user
// can release the session without touching that path. Keep all captured data.
func (s *Store) preserve(next state, p *Profile, id string) error {
	r := p.Session
	if r == nil || r.ID != id {
		return fault("phase")
	}
	if path, e := canonical(p.Path); e == nil && path == p.Path {
		if _, err := scan(*p, path, ""); err == nil && diagnose(*p, path).publishable() {
			return fault("changed")
		}
	}
	now := s.now()
	p.add(now, r.A.Content, "retained", r.A.Label, "A", false)
	p.add(now, r.B.Content, "retained", r.B.Label, "B", false)
	p.add(now, r.Original, "original", "", "", false)
	p.Session = nil
	return s.commit(next)
}
