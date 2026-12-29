package steam

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

var ErrRoot = errors.New("Steam client folder not found")
var ErrAccount = errors.New("choose a Steam account")
var ErrLimit = errors.New("Steam file too large")

func defaults() []string {
	home, e := os.UserHomeDir()
	if e != nil {
		return nil
	}
	switch runtime.GOOS {
	case "windows":
		dirs := []string{registryHome()}
		for _, name := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
			dirs = append(dirs, filepath.Join(os.Getenv(name), "Steam"))
		}
		return dirs
	case "darwin":
		return []string{filepath.Join(home, "Library", "Application Support", "Steam")}
	}
	return []string{filepath.Join(home, ".local/share/Steam"), filepath.Join(home, ".steam/steam"),
		filepath.Join(home, ".steam/root"), filepath.Join(home, ".var/app/com.valvesoftware.Steam/data/Steam"),
		filepath.Join(home, "snap/steam/common/.local/share/Steam")}
}
func local(path string) bool {
	return filepath.IsAbs(path) && filepath.Dir(path) != path && !strings.HasPrefix(filepath.ToSlash(path), "//") && len(path) <= 4096 && !strings.ContainsAny(path, "\x00\r\n")
}
func directory(path string) bool {
	f, e := os.Lstat(path)
	return e == nil && f.IsDir() && f.Mode()&os.ModeSymlink == 0
}
func dirAt(base string, parts ...string) bool {
	for _, part := range parts {
		if !filepath.IsLocal(part) || filepath.Base(part) != part {
			return false
		}
		base = filepath.Join(base, part)
		if !directory(base) {
			return false
		}
	}
	return true
}
func resolve(path string) string {
	if !local(path) {
		return ""
	}
	real, e := filepath.EvalSymlinks(path)
	if e != nil || !local(real) || !directory(real) {
		return ""
	}
	return real
}
func client(input string) (string, error) {
	paths := []string{input}
	if input == "" {
		paths = defaults()
	}
	for _, p := range paths {
		path := resolve(p)
		if path == "" {
			continue
		}
		// Allow choosing the steamapps or userdata folder by mistake.
		if strings.EqualFold(filepath.Base(path), "steamapps") || strings.EqualFold(filepath.Base(path), "userdata") {
			path = filepath.Dir(path)
		}
		if local(path) && (dirAt(path, "steamapps") || dirAt(path, "userdata")) {
			return path, nil
		}
	}
	return "", ErrRoot
}
func listing(path string, limit int) ([]os.DirEntry, bool) {
	if !directory(path) {
		return nil, false
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, false
	}
	defer f.Close()
	entries, _ := f.ReadDir(limit + 1)
	if len(entries) > limit {
		return entries[:limit], true
	}
	return entries, false
}

// Every part below the chosen library is checked before opening through an
// os.Root. A renamed directory or a symbolic link cannot redirect a read.
func read(base string, limit int64, tail bool, parts ...string) ([]byte, bool, error) {
	if !dirAt(base, parts[:len(parts)-1]...) {
		return nil, false, os.ErrNotExist
	}
	root, e := os.OpenRoot(base)
	if e != nil {
		return nil, false, e
	}
	defer root.Close()
	rel := filepath.Join(parts...)
	st, e := root.Lstat(rel)
	if e != nil {
		return nil, false, e
	}
	if !st.Mode().IsRegular() {
		return nil, false, os.ErrInvalid
	}
	f, e := root.Open(rel)
	if e != nil {
		return nil, false, e
	}
	defer f.Close()
	real, e := f.Stat()
	if e != nil || !os.SameFile(st, real) {
		return nil, false, os.ErrInvalid
	}
	clipped := real.Size() > limit
	if clipped {
		if !tail {
			return nil, false, ErrLimit
		}
		if _, e = f.Seek(-limit, io.SeekEnd); e != nil {
			return nil, false, e
		}
	}
	data, e := io.ReadAll(io.LimitReader(f, limit+1))
	if e != nil {
		return nil, false, e
	}
	if int64(len(data)) > limit {
		return nil, false, ErrLimit
	}
	current, err := root.Lstat(rel)
	if err != nil || !os.SameFile(st, current) || st.Size() != current.Size() || !st.ModTime().Equal(current.ModTime()) {
		return nil, false, os.ErrInvalid
	}
	if clipped {
		if i := bytes.IndexByte(data, '\n'); i >= 0 {
			data = data[i+1:]
		} else {
			data = nil
		}
	}
	return data, clipped, nil
}
