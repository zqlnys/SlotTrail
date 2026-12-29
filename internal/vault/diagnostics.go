package vault

import (
	"path/filepath"
	"strings"
)

type Receipt struct {
	At     int64  `json:"at"`
	After  string `json:"after"`
	Before string `json:"before,omitempty"`
	Entry  string `json:"entry,omitempty"`
	Method string `json:"method"`
}

func (r *Receipt) valid() bool {
	return r == nil || r.At >= 0 && objectID.MatchString(r.After) && (r.Entry == "" && r.Before == "" || objectID.MatchString(r.Before) && tokenPattern.MatchString(r.Entry)) && validLabel(r.Method)
}

type Check struct {
	ID string `json:"id"`
	Content
	Health   Health `json:"health"`
	Verified bool   `json:"verified"`
}

func (s *Store) live(p Profile, force bool) (Content, Health, error) {
	path, e := canonical(p.Path)
	if e != nil {
		return Content{}, Health{}, e
	}
	if path != p.Path {
		return Content{}, Health{}, fault("link")
	}
	// Farm and world roots retain a recognizable layout, even for repairs.
	// Never replace an unrelated directory that appeared in the meantime.
	if p.Dir && !layout(p, path) {
		return Content{}, Health{}, fault("folder")
	}
	data, e := scanMode(p, path, "", true)
	if e != nil {
		return Content{}, Health{}, e
	}
	h := s.healthFor(p, path, data, force)
	if h.Status == "blocked" {
		return Content{}, Health{}, fault(h.Code)
	}
	data.Raw = !h.publishable()
	return data, h, nil
}

// Every caller has freshly streamed the full slot fingerprint, including
// companions. Reuse only the parsing result, never the integrity check.
// Explicit checks and the independent read after a restore force parsing.
func (s *Store) healthFor(p Profile, base string, c Content, force bool) Health {
	key := p.ID + ":" + p.Game + ":" + p.App() + ":" + c.Hash
	if previous, ok := s.checks[key]; ok && !force {
		return previous
	}
	h := diagnose(p, base)
	if e := validate(p, base, false); e != nil && h.publishable() {
		h = h.failed(Code(e))
	}
	if h.Status != "blocked" {
		// A parse cannot be associated with a hash gathered before a concurrent
		// write. Check the content once more before caching the completed report.
		if !matches(p, base, c) {
			return Health{Status: "blocked", Code: "changed", Format: p.Game, File: p.Main}
		}
		if s.checks == nil || len(s.checks) >= 48 {
			s.checks = make(map[string]Health, 48)
		}
		s.checks[key] = h
	}
	return h
}
func farmLayout(path, main string) bool {
	hasMain := regular(filepath.Join(path, main)) || regular(filepath.Join(path, main+"_old"))
	hasInfo := regular(filepath.Join(path, "SaveGameInfo")) || regular(filepath.Join(path, "SaveGameInfo_old"))
	if hasMain && hasInfo {
		return true
	}
	// Permit a single surviving half only when its document identifies this
	// as a farm. A directory name by itself is not enough to replace it.
	if !farm.MatchString(main) {
		return false
	}
	for _, part := range [][2]string{{main, "SaveGame"}, {"SaveGameInfo", "Farmer"}} {
		for _, suffix := range []string{"", "_old"} {
			b, e := readPrefix(filepath.Join(path, part[0]+suffix), false)
			if e == nil && xmlRoot(b, part[1]) {
				return true
			}
		}
	}
	return false
}
func worldLayout(path string) bool {
	bedrock := directory(filepath.Join(path, "db"))
	region := directory(filepath.Join(path, "region"))
	if !bedrock && !region && !directory(filepath.Join(path, "data")) {
		return false
	}
	for _, file := range []string{"level.dat", "level.dat_old", "level.dat.bak"} {
		if regular(filepath.Join(path, file)) {
			return true
		}
	}
	// Strong secondary markers let a previously backed up world be restored
	// if the main file and even the game's own spare have both disappeared.
	if bedrock {
		return regular(filepath.Join(path, "levelname.txt")) && regular(filepath.Join(path, "db", "CURRENT"))
	}
	return region && regular(filepath.Join(path, "session.lock")) && (directory(filepath.Join(path, "playerdata")) || directory(filepath.Join(path, "data")))
}
func layout(p Profile, path string) bool {
	switch p.Game {
	case "minecraft":
		return (directory(filepath.Join(path, "db")) == (p.Format == "bedrock")) && worldLayout(path)
	case "stardew":
		return farmLayout(path, p.Main)
	}
	return !p.Dir
}
func (s *Store) Check(rev, id string) (Check, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.checkManifest(); e != nil {
		return Check{}, e
	}
	if rev != s.data.Revision {
		return Check{}, fault("stale")
	}
	p := s.data.profile(s.data.Active)
	if p == nil {
		return Check{}, fault("slot")
	}
	if id == "live" {
		data, h, e := s.live(*p, true)
		if e != nil {
			if vacant(*p) {
				return Check{ID: id, Health: Health{Status: "missing", Code: "missing", File: p.Name, Format: p.Game}}, nil
			}
			return Check{}, e
		}
		return Check{ID: id, Content: data, Health: h}, nil
	}
	v := p.find(id)
	if v == nil || v.Until > 0 && v.Until <= s.now().UnixMilli() {
		return Check{}, fault("entry")
	}
	if e := s.verify(*p, v.Content); e != nil {
		return Check{ID: id, Health: Health{Status: "bad", Code: "corrupt", File: p.Name, Format: p.Game}}, nil
	}
	h := s.healthFor(*p, s.object(v.Hash), v.Content, true)
	if v.Raw && h.publishable() {
		h = h.failed("quarantine")
	}
	return Check{ID: id, Health: h, Content: v.Content, Verified: true}, nil
}
func (s *Store) guard(p Profile, c Content) error {
	if c.Raw {
		return fault("unsafe-copy")
	}
	if e := s.verify(p, c); e != nil {
		return e
	}
	if !s.healthFor(p, s.object(c.Hash), c, false).publishable() {
		return fault("unsafe-copy")
	}
	return nil
}
func (s *Store) previous(p *Profile, q Request, force bool) (Content, Entry, error) {
	data, h, e := s.live(*p, false)
	if e != nil {
		return Content{}, Entry{}, e
	}
	if data.Hash != q.Expected || q.Expected == "" {
		return Content{}, Entry{}, fault("changed")
	}
	if h.Status == "blocked" {
		return Content{}, Entry{}, fault(h.Code)
	}
	saved, e := s.storeCopy(*p, p.Path, data.Hash, data.Raw, false)
	if e != nil {
		return Content{}, Entry{}, e
	}
	kind := "previous"
	if data.Raw {
		kind = "quarantine"
	}
	prev := p.add(s.now(), saved, kind, q.Label, "", !force && !data.Raw && !p.Auto && !q.Archive)
	return saved, prev, nil
}

// Get an exact content identity independent of display labels, and keep it
// attached to the receipt even when temporary history is later collected.
func (s *Store) record(p *Profile, method string, before Entry, after Content) {
	p.Last = &Receipt{At: s.now().UnixMilli(), After: after.Hash, Before: before.Hash, Entry: before.ID, Method: method}
}

// Only the active profile is exposed. Path, Steam binding and revision are
// bound together so a second tab cannot switch the requested game silently.
func (s *Store) Active(rev string) (Profile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rev != s.data.Revision {
		return Profile{}, fault("stale")
	}
	p := s.data.profile(s.data.Active)
	if p == nil {
		return Profile{}, fault("slot")
	}
	v := *p
	v.Entries = nil
	return v, nil
}

// Disallow storing URI-like or relative library locations in a game profile.
func validRoot(path string) bool {
	return path == "" || filepath.IsAbs(path) && path == filepath.Clean(path) && path != filepath.Dir(path) && !strings.HasPrefix(path, `\\`) && len(path) <= 4096 && !strings.ContainsAny(path, "\x00\r\n")
}
