package vault

import (
	"bytes"
	"os"
	"path/filepath"
)

// Repairs always produce a separate candidate. Only "restore", with fresh
// consent and the fingerprint used here, can publish it to the game.
func (s *Store) repair(next state, p *Profile, q Request) (string, error) {
	before, h, e := s.live(*p, false)
	if e != nil {
		return "", e
	}
	if q.Expected == "" || before.Hash != q.Expected {
		return "", fault("changed")
	}
	if h.Status != "bad" {
		return "", fault("not-damaged")
	}
	result, method, label, e := s.candidate(*p, before, h)
	if e != nil {
		return "", e
	}
	if method == "" {
		// Newest usable history first. A fallback is a rollback, never presented
		// as a reconstruction of data that was lost.
		for _, entry := range p.Entries {
			if entry.Raw || entry.Hash == before.Hash || entry.Until > 0 && entry.Until <= s.now().UnixMilli() || entry.BasedOn != "" {
				continue
			}
			if s.guard(*p, entry.Content) != nil {
				continue
			}
			result, method, label = entry.Content, "backup", entry.Label
			break
		}
	}
	if method == "" {
		return "", fault("unrepairable")
	}
	if !matches(*p, p.Path, before) {
		return "", fault("changed")
	}
	v := p.add(s.now(), result, "repair", label, "", true)
	p.Entries[0].Method = method
	p.Entries[0].BasedOn = before.Hash
	return v.ID, s.commit(next)
}

func (s *Store) candidate(p Profile, before Content, h Health) (Content, string, string, error) {
	var none Content
	work, e := os.MkdirTemp(s.dir, "repair-")
	if e != nil {
		return none, "", "", e
	}
	defer os.RemoveAll(work)
	slot := filepath.Join(work, "slot")
	save := func(method, label string) (Content, string, string, error) {
		c, e := s.storeCopy(p, slot, "", false, true)
		if e != nil {
			return none, "", "", e
		}
		return c, method, label, nil
	}
	if p.Dir || h.Method != "" {
		c, err := scanMode(p, p.Path, slot, true)
		if err != nil {
			return none, "", "", err
		}
		if c.Hash != before.Hash {
			return none, "", "", fault("changed")
		}
	}
	if h.Method != "" {
		main := mainPath(p, slot)
		data, err := readBounded(main, maxInspect)
		if err != nil {
			return none, "", "", err
		}
		patched := patchFile(data, h.Method)
		if len(patched) != 0 {
			if err = os.WriteFile(main, patched, 0600); err != nil {
				return none, "", "", err
			}
			if repairChecked(p, slot) {
				return save(h.Method, "")
			}
		}
	}
	if p.Dir {
		// Use complete pairs for farms. World metadata may be substituted only
		// if the untouched region headers / DB pointer pass the second check.
		oldFiles := [][][2]string{{{p.Main + "_old", p.Main}, {"SaveGameInfo_old", "SaveGameInfo"}}}
		method := "farm-old"
		if p.Game == "minecraft" {
			oldFiles = [][][2]string{{{"level.dat_old", p.Main}}, {{"level.dat.bak", p.Main}}}
			method = "world-old"
		}
		for _, set := range oldFiles {
			ok := true
			for _, pair := range set {
				data, err := readBounded(filepath.Join(slot, pair[0]), maxInspect)
				if err != nil || len(data) == 0 {
					ok = false
					break
				}
				if err = os.WriteFile(filepath.Join(slot, pair[1]), data, 0600); err != nil {
					return none, "", "", err
				}
			}
			if ok && repairChecked(p, slot) {
				return save(method, set[0][0])
			}
		}
	} else {
		for _, suffix := range []string{".bak", ".old", "_old"} {
			sibling := p.Path + suffix
			if !regular(sibling) {
				continue
			}
			path, err := canonical(sibling)
			if err != nil || path != sibling || overlapping(path, s.dir) || !repairChecked(p, path) {
				continue
			}
			if err = os.Remove(slot); err != nil && !os.IsNotExist(err) {
				return none, "", "", err
			}
			if _, err = scan(p, path, slot); err != nil {
				return none, "", "", err
			}
			if repairChecked(p, slot) {
				return save("sibling", filepath.Base(path))
			}
		}
	}
	return none, "", "", nil
}

func repairChecked(p Profile, base string) bool {
	if validate(p, base, false) != nil {
		return false
	}
	h := diagnose(p, base)
	// Bedrock's database itself cannot be fully verified, even when its
	// manifest is present and the level metadata parses completely.
	return h.Status == "ok" || h.Code == "bedrock" && h.Status == "partial"
}

// Patch only a verified complete payload. The caller still validates the
// resulting copy against the game format and its companion files.
func patchFile(data []byte, method string) []byte {
	var patched []byte
	switch method {
	case "bedrock-header":
		patched = wrapBedrock(data)
	case "padding":
		patched = bytes.TrimRight(data, "\x00")
	case "zlib-tail":
		patched, _ = completeZlibTrailer(data)
	case "gzip-tail":
		patched, _ = completeGzipTrailer(data)
	case "xz-tail":
		patched, _ = completeXZTrailer(data)
	}
	return patched
}
