package steam

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

type Game struct {
	ID        string   `json:"appID"`
	Name      string   `json:"name,omitempty"`
	Installed bool     `json:"installed"`
	Library   string   `json:"library,omitempty"`
	Accounts  []string `json:"accounts"`
	Updated   int64    `json:"updated,omitempty"`
}
type Catalog struct {
	Root      string   `json:"root"`
	Libraries []string `json:"libraries"`
	Games     []Game   `json:"games"`
	Skipped   int      `json:"skipped"`
	Limited   bool     `json:"limited,omitempty"`
}

func (s *Catalog) libraries() {
	s.Libraries = []string{s.Root}
	b, _, err := read(s.Root, 4<<20, false, "steamapps", "libraryfolders.vdf")
	if os.IsNotExist(err) {
		b, _, err = read(s.Root, 4<<20, false, "config", "libraryfolders.vdf")
	}
	if err != nil {
		if !os.IsNotExist(err) {
			s.Skipped++
		}
		return
	}
	folders, e := parse(b, "libraryfolders")
	if e != nil {
		s.Skipped++
		return
	}
	for index, v := range folders.children {
		if index != "0" && !Number(index) {
			continue
		}
		path := v.text
		if v.children != nil {
			path = v.get("path")
		}
		root := resolve(path)
		if root == "" || !dirAt(root, "steamapps") {
			s.Skipped++
			continue
		}
		if slices.Contains(s.Libraries, root) {
			continue
		}
		if len(s.Libraries) >= 32 {
			s.Limited = true
			break
		}
		s.Libraries = append(s.Libraries, root)
	}
	slices.Sort(s.Libraries[1:])
}

func title(raw string) string {
	raw = strings.TrimSpace(raw)
	for _, c := range raw {
		if unicode.IsControl(c) || unicode.Is(unicode.Cf, c) {
			return ""
		}
	}
	name := []rune(raw)
	if len(name) > 72 {
		name = name[:72]
	}
	return string(name)
}

// Scan is user-triggered. Ignore mismatched AppIDs and prefer the first
// installed copy when a drive still has a stale duplicate manifest.
func Scan(input string) (Catalog, error) {
	s := Catalog{Games: []Game{}}
	root, e := client(input)
	if e != nil {
		return s, e
	}
	s.Root = root
	s.libraries()
	byID := map[string]*Game{}
	get := func(id string) *Game {
		if byID[id] == nil {
			byID[id] = &Game{ID: id, Accounts: []string{}}
		}
		return byID[id]
	}
	total := 0
	for _, library := range s.Libraries {
		list, more := listing(filepath.Join(library, "steamapps"), 12000)
		if more {
			s.Limited = true
		}
		for _, f := range list {
			file := strings.ToLower(f.Name())
			if !f.Type().IsRegular() || !strings.HasPrefix(file, "appmanifest_") || !strings.HasSuffix(file, ".acf") {
				continue
			}
			id := strings.TrimSuffix(strings.TrimPrefix(file, "appmanifest_"), ".acf")
			if !Number(id) {
				continue
			}
			total++
			if total > 6000 {
				s.Limited = true
				break
			}
			data, _, err := read(library, 2<<20, false, "steamapps", f.Name())
			if err != nil {
				s.Skipped++
				continue
			}
			acf, err := parse(data, "AppState")
			if err != nil || acf.get("appid") != id {
				s.Skipped++
				continue
			}
			name := title(acf.get("name"))
			if name == "" {
				s.Skipped++
				continue
			}
			game := get(id)
			flags, _ := strconv.ParseUint(acf.get("stateflags"), 10, 32)
			folder := acf.get("installdir")
			active := flags&4 != 0 && folder != "" && folder != "." && dirAt(library, "steamapps", "common", folder)
			if game.Installed || game.Name != "" && !active {
				continue
			}
			game.Name = name
			game.Installed = active
			game.Library = library
			if stamp, err := strconv.ParseUint(acf.get("lastupdated"), 10, 36); err == nil {
				game.Updated = int64(stamp) * 1000
			}
		}
	}
	accounts, more := listing(filepath.Join(root, "userdata"), 256)
	s.Limited = s.Limited || more
	total = 0
	for _, account := range accounts {
		user := account.Name()
		if !account.IsDir() || !Number(user) {
			continue
		}
		local, more := listing(filepath.Join(root, "userdata", user), 10000)
		s.Limited = s.Limited || more
		for _, dir := range local {
			if !dir.IsDir() || !Number(dir.Name()) {
				continue
			}
			total++
			if total > 20000 {
				s.Limited = true
				break
			}
			game := get(dir.Name())
			game.Accounts = append(game.Accounts, user)
		}
		if total > 20000 {
			break
		}
	}
	for _, game := range byID {
		slices.Sort(game.Accounts)
		s.Games = append(s.Games, *game)
	}
	slices.SortFunc(s.Games, func(a, b Game) int {
		if a.Installed != b.Installed {
			if a.Installed {
				return -1
			}
			return 1
		}
		if a.Name == b.Name {
			return strings.Compare(a.ID, b.ID)
		}
		if a.Name == "" {
			return 1
		}
		if b.Name == "" {
			return -1
		}
		return strings.Compare(a.Name, b.Name)
	})
	return s, nil
}

// Only scan a selected game's remote and Proton save locations, never an
// installation tree. Paths are not opened as saves until the user chooses one.
func Locations(input, id, account string) (map[string][]string, error) {
	if !Number(id) || account != "" && !Number(account) {
		return nil, ErrAccount
	}
	paths := map[string][]string{}
	root, e := client(input)
	if e != nil {
		return nil, e
	}
	s := Catalog{Root: root}
	s.libraries()
	if account != "" {
		if !dirAt(root, "userdata", account, id) {
			return nil, ErrAccount
		}
		if dirAt(root, "userdata", account, id, "remote") {
			base := filepath.Join(root, "userdata", account, id, "remote")
			paths["steam"] = []string{base}
			ds, _ := listing(base, 256)
			for _, item := range ds {
				if !item.IsDir() || strings.HasPrefix(item.Name(), ".") {
					continue
				}
				paths["steam"] = append(paths["steam"], filepath.Join(base, item.Name()))
			}
		}
	}
	for _, library := range s.Libraries {
		prefix := []string{"steamapps", "compatdata", id, "pfx", "drive_c", "users", "steamuser"}
		var path []string
		var title string
		switch id {
		case "413150":
			title = "stardew"
			path = []string{"AppData", "Roaming", "StardewValley", "Saves"}
		case "294100":
			title = "rimworld"
			path = []string{"AppData", "LocalLow", "Ludeon Studios", "RimWorld by Ludeon Studios", "Saves"}
		case "1536610":
			title = "openttd"
			path = []string{"Documents", "OpenTTD", "save"}
		default:
			continue
		}
		sub := append(prefix, path...)
		if dirAt(library, sub...) {
			paths[title] = append(paths[title], filepath.Join(library, filepath.Join(sub...)))
		}
	}
	return paths, nil
}
