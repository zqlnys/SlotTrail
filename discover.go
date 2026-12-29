package main

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"slottrail.local/desktop/internal/vault"
	"strings"
)

type found struct {
	Modified int64  `json:"modified,omitempty"`
	Path     string `json:"path"`
	Game     string `json:"game"`
}

// This user-triggered lookup checks only the direct children of known game save locations.
func discover() []found { return scanLocations(gameLocations()) }
func gameLocations() map[string][]string {
	paths := map[string][]string{}
	home, e := os.UserHomeDir()
	if e != nil {
		return paths
	}
	config, _ := os.UserConfigDir()
	paths["stardew"] = []string{filepath.Join(config, "StardewValley", "Saves"), filepath.Join(home, ".config", "StardewValley", "Saves")}
	paths["minecraft"] = []string{filepath.Join(home, ".minecraft", "saves")}
	paths["rimworld"] = []string{filepath.Join(home, ".config", "unity3d", "Ludeon Studios", "RimWorld by Ludeon Studios", "Saves")}
	paths["openttd"] = []string{filepath.Join(home, ".local", "share", "openttd", "save"), filepath.Join(home, "Documents", "OpenTTD", "save"), filepath.Join(config, "OpenTTD", "save")}
	if xdg := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(xdg) {
		paths["openttd"] = append(paths["openttd"], filepath.Join(xdg, "openttd", "save"))
	}
	switch runtime.GOOS {
	case "windows":
		paths["minecraft"] = append(paths["minecraft"], filepath.Join(config, ".minecraft", "saves"), filepath.Join(home, "AppData", "Local", "Packages", "Microsoft.MinecraftUWP_8wekyb3d8bbwe", "LocalState", "games", "com.mojang", "minecraftWorlds"))
		paths["rimworld"] = append(paths["rimworld"], filepath.Join(home, "AppData", "LocalLow", "Ludeon Studios", "RimWorld by Ludeon Studios", "Saves"))
	case "darwin":
		paths["minecraft"] = append(paths["minecraft"], filepath.Join(config, "minecraft", "saves"))
		paths["rimworld"] = append(paths["rimworld"], filepath.Join(config, "RimWorld", "Saves"))
	}
	return paths
}
func scanLocations(paths map[string][]string) []found {
	out := []found{}
	seen := map[string]bool{}
	for _, game := range []string{"stardew", "rimworld", "minecraft", "openttd", "steam"} {
		var group []found
		for _, dir := range paths[game] {
			if !filepath.IsAbs(dir) || seen[dir] {
				continue
			}
			seen[dir] = true
			source, e := os.Open(dir)
			if e != nil {
				continue
			}
			list, _ := source.ReadDir(4096)
			source.Close()
			for _, f := range list {
				if len(group) >= 300 {
					break
				}
				if strings.HasPrefix(f.Name(), ".") || f.Type()&os.ModeSymlink != 0 {
					continue
				}
				path := filepath.Join(dir, f.Name())
				low := strings.ToLower(f.Name())
				main := path
				kind := game
				switch game {
				case "rimworld":
					if !f.Type().IsRegular() || !strings.HasSuffix(low, ".rws") && !strings.HasSuffix(low, ".rws.gz") {
						continue
					}
				case "openttd":
					if !f.Type().IsRegular() || !strings.HasSuffix(low, ".sav") {
						continue
					}
				case "steam":
					if f.IsDir() {
						if _, err := os.Lstat(filepath.Join(path, "SaveGameInfo")); err != nil {
							continue
						}
						kind = "stardew"
						main = filepath.Join(path, f.Name())
					} else if !f.Type().IsRegular() || !vault.SaveName(f.Name()) {
						continue
					}
				default:
					if !f.IsDir() {
						continue
					}
					file := "level.dat"
					if game == "stardew" {
						file = f.Name()
					}
					main = filepath.Join(path, file)
					if _, err := os.Lstat(main); os.IsNotExist(err) {
						main += "_old"
					}
				}
				st, e := os.Lstat(main)
				if e != nil || !st.Mode().IsRegular() {
					continue
				}
				group = append(group, found{Path: path, Game: kind, Modified: st.ModTime().UnixMilli()})
			}
		}
		slices.SortFunc(group, func(a, b found) int {
			if a.Modified > b.Modified {
				return -1
			}
			if a.Modified < b.Modified {
				return 1
			}
			return strings.Compare(a.Path, b.Path)
		})
		out = append(out, group...)
	}
	return out
}
