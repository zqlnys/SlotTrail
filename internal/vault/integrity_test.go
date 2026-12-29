package vault

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestMissingIndexCannotCollectBackups(t *testing.T) {
	r := setup(t)
	r.do("save", Request{})
	f := r.s.object(r.entry("manual").Hash)
	index := filepath.Join(r.lib, "library.json")
	original := read(t, index)
	write(t, index, original+" ")
	r.bad("save", Request{}, "library")
	if read(t, f) != "A-before" {
		t.Fatal("backup removed")
	}
	if e := os.Remove(index); e != nil {
		t.Fatal(e)
	}
	if e := r.s.Close(); e != nil {
		t.Fatal(e)
	}
	r.s = nil
	if broken, e := New(r.lib); Code(e) != "library" {
		if broken != nil {
			broken.Close()
		}
		t.Fatalf("expected missing index to stop launch, got %v", e)
	}
	if exists(index) || read(t, f) != "A-before" {
		t.Fatal("library recreated or garbage collected")
	}
	write(t, index, original)
	r.reopen()
	if r.entry("manual").Hash == "" {
		t.Fatal("backup was not recovered")
	}
}
func TestWorldArchiveAndEditionGuard(t *testing.T) {
	r := setup(t)
	world := filepath.Join(r.dir, "worlds", "山谷")
	old := filepath.Join(r.dir, "laptop", "山谷")
	other := filepath.Join(r.dir, "another", "Bedrock")
	for _, path := range []string{world, old} {
		write(t, filepath.Join(path, "level.dat"), "\x0a\x00\x00\x0a\x00\x04Data\x00\x00")
		write(t, filepath.Join(path, "region", "r.0.0.mca"), string(make([]byte, 8192)))
	}
	write(t, filepath.Join(world, "playerdata", "hero.dat"), "current player")
	write(t, filepath.Join(old, "playerdata", "hero.dat"), "older player")
	if e := os.Mkdir(filepath.Join(old, "empty"), 0700); e != nil {
		t.Fatal(e)
	}
	write(t, filepath.Join(other, "level.dat"), "\x08\x00\x00\x00\x04\x00\x00\x00\x0a\x00\x00\x00")
	write(t, filepath.Join(other, "db", "CURRENT"), "MANIFEST-000001\n")
	write(t, filepath.Join(other, "db", "MANIFEST-000001"), "metadata")
	r.do("connect", Request{Path: world})
	r.bad("import", Request{Path: other}, "edition")
	broken := filepath.Join(r.dir, "invalid world")
	write(t, filepath.Join(broken, "level.dat"), "\x1f\x8bxxxxxxxxxxxxxxxxxxxxxxxxxxxx")
	write(t, filepath.Join(broken, "region", "r.0.0.mca"), "invalid")
	r.bad("import", Request{Path: broken}, "world")
	id := r.do("import", Request{Path: old}).Created
	if r.v.Live.Primary != r.v.Active.find(id).Primary || r.v.Live.Hash == r.v.Active.find(id).Hash {
		t.Fatal("missed a companion file difference")
	}
	w := httptest.NewRecorder()
	if _, e := r.s.Export(r.v.Revision, id, w); e != nil {
		t.Fatal(e)
	}
	z, e := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if e != nil {
		t.Fatal(e)
	}
	if len(z.File) != 6 {
		t.Fatal("incomplete ZIP", len(z.File))
	}
	if _, e = z.Open("山谷/empty"); e != nil {
		t.Fatal("missing empty folder", e)
	}
	f, e := z.Open("山谷/playerdata/hero.dat")
	if e != nil {
		t.Fatal(e)
	}
	b, e := io.ReadAll(f)
	f.Close()
	if e != nil || string(b) != "older player" {
		t.Fatal("unexpected player data")
	}
	r.do("restore", Request{ID: id, Confirmed: true})
	if read(t, filepath.Join(world, "playerdata", "hero.dat")) != "older player" || !directory(filepath.Join(world, "empty")) {
		t.Fatal("incomplete restore")
	}
	r.do("connect", Request{Path: other})
	if r.v.Active.Format != "bedrock" {
		t.Fatal("edition")
	}
	r.bad("import", Request{Path: old}, "edition")
}
func TestCompressedColony(t *testing.T) {
	r := setup(t)
	payload := func(value string) string {
		var out bytes.Buffer
		w := gzip.NewWriter(&out)
		if _, err := w.Write([]byte("<savegame><game>" + value + "</game></savegame>")); err != nil {
			t.Fatal(err)
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	file := filepath.Join(r.dir, "Colony.rws.gz")
	old := file + ".bak"
	a, b := payload("time=10"), payload("time=23")
	write(t, file, a)
	write(t, old, b)
	r.do("connect", Request{Path: file})
	r.bad("import", Request{Path: old, Primary: r.v.Live.Primary}, "wrong-copy")
	id := r.do("import", Request{Path: old}).Created
	r.do("restore", Request{ID: id, Confirmed: true})
	if read(t, file) != b || read(t, old) != b || read(t, r.s.object(r.entry("previous").Hash)) != a {
		t.Fatal("unexpected decompression")
	}
}
func TestChangedFileDuringJournalIsPreserved(t *testing.T) {
	r := setup(t)
	id := r.do("import", Request{Path: r.b}).Created
	r.s.failpoint = func(where string) error {
		if where == "published" {
			write(t, r.path, "sync after replace")
		}
		return nil
	}
	r.bad("restore", Request{Confirmed: true, ID: id}, "recovery")
	r.expect("sync after replace")
	var j transaction
	if e := readJSON(filepath.Join(r.lib, "move.json"), &j); e != nil {
		t.Fatal(e)
	}
	old, _ := j.paths(*r.v.Active)
	if read(t, old) != "A-before" {
		t.Fatal("lost previous live save")
	}
	if e := r.s.Sweep(); Code(e) != "recovery" {
		t.Fatal("unexpected automatic cleanup")
	}
}
