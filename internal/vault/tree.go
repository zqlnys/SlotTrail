// Package vault manages copies of individual game slots. It never writes through a save file.
package vault

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

type fault string

func (f fault) Error() string { return string(f) }
func Code(e error) string {
	var f fault
	if errors.As(e, &f) {
		return string(f)
	}
	if errors.Is(e, fs.ErrPermission) {
		return "permission"
	}
	if errors.Is(e, fs.ErrNotExist) {
		return "missing"
	}
	if e == nil {
		return ""
	}
	return "io"
}

const MaxFiles = 75000
const MaxBytes = int64(32) << 30
const MaxMain = 32 << 20

var objectID = regexp.MustCompile(`^[a-f0-9]{64}$`)
var farm = regexp.MustCompile(`^.+_[0-9]{1,20}$`)
var saveFile = regexp.MustCompile(`(?i)\.(sav|save|srm|sl2|ess|fos|sgd|dsv|slot|rpgsave|rvdata2|rxdata|lsd|sav[0-9]|sg|saves|savx|sfs|gci)$`)

func unsafeName(n string) bool {
	if !utf8.ValidString(n) || n == "" || n == "." || n == ".." || strings.ContainsAny(n, ":/\\") || strings.HasPrefix(strings.ToLower(n), ".slottrail-") {
		return true
	}
	for _, c := range n {
		if unicode.IsControl(c) || unicode.Is(unicode.Cf, c) {
			return true
		}
	}
	return false
}

type Profile struct {
	Alias   string       `json:"alias,omitempty"`
	Pinned  bool         `json:"pinned,omitempty"`
	Binding SteamBinding `json:"steam"`
	Last    *Receipt     `json:"last,omitempty"`
	ID      string       `json:"id"`
	Path    string       `json:"path"`
	Game    string       `json:"game"`
	Name    string       `json:"name"`
	Main    string       `json:"main"`
	Dir     bool         `json:"dir"`
	Format  string       `json:"format"`
	Auto    bool         `json:"auto"`
	Watch   bool         `json:"watch"`
	Entries []Entry      `json:"entries"`
	Session *Session     `json:"session,omitempty"`
}
type Content struct {
	Raw      bool   `json:"raw,omitempty"`
	Hash     string `json:"hash"`
	Primary  string `json:"primary"`
	Bytes    int64  `json:"bytes"`
	Files    int    `json:"files"`
	Modified int64  `json:"modified"`
}

func overlapping(a, b string) bool {
	for _, v := range [][2]string{{a, b}, {b, a}} {
		rel, e := filepath.Rel(v[0], v[1])
		if e == nil && (rel == "." || filepath.IsLocal(rel)) {
			return true
		}
	}
	return false
}
func canonical(input string) (string, error) {
	if !filepath.IsAbs(input) || len(input) > 4096 || strings.ContainsAny(input, "\x00\r\n") || strings.HasPrefix(input, `\\`) {
		return "", fault("path")
	}
	path := filepath.Clean(input)
	if path == filepath.Dir(path) || unsafeName(filepath.Base(path)) {
		return "", fault("path")
	}
	st, e := os.Lstat(path)
	if e != nil {
		return "", e
	}
	if !st.IsDir() && !st.Mode().IsRegular() {
		return "", fault("link")
	}
	real, e := filepath.EvalSymlinks(path)
	if e != nil {
		return "", e
	}
	if real == filepath.Dir(real) || unsafeName(filepath.Base(real)) {
		return "", fault("path")
	}
	home, _ := os.UserHomeDir()
	if home != "" && real == filepath.Clean(home) {
		return "", fault("path")
	}
	return real, nil
}
func regular(path string) bool {
	s, e := os.Lstat(path)
	return e == nil && s.Mode().IsRegular()
}
func directory(path string) bool {
	s, e := os.Lstat(path)
	return e == nil && s.IsDir()
}
func readPrefix(path string, compressed bool) ([]byte, error) {
	if !regular(path) {
		return nil, fault("format")
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	var r io.Reader = f
	if compressed {
		z, e := gzip.NewReader(f)
		if e != nil {
			return nil, fault("format")
		}
		defer z.Close()
		r = z
	}
	return io.ReadAll(io.LimitReader(r, 65536))
}
func xmlRoot(data []byte, expected string) bool {
	d := xml.NewDecoder(bytes.NewReader(bytes.TrimPrefix(data, []byte{239, 187, 191})))
	for {
		t, e := d.Token()
		if e != nil {
			return false
		}
		switch x := t.(type) {
		case xml.StartElement:
			return x.Name.Local == expected
		case xml.Directive:
			return false
		}
	}
}
func fileFormat(name string, source bool) string {
	n := strings.ToLower(name)
	if source {
		for _, s := range []string{".old", "_old", ".bak"} {
			n = strings.TrimSuffix(n, s)
		}
	}
	if strings.HasSuffix(n, ".rws.gz") {
		return ".rws.gz"
	}
	if strings.HasSuffix(n, ".rws") || saveFile.MatchString(n) {
		return filepath.Ext(n)
	}
	return ""
}

func profileID(path string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(path))) }

// A target is one world/farm directory, or one file with a save-specific extension.
// A game install directory, entire Saves folder or unrelated document is never a target.
func identify(path string) (Profile, error) {
	p := Profile{Path: path, Name: filepath.Base(path), Dir: directory(path), Auto: true, Entries: []Entry{}}
	if p.Dir {
		if worldLayout(path) {
			p.Game = "minecraft"
			p.Main = "level.dat"
			p.Format = "java"
			if directory(filepath.Join(path, "db")) {
				p.Format = "bedrock"
			}
		} else if farm.MatchString(p.Name) && farmLayout(path, p.Name) {
			p.Game = "stardew"
			p.Main = p.Name
			p.Format = "farm"
		} else {
			return p, fault("folder")
		}
	} else {
		p.Main = p.Name
		p.Format = fileFormat(p.Name, false)
		p.Game = "other"
		if p.Format == "" {
			return p, fault("format")
		}
		if strings.HasPrefix(p.Format, ".rws") {
			p.Game = "rimworld"
		} else if p.Format == ".sav" && (hasTTDHeader(path) || strings.EqualFold(filepath.Base(filepath.Dir(path)), "save") && strings.EqualFold(filepath.Base(filepath.Dir(filepath.Dir(path))), "openttd")) {
			p.Game = "openttd"
		}
	}
	// A recognized slot can be registered even if its contents need repair.
	// Validation still applies to every import and every publication.
	p.ID = profileID(path)
	return p, nil
}

// Snapshots use the original relative layout. Source filenames may differ on archive imports.
func validate(p Profile, path string, source bool) error {
	st, e := os.Lstat(path)
	if e != nil {
		return e
	}
	if p.Dir != st.IsDir() || (!p.Dir && !st.Mode().IsRegular()) {
		return fault("format")
	}
	if !p.Dir && source && fileFormat(filepath.Base(path), true) != p.Format {
		return fault("format")
	}
	switch p.Game {
	case "stardew":
		data, e := readPrefix(filepath.Join(path, p.Main), false)
		if e != nil || !xmlRoot(data, "SaveGame") || !regular(filepath.Join(path, "SaveGameInfo")) {
			return fault("farm")
		}
	case "minecraft":
		bedrock := directory(filepath.Join(path, "db"))
		if (p.Format == "bedrock") != bedrock {
			return fault("edition")
		}
		if !bedrock && !directory(filepath.Join(path, "region")) && !directory(filepath.Join(path, "data")) {
			return fault("world")
		}
		main := filepath.Join(path, "level.dat")
		data, e := readPrefix(main, false)
		if e != nil || len(data) < 12 {
			return fault("world")
		}
		if bedrock {
			// A Bedrock level starts with a storage version and a little-endian
			// payload size. The payload starts with a root NBT compound.
			fi, e := os.Stat(main)
			if e != nil || int64(binary.LittleEndian.Uint32(data[4:8])) != fi.Size()-8 || data[8] != 10 {
				return fault("world")
			}
		} else {
			if data[0] == 31 && data[1] == 139 {
				data, e = readPrefix(main, true)
			}
			if e != nil || len(data) < 4 || data[0] != 10 || int(binary.BigEndian.Uint16(data[1:3]))+3 >= len(data) {
				return fault("world")
			}
		}
	case "rimworld":
		data, e := readPrefix(path, p.Format == ".rws.gz")
		if e != nil || !xmlRoot(data, "savegame") {
			return fault("format")
		}
	case "openttd", "other":
		if st.Size() <= 0 {
			return fault("empty")
		}
	default:
		return fault("format")
	}
	return nil
}

type entryInfo struct {
	name string
	info fs.FileInfo
}

func enumerate(base string, dir bool) ([]entryInfo, error) {
	return walkEntries(base, dir, false)
}
func walkEntries(base string, dir, raw bool) ([]entryInfo, error) {
	var list []entryInfo
	var total int64
	add := func(name string, fi fs.FileInfo) error {
		if !fi.IsDir() && !fi.Mode().IsRegular() {
			return fault("link")
		}
		if !fi.IsDir() {
			total += fi.Size()
		}
		if total < 0 || total > MaxBytes || len(list) >= MaxFiles {
			return fault("limit")
		}
		if len(name) > 1600 || strings.Count(name, "/") > 64 {
			return fault("limit")
		}
		list = append(list, entryInfo{name, fi})
		return nil
	}
	if !dir {
		fi, e := os.Lstat(base)
		if e != nil {
			return nil, e
		}
		if !fi.Mode().IsRegular() {
			return nil, fault("link")
		}
		if raw && fi.Size() == 0 {
			return []entryInfo{{"data", fi}}, nil
		}
		return listAppend(list, fi)
	}
	if !directory(base) {
		return nil, fault("link")
	}
	e := filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if path == base {
			return nil
		}
		if unsafeName(d.Name()) || d.Type()&os.ModeSymlink != 0 {
			return fault("link")
		}
		rel, err := filepath.Rel(base, path)
		if err != nil || !filepath.IsLocal(rel) {
			return fault("path")
		}
		// Ask for the individual path's metadata. A directory enumeration may
		// report a volume/file ID different from the handle used for copying
		// on Windows filesystems and compatibility layers.
		fi, err := os.Lstat(path)
		if err != nil {
			return err
		}
		return add(filepath.ToSlash(rel), fi)
	})
	return list, e
}
func listAppend(list []entryInfo, fi fs.FileInfo) ([]entryInfo, error) {
	if fi.Size() <= 0 {
		return nil, fault("empty")
	}
	if fi.Size() > MaxBytes {
		return nil, fault("limit")
	}
	return append(list, entryInfo{"data", fi}), nil
}

// scan streams complete bytes, includes names and empty directories, and optionally copies
// them into a fresh destination. File order is deterministic across restarts.
func scan(p Profile, base, dest string) (Content, error) {
	return scanMode(p, base, dest, false)
}

// Raw mode is used only for diagnostics and preserving the exact pre-repair
// bytes. It keeps the same path, size, link and stable-read checks as scan.
func scanMode(p Profile, base, dest string, raw bool) (Content, error) {
	if !raw {
		if e := validate(p, base, false); e != nil {
			return Content{}, e
		}
	}
	list, e := walkEntries(base, p.Dir, raw)
	if e != nil {
		return Content{}, e
	}
	if len(list) == 0 && !raw {
		return Content{}, fault("empty")
	}
	result := Content{Raw: raw}
	h := sha256.New()
	fmt.Fprintf(h, "SlotTrail/1\x00%s\x00", p.Format)
	sourceDir := base
	if !p.Dir {
		sourceDir = filepath.Dir(base)
	}
	src, e := os.OpenRoot(sourceDir)
	if e != nil {
		return result, e
	}
	defer src.Close()
	if dest != "" && p.Dir {
		if e = os.Mkdir(dest, 0700); e != nil {
			return result, e
		}
	}
	buf := make([]byte, 256<<10)
	for _, item := range list {
		rel := filepath.FromSlash(item.name)
		name := rel
		target := dest
		if p.Dir {
			target = filepath.Join(dest, rel)
		} else {
			name = filepath.Base(base)
		}
		fi := item.info
		if fi.IsDir() {
			fmt.Fprintf(h, "D%s\x00", item.name)
			if dest != "" {
				if e = os.Mkdir(target, 0700); e != nil {
					return result, e
				}
			}
			continue
		}
		digest, e := copyOne(src, name, fi, target, dest != "", buf)
		if e != nil {
			return result, e
		}
		fmt.Fprintf(h, "F%s\x00%d\x00%s\x00", item.name, fi.Size(), digest)
		result.Bytes += fi.Size()
		result.Files++
		if !p.Dir || item.name == p.Main {
			result.Primary = digest
			result.Modified = fi.ModTime().UnixMilli()
		}
	}
	if p.Dir {
		after, e := enumerate(base, true)
		if e != nil || len(list) != len(after) {
			return result, fault("changed")
		}
		for i, a := range after {
			b := list[i]
			if a.name != b.name || !same(a.info, b.info) {
				return result, fault("changed")
			}
		}
	}
	if result.Primary == "" && !raw {
		return result, fault("format")
	}
	result.Hash = hex.EncodeToString(h.Sum(nil))
	return result, nil
}
func same(a, b fs.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime()) && a.Mode() == b.Mode()
}
func copyOne(root *os.Root, name string, fi fs.FileInfo, target string, write bool, buf []byte) (string, error) {
	f, e := root.Open(name)
	if e != nil {
		return "", e
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !same(st, fi) {
		return "", fault("changed")
	}
	sum := sha256.New()
	var w io.Writer = sum
	var out *os.File
	if write {
		out, e = os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return "", e
		}
		defer out.Close()
		w = io.MultiWriter(sum, out)
	}
	n, e := io.CopyBuffer(w, io.LimitReader(f, fi.Size()+1), buf)
	if e != nil {
		return "", e
	}
	st, e = root.Lstat(name)
	if e != nil || !same(st, fi) || n != fi.Size() {
		return "", fault("changed")
	}
	if write {
		if e = out.Sync(); e != nil {
			return "", e
		}
		if e = out.Close(); e != nil {
			return "", e
		}
		if e = os.Chtimes(target, fi.ModTime(), fi.ModTime()); e != nil {
			return "", e
		}
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}

// File types accepted by the desktop picker and bounded Steam discovery.
func SaveName(name string) bool { return !unsafeName(name) && fileFormat(name, false) != "" }
