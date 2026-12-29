package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"slottrail.local/desktop/internal/vault"
)

func testService(t *testing.T) *server {
	t.Helper()
	store, e := vault.New(filepath.Join(t.TempDir(), "Library"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = store.Close() })
	return &server{host: "127.0.0.1:12345", secret: "unit-test-session", page: page(), vault: store, picker: make(chan struct{}, 1)}
}
func (s *server) ask(op string, body string, edit func(*http.Request)) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", "http://"+s.host+"/local/"+op, strings.NewReader(body))
	req.Header.Set("Origin", "http://"+s.host)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-SlotTrail", s.secret)
	if edit != nil {
		edit(req)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)
	return w
}
func TestDesktopPageAndAccess(t *testing.T) {
	s := testService(t)
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest("GET", "http://"+s.host+"/", nil))
	h := w.Body.String()
	if w.Code != 200 || !strings.Contains(h, `<meta name="slot-desktop"`) || strings.Contains(h, s.secret) || strings.Count(h, "<script data-reader>") != 6 || strings.Contains(h, "<script src=") || strings.Contains(h, `href="src/`) || !strings.Contains(h, "connect-src 'self'") || !strings.Contains(h, "media-src 'self' blob:") {
		t.Fatal("embedded page incomplete")
	}
	if w.Header().Get("X-Frame-Options") != "DENY" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("missing local response protections")
	}
	for label, edit := range map[string]func(*http.Request){
		"host":          func(r *http.Request) { r.Host = "example.invalid" },
		"origin":        func(r *http.Request) { r.Header.Set("Origin", "http://example.invalid") },
		"origin absent": func(r *http.Request) { r.Header.Del("Origin") },
		"key absent":    func(r *http.Request) { r.Header.Del("X-SlotTrail") },
		"key wrong":     func(r *http.Request) { r.Header.Set("X-SlotTrail", "wrong") },
		"type":          func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") },
		"preflight":     func(r *http.Request) { r.Method = "OPTIONS" },
		"query":         func(r *http.Request) { r.URL.RawQuery = "unsafe" },
		"GET":           func(r *http.Request) { r.Method = "GET" },
	} {
		t.Run(label, func(t *testing.T) {
			w := s.ask("status", "{}", edit)
			if w.Code != 403 && w.Code != 404 || w.Header().Get("Access-Control-Allow-Origin") != "" || strings.Contains(w.Body.String(), s.vault.Directory()) {
				t.Fatal(w.Result().Status)
			}
		})
	}
	for _, invalid := range []string{"{}{}", "{", "{\"unrecognized\":42}", strings.Repeat(" ", 16385) + "{}"} {
		if s.ask("status", invalid, nil).Code != 400 {
			t.Fatal("invalid request accepted")
		}
	}
	if w := s.ask("status", "{}", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"active":null`) {
		t.Fatal(w.Code, w.Body.String())
	}
}
func TestPathsLauncherAndArchive(t *testing.T) {
	s := testService(t)
	var calls int
	s.launch = func(game, id string) error {
		calls++
		if game != "other" || id != "112233" {
			t.Fatal(game, id)
		}
		return nil
	}
	s.choose = func(ctx context.Context, folder bool) (string, error) {
		if !folder {
			t.Fatal("expected folder picker")
		}
		return "selected folder", nil
	}
	if w := s.ask("choose", `{"directory":true}`, nil); w.Code != 200 || !strings.Contains(w.Body.String(), "selected folder") {
		t.Fatal(w.Code)
	}
	apply := func(op string, value any, code int) *httptest.ResponseRecorder {
		t.Helper()
		jsonData, e := json.Marshal(value)
		if e != nil {
			t.Fatal(e)
		}
		w := s.ask(op, string(jsonData), nil)
		if w.Code != code {
			t.Fatalf("%s: %d: %s", op, w.Code, w.Body.String())
		}
		return w
	}
	var v vault.View
	mutate := func(op string, q vault.Request) {
		t.Helper()
		q.Revision = v.Revision
		if v.Live != nil {
			q.Expected = v.Live.Hash
		}
		w := apply(op, q, 200)
		v = vault.View{}
		if e := json.Unmarshal(w.Body.Bytes(), &v); e != nil {
			t.Fatal(e)
		}
	}
	dir := t.TempDir()
	for name, data := range map[string]string{"hero.sav": "first-save", "alt.sav": "second-save"} {
		if e := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); e != nil {
			t.Fatal(e)
		}
	}
	mutate("status", vault.Request{})
	mutate("connect", vault.Request{Path: filepath.Join(dir, "hero.sav")})
	mutate("import", vault.Request{Path: filepath.Join(dir, "alt.sav")})
	id := v.Created
	check := func(ref, want string) {
		t.Helper()
		w := apply("file", vault.Request{ID: ref, Revision: v.Revision}, 200)
		if w.Body.String() != want || w.Header().Get("Content-Type") != "application/octet-stream" {
			t.Fatal(w.Body.String())
		}
	}
	check("live", "first-save")
	check(id, "second-save")
	apply("file", vault.Request{Revision: v.Revision, ID: "../hero.sav"}, 400)
	archive := apply("export", vault.Request{Revision: v.Revision, ID: id}, 200)
	if archive.Header().Get("Content-Type") != "application/zip" || bytes.Contains(archive.Body.Bytes(), []byte(dir)) {
		t.Fatal("archive includes local location")
	}
	z, e := zip.NewReader(bytes.NewReader(archive.Body.Bytes()), int64(archive.Body.Len()))
	if e != nil || len(z.File) != 1 || z.File[0].Name != "hero.sav" {
		t.Fatal(e)
	}
	f, e := z.File[0].Open()
	if e != nil {
		t.Fatal(e)
	}
	b, e := io.ReadAll(f)
	f.Close()
	if e != nil || string(b) != "second-save" {
		t.Fatal("ZIP CRC or data")
	}
	launch := func(confirm bool, code int) {
		req := payload{Request: vault.Request{Revision: v.Revision, Confirmed: confirm}, AppID: "112233"}
		if v.Active.Session != nil {
			req.ID = v.Active.Session.ID
		}
		apply("launch", req, code)
	}
	launch(true, 400)
	mutate("prepare", vault.Request{A: "live", B: id})
	check("a", "first-save")
	check("b", "second-save")
	launch(true, 400)
	mutate("trial", vault.Request{ID: v.Active.Session.ID, Side: "A", Confirmed: true})
	launch(false, 400)
	launch(true, 200)
	mutate("end", vault.Request{ID: v.Active.Session.ID, Confirmed: true})
	launch(true, 400)
	if calls != 1 {
		t.Fatalf("unexpected launch count %d", calls)
	}
}
func TestGameDestinations(t *testing.T) {
	if steamLink("stardew", "10") != "steam://rungameid/413150" || steamLink("rimworld", "") != "steam://rungameid/294100" || steamLink("other", "123") != "steam://rungameid/123" {
		t.Fatal("fixed launcher targets")
	}
	for _, id := range []string{"-1", "0", "4294967296", " 12", "app", "steam://open", "22/a", "22\n"} {
		if steamLink("other", id) != "" {
			t.Fatal("unexpected id", id)
		}
	}
	if steamLink("java", "33") != "" {
		t.Fatal("edition mismatch")
	}
	d := t.TempDir()
	for _, file := range []string{"One_112/One_112", "One_112/SaveGameInfo", "two/level.dat", "three.rws", "four.RWS.gz", "skip.xml", ".hidden.rws", "extra/Saves/other.rws"} {
		path := filepath.Join(d, file)
		if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(path, []byte("example"), 0600); e != nil {
			t.Fatal(e)
		}
	}
	paths := map[string][]string{}
	for _, game := range []string{"stardew", "minecraft", "rimworld"} {
		root := filepath.Join(t.TempDir(), game)
		if e := os.MkdirAll(root, 0700); e != nil {
			t.Fatal(e)
		}
		entries, _ := os.ReadDir(d)
		for _, f := range entries {
			if f.IsDir() {
				if err := os.CopyFS(filepath.Join(root, f.Name()), os.DirFS(filepath.Join(d, f.Name()))); err != nil {
					t.Fatal(err)
				}
			} else {
				if err := os.WriteFile(filepath.Join(root, f.Name()), []byte("data"), 0600); err != nil {
					t.Fatal(err)
				}
			}
		}
		paths[game] = []string{root, root}
	}
	if got := scanLocations(paths); len(got) != 4 || got[0].Game != "stardew" || got[3].Game != "minecraft" || got[1].Game != "rimworld" {
		t.Fatal(got)
	}
}
