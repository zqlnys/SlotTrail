package vault

import (
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"

	"slottrail.local/desktop/internal/steam"
	"strings"
)

type SteamBinding struct {
	ID      string `json:"appID,omitempty"`
	Root    string `json:"root,omitempty"`
	Account string `json:"account,omitempty"`
	Name    string `json:"name,omitempty"`
}

func (b SteamBinding) valid() bool {
	return validRoot(b.Root) && validLabel(b.Name) && (b.ID == "" || steam.Number(b.ID)) && (b.Account == "" || steam.Number(b.Account) && b.ID != "")
}
func (p Profile) DefaultApp() string {
	switch p.Game {
	case "stardew":
		return "413150"
	case "rimworld":
		return "294100"
	case "openttd":
		return "1536610"
	}
	return ""
}
func (p Profile) App() string {
	if p.Binding.ID != "" {
		return p.Binding.ID
	}
	return p.DefaultApp()
}
func (p *Profile) configure(q Request) error {
	b := q.Binding
	b.ID = strings.TrimSpace(b.ID)
	if b.ID != "" {
		b.ID = steam.AppID(b.ID)
		if b.ID == "" {
			return fault("appid")
		}
	}
	if b.Root != "" {
		b.Root = filepath.Clean(strings.TrimSpace(b.Root))
	}
	if root, account, app := steam.Userdata(p.Path); app != "" {
		if b.ID != "" && b.ID != app {
			return fault("wrong-app")
		}
		if b.Account != "" && b.Account != account || b.Root != "" && b.Root != root {
			return fault("steam-account")
		}
		b.ID, b.Account, b.Root = app, account, root
	}
	if id := p.DefaultApp(); id != "" && b.ID != "" && b.ID != id {
		return fault("wrong-app")
	}
	if p.Game == "minecraft" && b.ID != "" {
		return fault("wrong-app")
	}
	if b.ID == "" {
		b.Name = ""
		b.Account = ""
	}
	if !validLabel(q.Alias) || !validLabel(b.Name) {
		return fault("label")
	}
	if !b.valid() {
		return fault("steam-root")
	}
	p.Alias = strings.TrimSpace(q.Alias)
	p.Pinned = q.Pinned
	p.Binding = b
	return nil
}

// Steam's on-disk metadata uses SHA-1. It is only used for compatibility,
// never as a backup identity. Also hash with SHA-256 for the active view.
type SteamFile struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	SHA    string `json:"steamSHA"`
	Digest string `json:"primary"`
}

func (p Profile) SteamFile() (SteamFile, error) {
	var out SteamFile
	path, e := canonical(p.Path)
	if e != nil || path != p.Path {
		return out, fault("missing")
	}
	main := mainPath(p, path)
	st, e := os.Lstat(main)
	if e != nil || !st.Mode().IsRegular() {
		return out, fault("missing")
	}
	if st.Size() > 1<<30 {
		return out, fault("limit")
	}
	file, e := os.Open(main)
	if e != nil {
		return out, e
	}
	defer file.Close()
	if real, err := file.Stat(); err != nil || !same(st, real) {
		return out, fault("changed")
	}
	h := sha1.New()
	hash := sha256.New()
	n, e := io.Copy(io.MultiWriter(h, hash), io.LimitReader(file, st.Size()+1))
	if e != nil {
		return out, e
	}
	if now, err := os.Lstat(main); err != nil || !same(st, now) || n != st.Size() {
		return out, fault("changed")
	}
	name := p.Main
	if p.Dir {
		name = p.Name + "/" + name
	}
	if root, user, app := steam.Userdata(p.Path); app != "" {
		if rel, err := filepath.Rel(filepath.Join(root, "userdata", user, app, "remote"), main); err == nil && filepath.IsLocal(rel) {
			name = filepath.ToSlash(rel)
		}
	}
	return SteamFile{name, n, hex.EncodeToString(h.Sum(nil)), hex.EncodeToString(hash.Sum(nil))}, nil
}

// Launch and folder controls only accept a registered profile. For a launch,
// re-check the content fingerprint so a changed slot isn't silently tested.
func (s *Store) GameAction(rev, expected string, launch bool) (Profile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.data.profile(s.data.Active)
	if rev != s.data.Revision {
		return Profile{}, fault("stale")
	}
	if p == nil {
		return Profile{}, fault("slot")
	}
	if p.Session != nil {
		return Profile{}, fault("in-session")
	}
	if launch {
		live, h, e := s.live(*p, true)
		if e != nil {
			return Profile{}, e
		}
		if live.Hash != expected {
			return Profile{}, fault("changed")
		}
		if !h.publishable() {
			return Profile{}, fault("unsafe-copy")
		}
	} else {
		parent := filepath.Dir(p.Path)
		if p.Dir && directory(p.Path) {
			parent = p.Path
		}
		real, e := filepath.EvalSymlinks(parent)
		if e != nil || real != parent || !directory(parent) {
			return Profile{}, fault("missing")
		}
	}
	return *p, nil
}
func (p Profile) Launcher() string {
	if p.Game == "minecraft" {
		return p.Format
	}
	return p.Game
}
func (p Profile) SaveFolder() string {
	if p.Dir && directory(p.Path) {
		return p.Path
	}
	return filepath.Dir(p.Path)
}
