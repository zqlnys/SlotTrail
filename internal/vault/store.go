package vault

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const Retain = 72 * time.Hour

var tokenPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

func token() string { var b [16]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }

type Entry struct {
	Rebuilt int64  `json:"rebuilt,omitempty"`
	Method  string `json:"method,omitempty"`
	BasedOn string `json:"basedOn,omitempty"`
	Content
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Label   string `json:"label"`
	Created int64  `json:"created"`
	Until   int64  `json:"until"`
	Side    string `json:"side,omitempty"`
}
type Session struct {
	ID       string  `json:"id"`
	Original Content `json:"original"`
	A        Entry   `json:"a"`
	B        Entry   `json:"b"`
	Phase    string  `json:"phase"`
	Since    int64   `json:"since"`
}
type state struct {
	Schema   int        `json:"schema"`
	Revision string     `json:"revision"`
	Active   string     `json:"active"`
	Profiles []*Profile `json:"profiles"`
}

func (d *state) profile(id string) *Profile {
	for _, p := range d.Profiles {
		if p.ID == id {
			return p
		}
	}
	return nil
}
func (d *state) clone() state {
	data, _ := json.Marshal(d)
	var out state
	_ = json.Unmarshal(data, &out)
	return out
}
func (p *Profile) find(id string) *Entry {
	for i := range p.Entries {
		if p.Entries[i].ID == id {
			return &p.Entries[i]
		}
	}
	return nil
}
func (p *Profile) add(now time.Time, c Content, kind, label, side string, temporary bool) Entry {
	entry := Entry{Content: c, ID: token(), Kind: kind, Label: label, Created: now.UnixMilli(), Side: side}
	if temporary {
		entry.Until = now.Add(Retain).UnixMilli()
	}
	p.Entries = append([]Entry{entry}, p.Entries...)
	return entry
}

type Store struct {
	checks   map[string]Health
	manifest [32]byte
	dir      string
	data     state
	file     *os.File
	mu       sync.Mutex
	now      func() time.Time
	observed observation
	// failpoint is populated only by in-process tests. No wire or environment switch.
	failpoint func(string) error
}

func New(dir string) (*Store, error) {
	path, e := filepath.Abs(dir)
	if e != nil {
		return nil, e
	}
	if e = os.MkdirAll(path, 0700); e != nil {
		return nil, e
	}
	path, e = canonical(path)
	if e != nil {
		return nil, e
	}
	objects := filepath.Join(path, "objects")
	if e = os.MkdirAll(objects, 0700); e != nil {
		return nil, e
	}
	if !directory(objects) {
		return nil, fault("link")
	}
	f, e := os.OpenFile(filepath.Join(path, "library.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return nil, e
	}
	if e = lockFile(f); e != nil {
		f.Close()
		return nil, fault("locked")
	}
	s := &Store{dir: path, file: f, now: time.Now}
	ok := false
	defer func() {
		if !ok {
			f.Close()
		}
	}()
	if e = readJSON(filepath.Join(path, "library.json"), &s.data); os.IsNotExist(e) {
		// A lost index must never turn existing backups into garbage.
		listed, err := os.ReadDir(objects)
		if err != nil || len(listed) > 0 || exists(filepath.Join(path, "move.json")) {
			return nil, fault("library")
		}
		s.data = state{Schema: 1, Revision: token(), Profiles: []*Profile{}}
		if e = s.write("library.json", s.data); e != nil {
			return nil, e
		}
	} else if e != nil {
		return nil, fault("library")
	}
	if s.manifest, e = s.manifestDigest(); e != nil {
		return nil, fault("library")
	}
	if !s.validLibrary() {
		return nil, fault("library")
	}
	if e = s.recover(); e != nil {
		return nil, e
	}
	if e = s.expire(); e != nil {
		return nil, e
	}
	ok = true
	return s, nil
}
func (s *Store) validLibrary() bool {
	if s.data.Schema != 1 || !tokenPattern.MatchString(s.data.Revision) || s.data.Profiles == nil {
		return false
	}
	seen := map[string]bool{}
	for _, p := range s.data.Profiles {
		if p == nil || !validLabel(p.Alias) || !p.Binding.valid() || p.Binding.ID != "" && p.DefaultApp() != "" && p.App() != p.DefaultApp() || !p.Last.valid() || seen[p.ID] || p.ID != profileID(p.Path) || p.Entries == nil || p.Watch && !p.Auto || !filepath.IsAbs(p.Path) || filepath.Clean(p.Path) != p.Path || unsafeName(p.Main) || p.Name != filepath.Base(p.Path) || overlapping(s.dir, p.Path) {
			return false
		}
		if p.Dir {
			if !(p.Game == "stardew" && farm.MatchString(p.Name) && p.Main == p.Name && p.Format == "farm" || p.Game == "minecraft" && p.Main == "level.dat" && (p.Format == "bedrock" || p.Format == "java")) {
				return false
			}
		} else if p.Main != p.Name || p.Format == "" || p.Format != fileFormat(p.Name, false) || p.Game != "rimworld" && p.Game != "other" && !(p.Game == "openttd" && p.Format == ".sav") {
			return false
		}
		seen[p.ID] = true
		for _, v := range p.Entries {
			if !validContent(v.Content) || v.BasedOn != "" && !objectID.MatchString(v.BasedOn) || !tokenPattern.MatchString(v.ID) || v.Until < 0 || v.Until > 0 && v.Until-v.Created != Retain.Milliseconds() {
				return false
			}
		}
		if r := p.Session; r != nil {
			if p.ID != s.data.Active || !tokenPattern.MatchString(r.ID) || !validContent(r.A.Content) || !validContent(r.B.Content) || !validContent(r.Original) || r.A.Hash == r.B.Hash {
				return false
			}
			switch r.Phase {
			case "ready", "a", "between", "b", "decision":
			default:
				return false
			}
		}
	}
	return s.data.Active == "" && len(seen) == 0 || seen[s.data.Active]
}
func validContent(c Content) bool {
	if !objectID.MatchString(c.Hash) || c.Files < 0 || c.Files > MaxFiles || c.Bytes < 0 || c.Bytes > MaxBytes {
		return false
	}
	if c.Raw {
		return c.Primary == "" || objectID.MatchString(c.Primary)
	}
	return objectID.MatchString(c.Primary) && c.Files > 0 && c.Bytes > 0
}

// If the index was moved, truncated or edited while running, stop before
// publishing or collecting anything. Only our own atomic commits change it.
func (s *Store) manifestDigest() ([32]byte, error) {
	var digest [32]byte
	path := filepath.Join(s.dir, "library.json")
	if !regular(path) {
		return digest, fault("library")
	}
	f, e := os.Open(path)
	if e != nil {
		return digest, e
	}
	defer f.Close()
	h := sha256.New()
	n, e := io.Copy(h, io.LimitReader(f, (32<<20)+1))
	if e != nil || n > 32<<20 {
		return digest, fault("library")
	}
	copy(digest[:], h.Sum(nil))
	return digest, nil
}
func (s *Store) checkManifest() error {
	digest, e := s.manifestDigest()
	if e != nil || digest != s.manifest {
		return fault("library")
	}
	return nil
}

func (s *Store) Close() error      { s.mu.Lock(); defer s.mu.Unlock(); return s.file.Close() }
func (s *Store) Directory() string { return s.dir }
func readJSON(path string, out any) error {
	fi, e := os.Lstat(path)
	if e != nil {
		return e
	}
	if !fi.Mode().IsRegular() || fi.Size() > (32<<20) {
		return fault("library")
	}
	f, e := os.Open(path)
	if e != nil {
		return e
	}
	defer f.Close()
	d := json.NewDecoder(io.LimitReader(f, 32<<20))
	d.DisallowUnknownFields()
	if e = d.Decode(out); e != nil {
		return e
	}
	if d.Decode(new(any)) != io.EOF {
		return fault("library")
	}
	return nil
}
func (s *Store) write(name string, data any) error {
	b, e := json.Marshal(data)
	if e != nil {
		return e
	}
	if len(b) > 32<<20 {
		return fault("limit")
	}
	f, e := os.CreateTemp(s.dir, "pending-*.json")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	if _, e = f.Write(b); e == nil {
		e = f.Sync()
	}
	if err := f.Close(); e == nil {
		e = err
	}
	if e != nil {
		return e
	}
	if e = os.Rename(f.Name(), filepath.Join(s.dir, name)); e != nil {
		return e
	}
	syncDir(s.dir)
	if name == "library.json" {
		s.manifest = sha256.Sum256(b)
	}
	return nil
}
func (s *Store) commit(next state) error {
	if e := s.checkManifest(); e != nil {
		return e
	}
	next.Revision = token()
	if e := s.write("library.json", next); e != nil {
		return e
	}
	before, after := s.data.profile(s.data.Active), next.profile(next.Active)
	if before == nil || after == nil || before.ID != after.ID || before.Watch != after.Watch || after.Session != nil {
		s.observed = observation{}
	}
	s.data = next
	return nil
}
func (s *Store) object(hash string) string {
	if !objectID.MatchString(hash) {
		return ""
	}
	base := filepath.Join(s.dir, "objects", hash)
	// A recovered replica has exactly the original manifest fingerprint.
	// The damaged slot remains available, unchanged, beside the replica.
	if directory(base) && exists(filepath.Join(base, "verified")) {
		return filepath.Join(base, "verified")
	}
	return filepath.Join(base, "slot")
}
func (s *Store) verify(p Profile, c Content) error {
	path := s.object(c.Hash)
	if path == "" || !directory(filepath.Dir(path)) || !directory(filepath.Join(s.dir, "objects")) {
		return fault("corrupt")
	}
	actual, e := scanMode(p, path, "", c.Raw)
	if e != nil || actual.Hash != c.Hash || actual.Primary != c.Primary || actual.Bytes != c.Bytes || actual.Files != c.Files {
		return fault("corrupt")
	}
	return nil
}
func (s *Store) seal(p Profile, path, expected string) (Content, error) {
	return s.storeCopy(p, path, expected, false, false)
}
func (s *Store) storeCopy(p Profile, path, expected string, raw, staged bool) (Content, error) {
	var result Content
	if expected != "" && !objectID.MatchString(expected) {
		return result, fault("changed")
	}
	canonicalPath, e := canonical(path)
	if e != nil {
		return result, e
	}
	if canonicalPath != path || !staged && overlapping(s.dir, path) || raw && path != p.Path {
		return result, fault("path")
	}
	if !raw {
		if e = validate(p, path, !staged && path != p.Path); e != nil {
			return result, e
		}
	}
	root := filepath.Join(s.dir, "objects")
	if !directory(root) {
		return result, fault("link")
	}
	// Reusing an existing verified archive avoids a second full copy of large worlds.
	if expected != "" && directory(filepath.Dir(s.object(expected))) {
		result, e = scanMode(p, path, "", raw)
		if e != nil {
			return result, e
		}
		if result.Hash != expected {
			return result, fault("changed")
		}
		if !raw {
			return result, s.guard(p, result)
		}
		return result, s.verify(p, result)
	}
	work, e := os.MkdirTemp(root, "incoming-")
	if e != nil {
		return result, e
	}
	defer os.RemoveAll(work)
	if e = os.WriteFile(filepath.Join(work, ".slottrail-owner"), []byte("SlotTrail snapshot v1"), 0600); e != nil {
		return result, e
	}
	result, e = scanMode(p, path, filepath.Join(work, "slot"), raw)
	if e != nil {
		return result, e
	}
	if expected != "" && result.Hash != expected {
		return result, fault("changed")
	}
	if !raw && !s.healthFor(p, filepath.Join(work, "slot"), result, false).publishable() {
		return result, fault("unsafe-copy")
	}
	dest := filepath.Join(root, result.Hash)
	if _, e = os.Lstat(dest); os.IsNotExist(e) {
		syncDir(work)
		if e = os.Rename(work, dest); e != nil {
			return result, e
		}
		syncDir(root)
	} else if e != nil {
		return result, e
	}
	if !raw {
		return result, s.guard(p, result)
	}
	return result, s.verify(p, result)
}
func (d *state) refs() map[string]bool {
	used := map[string]bool{}
	for _, p := range d.Profiles {
		for _, v := range p.Entries {
			used[v.Hash] = true
		}
		if q := p.Session; q != nil {
			used[q.Original.Hash] = true
			used[q.A.Hash] = true
			used[q.B.Hash] = true
		}
	}
	return used
}

// Only unreferenced objects in the private library may be collected. If the program
// was closed at expiry, clean up on its next start. Active sessions never expire.
func (s *Store) expire() error {
	now := s.now().UnixMilli()
	dirty := false
	next := s.data.clone()
	for _, p := range next.Profiles {
		kept := make([]Entry, 0, len(p.Entries))
		for _, v := range p.Entries {
			if v.Until > 0 && now >= v.Until {
				dirty = true
				continue
			}
			kept = append(kept, v)
		}
		p.Entries = kept
	}
	if dirty {
		if e := s.commit(next); e != nil {
			return e
		}
	}
	return s.collect()
}
func (s *Store) collect() error {
	if e := s.checkManifest(); e != nil {
		return e
	}
	if _, e := os.Lstat(filepath.Join(s.dir, "move.json")); !os.IsNotExist(e) {
		return fault("recovery")
	}
	base := filepath.Join(s.dir, "objects")
	if !directory(base) {
		return fault("link")
	}
	roots, e := os.ReadDir(base)
	if e != nil {
		return e
	}
	used := s.data.refs()
	for _, dir := range roots {
		name := dir.Name()
		if !dir.IsDir() || used[name] || (!objectID.MatchString(name) && !strings.HasPrefix(name, "incoming-")) {
			continue
		}
		marker := filepath.Join(base, name, ".slottrail-owner")
		if !regular(marker) {
			continue
		}
		info, err := os.Stat(marker)
		if err != nil || info.Size() != int64(len("SlotTrail snapshot v1")) {
			continue
		}
		tag, err := os.ReadFile(marker)
		if err != nil || string(tag) != "SlotTrail snapshot v1" {
			continue
		}
		if e = os.RemoveAll(filepath.Join(base, name)); e != nil {
			return e
		}
	}
	return nil
}
func (s *Store) Sweep() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.recover(); e != nil {
		return e
	}
	return s.expire()
}
