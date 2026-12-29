package vault

import (
	"os"
	"path/filepath"
)

// A backup has a known, trusted snapshot fingerprint. A reconstructed copy
// must match all original filenames, sizes, hashes and empty directories.
// No game file or existing archive is modified by this operation.
func (s *Store) rebuild(next state, p *Profile, q Request) error {
	v := p.find(q.ID)
	if v == nil {
		return fault("entry")
	}
	if v.Raw {
		return fault("unsafe-copy")
	}
	if q.Expected != v.Hash {
		return fault("changed")
	}
	if s.verify(*p, v.Content) == nil {
		return fault("not-damaged")
	}
	root := filepath.Join(s.dir, "objects")
	if !directory(root) {
		return fault("link")
	}
	dest := filepath.Join(root, v.Hash)
	missing := !exists(dest)
	if !missing {
		if !directory(dest) {
			return fault("link")
		}
		marker, e := readBounded(filepath.Join(dest, ".slottrail-owner"), 64)
		if e != nil || string(marker) != "SlotTrail snapshot v1" {
			return fault("library")
		}
		if exists(filepath.Join(dest, "verified")) {
			return fault("replica")
		}
	}
	work, e := os.MkdirTemp(root, "incoming-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(work)
	if e = os.WriteFile(filepath.Join(work, ".slottrail-owner"), []byte("SlotTrail snapshot v1"), 0600); e != nil {
		return e
	}
	stage := filepath.Join(work, "slot")
	// Accept the live game file, or an explicitly chosen copy from another
	// device, only if its complete fingerprint already matches the old entry.
	source := p.Path
	if q.Path != "" {
		source, e = canonical(q.Path)
		if e != nil {
			return e
		}
		if overlapping(source, s.dir) {
			return fault("overlap")
		}
		if e = validate(*p, source, true); e != nil {
			return e
		}
	}
	if path, err := canonical(source); err == nil && path == source && matches(*p, source, v.Content) {
		if _, e = scan(*p, source, stage); e != nil {
			return e
		}
	} else if q.Path != "" {
		return fault("wrong-archive")
	} else {
		if missing {
			return fault("archive-source")
		}
		original := filepath.Join(dest, "slot")
		if _, e = scanMode(*p, original, stage, true); e != nil {
			if os.IsNotExist(e) {
				return fault("archive-source")
			}
			return e
		}
		h := diagnose(*p, stage)
		if h.Method == "" {
			return fault("archive-source")
		}
		main := mainPath(*p, stage)
		data, e := readBounded(main, maxInspect)
		if e != nil {
			return e
		}
		fixed := patchFile(data, h.Method)
		if len(fixed) == 0 {
			return fault("archive-source")
		}
		if e = os.WriteFile(main, fixed, 0600); e != nil {
			return e
		}
		f, e := os.OpenFile(main, os.O_RDWR, 0)
		if e != nil {
			return e
		}
		e = f.Sync()
		f.Close()
		if e != nil {
			return e
		}
	}
	data, e := scan(*p, stage, "")
	if e != nil || data.Hash != v.Hash || data.Primary != v.Primary || data.Bytes != v.Bytes || data.Files != v.Files || !diagnose(*p, stage).publishable() {
		return fault("archive-source")
	}
	if e = s.checkManifest(); e != nil {
		return e
	}
	if e = s.check("replica"); e != nil {
		return e
	}
	if missing {
		if exists(dest) {
			return fault("changed")
		}
		syncDir(work)
		if e = os.Rename(work, dest); e != nil {
			return e
		}
		syncDir(root)
	} else {
		verified := filepath.Join(dest, "verified")
		if !directory(dest) || exists(verified) {
			return fault("changed")
		}
		if e = os.Rename(stage, verified); e != nil {
			return e
		}
		syncDir(dest)
	}
	if e = s.guard(*p, v.Content); e != nil {
		return e
	}
	v.Rebuilt = s.now().UnixMilli()
	v.Until = 0
	if v.Kind == "game" {
		v.Kind = "retained"
	}
	return s.commit(next)
}
