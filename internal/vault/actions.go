package vault

import (
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

type Request struct {
	Alias     string       `json:"alias"`
	Pinned    bool         `json:"pinned"`
	Binding   SteamBinding `json:"steam"`
	Revision  string       `json:"revision"`
	Expected  string       `json:"expected"`
	Path      string       `json:"path"`
	ID        string       `json:"id"`
	Label     string       `json:"label"`
	Auto      bool         `json:"auto"`
	Archive   bool         `json:"archive"`
	A         string       `json:"a"`
	B         string       `json:"b"`
	Side      string       `json:"side"`
	Both      bool         `json:"both"`
	Confirmed bool         `json:"confirmed"`
	Primary   string       `json:"primary"`
}
type Summary struct {
	Alias  string `json:"alias,omitempty"`
	Pinned bool   `json:"pinned,omitempty"`
	AppID  string `json:"appID,omitempty"`
	Title  string `json:"title,omitempty"`
	Count  int    `json:"count"`
	ID     string `json:"id"`
	Name   string `json:"name"`
	Game   string `json:"game"`
	Path   string `json:"path"`
}
type View struct {
	Raw        *Content  `json:"raw,omitempty"`
	Health     *Health   `json:"health,omitempty"`
	Revision   string    `json:"revision"`
	Library    string    `json:"library"`
	Profiles   []Summary `json:"profiles"`
	Active     *Profile  `json:"active"`
	Live       *Content  `json:"live"`
	Issue      string    `json:"issue,omitempty"`
	Created    string    `json:"created,omitempty"`
	WatchIssue string    `json:"watchIssue,omitempty"`
	Vacant     bool      `json:"vacant,omitempty"`
}

func (s *Store) status() View {
	view := View{WatchIssue: s.observed.issue, Revision: s.data.Revision, Library: s.dir, Profiles: []Summary{}}
	data := s.data.clone()
	for _, p := range data.Profiles {
		view.Profiles = append(view.Profiles, Summary{ID: p.ID, Name: p.Name, Game: p.Game, Path: p.Path, Alias: p.Alias, Pinned: p.Pinned, AppID: p.App(), Title: p.Binding.Name, Count: len(p.Entries)})
	}
	if p := data.profile(data.Active); p != nil {
		view.Active = p
		live, h, e := s.live(*p, false)
		if e != nil {
			view.Issue = Code(e)
			view.Vacant = vacant(*p)
		} else {
			view.Health = &h
			if live.Raw {
				view.Raw = &live
				view.Issue = h.Code
			} else {
				view.Live = &live
			}
		}
	}
	return view
}
func validLabel(label string) bool {
	if utf8.RuneCountInString(label) > 72 || !utf8.ValidString(label) {
		return false
	}
	for _, c := range label {
		if unicode.IsControl(c) || unicode.Is(unicode.Cf, c) {
			return false
		}
	}
	return true
}
func (s *Store) Do(op string, q Request) (View, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.recover(); e != nil {
		return View{}, e
	}
	if e := s.expire(); e != nil {
		return View{}, e
	}
	if op == "status" {
		return s.status(), nil
	}
	if q.Revision != s.data.Revision {
		return View{}, fault("stale")
	}
	if !validLabel(q.Label) {
		return View{}, fault("label")
	}
	q.Label = strings.TrimSpace(q.Label)
	next := s.data.clone()
	p := next.profile(next.Active)
	if p != nil && p.Session != nil && !slices.Contains([]string{"trial", "end", "finish", "cancel", "pin", "save", "preserve"}, op) {
		return View{}, fault("in-session")
	}
	var created string
	var err error
	if op == "connect" {
		path, e := canonical(q.Path)
		if e != nil {
			return View{}, e
		}
		if overlapping(path, s.dir) {
			return View{}, fault("path")
		}
		item, e := identify(path)
		if e != nil {
			return View{}, e
		}
		for _, profile := range next.Profiles {
			if profile.ID != item.ID && overlapping(profile.Path, path) {
				return View{}, fault("overlap")
			}
		}
		if old := next.profile(item.ID); old == nil {
			if e = item.configure(q); e != nil {
				return View{}, e
			}
			next.Profiles = append(next.Profiles, &item)
		} else if old.Format != item.Format || old.Dir != item.Dir {
			return View{}, fault("format")
		}
		if old := next.profile(item.ID); old != &item && q.Binding.ID != "" {
			q.Alias = old.Alias
			q.Pinned = old.Pinned
			if e = old.configure(q); e != nil {
				return View{}, e
			}
		}
		if _, _, e = s.live(*next.profile(item.ID), true); e != nil {
			return View{}, e
		}
		next.Active = item.ID
		err = s.commit(next)
	} else if op == "switch" {
		if next.profile(q.ID) == nil {
			return View{}, fault("slot")
		}
		next.Active = q.ID
		err = s.commit(next)
	} else if p == nil {
		return View{}, fault("slot")
	} else {
		created, err = s.action(next, p, op, q)
	}
	if err != nil {
		return View{}, err
	}
	if e := s.collect(); e != nil {
		return View{}, e
	}
	view := s.status()
	view.Created = created
	return view, nil
}
func (s *Store) current(p *Profile, q Request) (Content, error) {
	if !objectID.MatchString(q.Expected) {
		return Content{}, fault("changed")
	}
	return s.seal(*p, p.Path, q.Expected)
}
func (s *Store) origin(p *Profile, id string, live Content) (Entry, error) {
	if id == "live" {
		return Entry{Content: live, ID: "live", Kind: "current", Created: s.now().UnixMilli()}, nil
	}
	item := p.find(id)
	if item == nil {
		return Entry{}, fault("entry")
	}
	if item.BasedOn != "" {
		return Entry{}, fault("changed")
	}
	if e := s.guard(*p, item.Content); e != nil {
		return Entry{}, e
	}
	return *item, nil
}
func (s *Store) action(next state, p *Profile, op string, q Request) (string, error) {
	now := s.now()
	if slices.Contains([]string{"restore", "recreate", "preserve", "trial", "end", "finish", "cancel"}, op) && !q.Confirmed {
		return "", fault("confirm")
	}
	switch op {
	case "configure":
		if e := p.configure(q); e != nil {
			return "", e
		}
	case "repairBackup":
		return "", s.rebuild(next, p, q)
	case "repair":
		return s.repair(next, p, q)
	case "auto":
		p.Auto = q.Auto
		if !p.Auto {
			p.Watch = false
		}
	case "watch":
		if !p.Auto {
			return "", fault("request")
		}
		p.Watch = q.Auto
		if p.Watch {
			live, e := s.current(p, q)
			if e != nil {
				return "", e
			}
			return "", s.remember(next, p, live)
		}
	case "save":
		live, e := s.current(p, q)
		if e != nil {
			return "", e
		}
		entry := p.add(now, live, "manual", q.Label, "", false)
		return entry.ID, s.commit(next)
	case "import":
		path, e := canonical(q.Path)
		if e != nil {
			return "", e
		}
		if overlapping(path, p.Path) || overlapping(path, s.dir) {
			return "", fault("overlap")
		}
		data, e := s.seal(*p, path, "")
		if e != nil {
			return "", e
		}
		if q.Primary != "" && q.Primary != data.Primary {
			return "", fault("wrong-copy")
		}
		label := q.Label
		if label == "" {
			label = filepath.Base(path)
		}
		item := p.add(now, data, "import", label, "", true)
		return item.ID, s.commit(next)
	case "pin":
		v := p.find(q.ID)
		if v == nil {
			return "", fault("entry")
		}
		v.Until = 0
		if !v.Raw && v.Method == "" {
			v.Kind = "manual"
		}
		if q.Label != "" {
			v.Label = q.Label
		}
	case "preserve":
		return "", s.preserve(next, p, q.ID)
	case "restore", "recreate":
		v := p.find(q.ID)
		if v == nil {
			return "", fault("entry")
		}
		selected := v.Content
		if e := s.guard(*p, selected); e != nil {
			return "", e
		}
		if v.BasedOn != "" && v.BasedOn != q.Expected {
			return "", fault("changed")
		}
		// Pin the selected entry before adding the preimage, which changes the slice.
		v.Until = 0
		if v.Kind == "game" {
			v.Kind = "retained"
		}
		method := v.Method
		v.BasedOn = ""
		if op == "recreate" {
			if q.Expected != "" {
				return "", fault("changed")
			}
			s.record(p, "recreate", Entry{}, selected)
			return "", s.recreate(next, *p, selected)
		}
		if selected.Hash == q.Expected {
			if !matches(*p, p.Path, selected) {
				return "", fault("changed")
			}
			return "", fault("same")
		}
		before, prev, e := s.previous(p, q, method != "")
		if e != nil {
			return "", e
		}
		if method == "" {
			method = "restore"
		}
		s.record(p, method, prev, selected)
		return "", s.replace(next, before, selected)
	case "prepare":
		live, e := s.current(p, q)
		if e != nil {
			return "", e
		}
		a, e := s.origin(p, q.A, live)
		if e != nil {
			return "", e
		}
		b, e := s.origin(p, q.B, live)
		if e != nil {
			return "", e
		}
		if a.Hash == b.Hash {
			return "", fault("same")
		}
		p.Session = &Session{ID: token(), Original: live, A: a, B: b, Phase: "ready", Since: now.UnixMilli()}
	case "trial", "end", "finish", "cancel":
		return "", s.sessionStep(next, p, op, q)
	default:
		return "", fault("request")
	}
	return "", s.commit(next)
}
func (s *Store) sessionStep(next state, p *Profile, op string, q Request) error {
	r := p.Session
	if r == nil || q.ID != r.ID {
		return fault("phase")
	}
	now := s.now()
	active := r.Phase == "a" || r.Phase == "b"
	if op == "cancel" && !active {
		// Live data was not replaced or has already been restored. Leave it alone.
		p.add(now, r.A.Content, "cancelled", r.A.Label, "A", true)
		p.add(now, r.B.Content, "cancelled", r.B.Label, "B", true)
		if r.Original.Hash != r.A.Hash && r.Original.Hash != r.B.Hash {
			p.add(now, r.Original, "previous", "", "", true)
		}
		p.Session = nil
		return s.commit(next)
	}
	before, e := s.current(p, q)
	if e != nil {
		return e
	}
	if !active && before.Hash != r.Original.Hash {
		return fault("baseline")
	}
	if e = s.guard(*p, r.Original); e != nil {
		return e
	}
	switch op {
	case "trial":
		if (q.Side != "A" || r.Phase != "ready") && (q.Side != "B" || r.Phase != "between") {
			return fault("phase")
		}
		// Check both archives again before the first trial and before switching.
		if e = s.guard(*p, r.A.Content); e != nil {
			return e
		}
		if e = s.guard(*p, r.B.Content); e != nil {
			return e
		}
		chosen := r.A.Content
		if q.Side == "B" {
			chosen = r.B.Content
		}
		r.Phase = strings.ToLower(q.Side)
		return s.replace(next, before, chosen)
	case "end", "cancel":
		if !active {
			return fault("phase")
		}
		tested := r.A
		side := "A"
		if r.Phase == "b" {
			tested = r.B
			side = "B"
		}
		if before.Hash != tested.Hash {
			// A game can autosave while a trial is open. Keep that version independently.
			p.add(now, before, "played", "", side, true)
		}
		if op == "cancel" {
			p.add(now, r.A.Content, "cancelled", r.A.Label, "A", true)
			p.add(now, r.B.Content, "cancelled", r.B.Label, "B", true)
			p.Session = nil
		} else if side == "A" {
			r.Phase = "between"
		} else {
			r.Phase = "decision"
		}
		return s.replace(next, before, r.Original)
	case "finish":
		if r.Phase != "decision" && r.Phase != "ready" || q.Side != "A" && q.Side != "B" {
			return fault("phase")
		}
		if e = s.guard(*p, r.A.Content); e != nil {
			return e
		}
		if e = s.guard(*p, r.B.Content); e != nil {
			return e
		}
		picked := r.A
		if q.Side == "B" {
			picked = r.B
		}
		// Keep manual snapshots independent, including any pre-existing permanent original.
		p.Entries = slices.DeleteFunc(p.Entries, func(v Entry) bool { return v.Kind == "import" && v.Until != 0 && (v.ID == r.A.ID || v.ID == r.B.ID) })
		var previous Entry
		if before.Hash != r.A.Hash && before.Hash != r.B.Hash {
			previous = p.add(now, before, "previous", q.Label, "", !p.Auto && !q.Archive)
		}
		for i, v := range []Entry{r.A, r.B} {
			side := []string{"A", "B"}[i]
			chosen := q.Both || side == q.Side
			kind := "retained"
			if !chosen {
				kind = "unchosen"
			}
			item := p.add(now, v.Content, kind, v.Label, side, !chosen)
			if before.Hash == v.Hash {
				previous = item
			}
		}
		p.Session = nil
		if before.Hash != picked.Hash {
			s.record(p, "finish", previous, picked.Content)
		}
		return s.replace(next, before, picked.Content)
	}
	return fault("phase")
}

// Read just a supported save's primary file for the existing progress reader.
// Callers supply an entry identifier, never an arbitrary relative path.
func (s *Store) ReadMain(revision, id string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if revision != s.data.Revision {
		return nil, fault("stale")
	}
	p := s.data.profile(s.data.Active)
	if p == nil {
		return nil, fault("slot")
	}
	path := p.Path
	if id != "live" {
		var item *Entry
		if r := p.Session; r != nil && id == "a" {
			item = &r.A
		} else if r != nil && id == "b" {
			item = &r.B
		} else {
			item = p.find(id)
		}
		if item == nil {
			return nil, fault("entry")
		}
		if item.Until != 0 && item.Until <= s.now().UnixMilli() && id != "a" && id != "b" {
			return nil, fault("entry")
		}
		path = s.object(item.Hash)
		if !directory(filepath.Dir(path)) {
			return nil, fault("link")
		}
	}
	if id == "live" {
		if real, e := canonical(path); e != nil || real != path {
			return nil, fault("missing")
		}
	}
	if e := validate(*p, path, false); e != nil {
		return nil, e
	}
	if p.Dir {
		path = filepath.Join(path, p.Main)
	}
	st, e := os.Lstat(path)
	if e != nil || !st.Mode().IsRegular() || st.Size() > MaxMain {
		return nil, fault("limit")
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	if check, e := f.Stat(); e != nil || !same(st, check) {
		return nil, fault("changed")
	}
	b, e := io.ReadAll(io.LimitReader(f, MaxMain+1))
	if e != nil {
		return nil, e
	}
	if int64(len(b)) != st.Size() {
		return nil, fault("changed")
	}
	return b, nil
}
func (s *Store) TrialGame(rev, id string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.data.profile(s.data.Active)
	if rev != s.data.Revision || p == nil || p.Session == nil || p.Session.ID != id || p.Session.Phase != "a" && p.Session.Phase != "b" {
		return "", fault("phase")
	}
	if p.Game == "minecraft" {
		return p.Format, nil
	}
	return p.Game, nil
}
