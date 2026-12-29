package vault

import (
	"archive/zip"
	"io"
	"net/http"
	"os"
	"path/filepath"
)

// Export only the selected archive. Never include other backups, full local paths or index files.
func (s *Store) Export(rev, id string, w http.ResponseWriter) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rev != s.data.Revision {
		return "", fault("stale")
	}
	p := s.data.profile(s.data.Active)
	if p == nil {
		return "", fault("slot")
	}
	v := p.find(id)
	if v == nil || v.Until > 0 && v.Until <= s.now().UnixMilli() {
		return "", fault("entry")
	}
	if e := s.verify(*p, v.Content); e != nil {
		return "", e
	}
	base := s.object(v.Hash)
	list, e := walkEntries(base, p.Dir, v.Raw)
	if e != nil {
		return "", e
	}
	root := base
	if !p.Dir {
		root = filepath.Dir(base)
	}
	dir, e := os.OpenRoot(root)
	if e != nil {
		return "", e
	}
	defer dir.Close()
	name := "SlotTrail-" + v.ID[:12] + ".zip"
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	z := zip.NewWriter(w)
	for _, f := range list {
		entry := p.Name
		source := filepath.Base(base)
		if p.Dir {
			entry += "/" + f.name
			source = filepath.FromSlash(f.name)
		}
		if f.info.IsDir() {
			entry += "/"
		}
		h := &zip.FileHeader{Name: entry, Method: zip.Store}
		h.SetMode(f.info.Mode())
		h.SetModTime(f.info.ModTime())
		dst, err := z.CreateHeader(h)
		if err != nil {
			return name, err
		}
		if f.info.IsDir() {
			continue
		}
		r, err := dir.Open(source)
		if err != nil {
			return name, err
		}
		n, err := io.Copy(dst, io.LimitReader(r, f.info.Size()+1))
		r.Close()
		if err != nil || n != f.info.Size() {
			return name, fault("corrupt")
		}
	}
	return name, z.Close()
}
