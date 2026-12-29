// SlotTrail desktop edition. The only listener is a random IPv4 loopback port.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"slottrail.local/desktop/internal/steam"
	"slottrail.local/desktop/internal/vault"
)

//go:embed index.html src/*.css src/*.js docs/GO-LICENSE.txt docs/XZ-LICENSE.txt
var assets embed.FS
var localFile = regexp.MustCompile(`<script src="(src/[\w.-]+\.js)"></script>|<link rel="stylesheet" href="(src/[\w.-]+\.css)"\s*/?>`)

func page() []byte {
	data, e := assets.ReadFile("index.html")
	if e != nil {
		panic(e)
	}
	data = bytes.Replace(data, []byte("connect-src 'none'"), []byte("connect-src 'self'; media-src 'self' blob:"), 1)
	data = bytes.Replace(data, []byte("<head>"), []byte(`<head><meta name="slot-desktop" content="local">`), 1)
	return localFile.ReplaceAllFunc(data, func(tag []byte) []byte {
		m := localFile.FindSubmatch(tag)
		name := string(m[1]) + string(m[2])
		raw, e := assets.ReadFile(name)
		if e != nil {
			panic(e)
		}
		if strings.HasSuffix(name, ".css") {
			return []byte("<style>\n" + string(raw) + "\n</style>")
		}
		attr := ""
		switch name {
		case "src/formats.js", "src/logs.js", "src/impact.js", "src/cache.js", "src/rescue.js", "src/core.js":
			attr = " data-reader"
		}
		return []byte("<script" + attr + ">\n" + string(raw) + "\n</script>")
	})
}

type server struct {
	host, secret string
	page         []byte
	vault        *vault.Store
	launch       func(string, string) error
	choose       func(context.Context, bool) (string, error)
	picker       chan struct{}
}
type payload struct {
	vault.Request
	Directory bool   `json:"directory"`
	AppID     string `json:"appID"`
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Frame-Options", "DENY")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), display-capture=(self)")
	if r.Host != s.host || r.URL.RawQuery != "" || r.URL.RawPath != "" {
		http.NotFound(w, r)
		return
	}
	if r.URL.Path == "/" && r.Method == http.MethodGet {
		h.Set("Content-Type", "text/html; charset=utf-8")
		w.Write(s.page)
		return
	}
	if r.Method != http.MethodPost || !strings.HasPrefix(r.URL.Path, "/local/") || r.Header.Get("Origin") != "http://"+s.host || r.Header.Get("Content-Type") != "application/json" || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-SlotTrail")), []byte(s.secret)) != 1 {
		http.Error(w, "Access denied", http.StatusForbidden)
		return
	}
	h.Set("Content-Type", "application/json; charset=utf-8")
	fail := func(code string) {
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(map[string]string{"error": code})
	}
	var q payload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF {
		fail("request")
		return
	}
	var data any
	var err error
	op := strings.TrimPrefix(r.URL.Path, "/local/")
	switch op {
	case "file":
		var raw []byte
		raw, err = s.vault.ReadMain(q.Revision, q.ID)
		if err == nil {
			h.Set("Content-Type", "application/octet-stream")
			w.Write(raw)
			return
		}
	case "inspect":
		data, err = s.vault.Check(q.Revision, q.ID)
	case "changes":
		data = s.vault.Changes()
	case "discover":
		data = discover()
	case "choose":
		select {
		case s.picker <- struct{}{}:
			defer func() { <-s.picker }()
		default:
			fail("busy")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()
		v, e := s.choose(ctx, q.Directory)
		if e != nil {
			fail("picker")
			return
		}
		data = map[string]string{"path": v}
	case "steamScan":
		data, err = steam.Scan(q.Path)
	case "steamSaves":
		b := q.Binding
		app := steam.AppID(b.ID)
		if app == "" {
			fail("appid")
			return
		}
		var paths map[string][]string
		paths, err = steam.Locations(b.Root, app, b.Account)
		if err == nil {
			// Also check the native location for this game, even when installed through Steam.
			for kind, id := range map[string]string{"stardew": "413150", "rimworld": "294100", "openttd": "1536610"} {
				if app == id {
					paths[kind] = append(paths[kind], gameLocations()[kind]...)
				}
			}
			data = scanLocations(paths)
		}
	case "steamRead":
		var p vault.Profile
		p, err = s.vault.Active(q.Revision)
		if err != nil {
			break
		}
		if p.App() == "" {
			fail("appid")
			return
		}
		var history steam.History
		history, err = steam.Read(p.Binding.Root, p.App(), p.Binding.Account)
		if err == nil {
			file, e := p.SteamFile()
			data = map[string]any{"history": history, "file": file, "fileIssue": vault.Code(e)}
		}
	case "steamPage", "saveFolder", "playGame":
		if !q.Confirmed {
			fail("confirm")
			return
		}
		var p vault.Profile
		p, err = s.vault.GameAction(q.Revision, q.Expected, op == "playGame")
		if err != nil {
			break
		}
		switch op {
		case "saveFolder":
			err = openItem(p.SaveFolder())
		case "steamPage":
			if !steam.Number(p.App()) {
				fail("appid")
				return
			}
			err = openItem("steam://nav/games/details/" + p.App())
		case "playGame":
			err = s.launch(p.Launcher(), p.App())
		}
		if err != nil {
			fail("launcher")
			return
		}
		data = map[string]bool{"sent": true}
	case "launch":
		if !q.Confirmed {
			fail("confirm")
			return
		}
		var game string
		game, err = s.vault.TrialGame(q.Revision, q.ID)
		if err != nil {
			break
		}
		p, e := s.vault.Active(q.Revision)
		if e != nil {
			err = e
			break
		}
		id := p.App()
		if id == "" && game == "other" {
			id = steam.AppID(q.AppID)
			if id == "" {
				fail("appid")
				return
			}
		}
		if s.launch(game, id) != nil {
			fail("launcher")
			return
		}
		data = map[string]bool{"sent": true}
	case "folder":
		if openItem(s.vault.Directory()) != nil {
			fail("open")
			return
		}
		data = map[string]bool{"sent": true}
	case "export":
		name, e := s.vault.Export(q.Revision, q.ID, w)
		if e != nil {
			if name != "" {
				panic(http.ErrAbortHandler)
			}
			fail(vault.Code(e))
		}
		return
	default:
		data, err = s.vault.Do(op, q.Request)
	}
	if err == steam.ErrRoot {
		fail("steam-root")
		return
	}
	if err == steam.ErrAccount {
		fail("steam-account")
		return
	}
	if err != nil {
		fail(vault.Code(err))
		return
	}
	_ = json.NewEncoder(w).Encode(data)
}

func run() error {
	noOpen := flag.Bool("no-open", false, "show a private local URL without opening a browser")
	path := flag.String("library", "", "local archive directory")
	version := flag.Bool("version", false, "print version")
	notices := flag.Bool("notices", false, "show the Go runtime and XZ licenses")
	flag.Parse()
	if *version {
		fmt.Println("SlotTrail 0.4.0")
		return nil
	}
	if *notices {
		b, _ := assets.ReadFile("docs/GO-LICENSE.txt")
		xz, _ := assets.ReadFile("docs/XZ-LICENSE.txt")
		_, e := os.Stdout.Write(append(append(b, 10), xz...))
		return e
	}
	if *path == "" {
		dir, e := localLibraryBase()
		if e != nil {
			return e
		}
		*path = filepath.Join(dir, "SlotTrail", "Library")
	}
	st, e := vault.New(*path)
	if e != nil {
		return e
	}
	defer st.Close()
	ln, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		return e
	}
	app := &server{ln.Addr().String(), rand.Text(), page(), st, launchGame, pickPath, make(chan struct{}, 1)}
	url := "http://" + app.host + "/#session=" + app.secret
	fmt.Println("SlotTrail 0.4.0 · Ctrl+C to exit.\nLibrary →", st.Directory(), "\nPrivate local link (do not share)\n"+url)
	srv := &http.Server{Handler: app, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 16 << 10}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	done := make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		watch := time.NewTicker(4 * time.Second)
		defer watch.Stop()
		for {
			select {
			case <-ctx.Done():
				// Wait for an in-flight disk transaction. A hard interruption is recoverable from the journal.
				_ = srv.Shutdown(context.Background())
				return
			case <-watch.C:
				// Polling uses metadata only until the game stops changing its files.
				_ = st.Monitor()
			case <-t.C:
				if e := st.Sweep(); e != nil {
					fmt.Fprintln(os.Stderr, "Library check:", vault.Code(e))
				}
			}
		}
	}()
	if !*noOpen {
		_ = openItem(url)
	}
	if e = srv.Serve(ln); e != nil && !errors.Is(e, http.ErrServerClosed) {
		stop()
		<-done
		return e
	}
	stop()
	<-done
	return nil
}
func main() {
	if e := run(); e != nil {
		fmt.Fprintln(os.Stderr, "SlotTrail:", vault.Code(e))
		switch vault.Code(e) {
		case "library":
			fmt.Fprintln(os.Stderr, "Backup index missing or changed. Keep library.json and all objects intact. See the recovery guide.")
		case "locked":
			fmt.Fprintln(os.Stderr, "SlotTrail is already using this library. Open its original local link.")
		case "recovery":
			fmt.Fprintln(os.Stderr, "Recovery paused to protect changed files. Keep all .slottrail-* siblings and the library. See the recovery guide.")
		}
		os.Exit(1)
	}
}
