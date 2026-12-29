package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type found struct {
	Path string `json:"path"`
	Game string `json:"game"`
}

// This user-triggered lookup checks only the direct children of known game save locations.
func discover() []found {
	paths := map[string][]string{}
	home, e := os.UserHomeDir()
	if e != nil {
		return []found{}
	}
	config, _ := os.UserConfigDir()
	paths["stardew"] = []string{filepath.Join(config, "StardewValley", "Saves"), filepath.Join(home, ".config", "StardewValley", "Saves")}
	paths["minecraft"] = []string{filepath.Join(home, ".minecraft", "saves")}
	paths["rimworld"] = []string{filepath.Join(home, ".config", "unity3d", "Ludeon Studios", "RimWorld by Ludeon Studios", "Saves")}
	switch runtime.GOOS {
	case "windows":
		paths["minecraft"] = append(paths["minecraft"], filepath.Join(config, ".minecraft", "saves"), filepath.Join(home, "AppData", "Local", "Packages", "Microsoft.MinecraftUWP_8wekyb3d8bbwe", "LocalState", "games", "com.mojang", "minecraftWorlds"))
		paths["rimworld"] = append(paths["rimworld"], filepath.Join(home, "AppData", "LocalLow", "Ludeon Studios", "RimWorld by Ludeon Studios", "Saves"))
	case "darwin":
		paths["minecraft"] = append(paths["minecraft"], filepath.Join(config, "minecraft", "saves"))
		paths["rimworld"] = append(paths["rimworld"], filepath.Join(config, "RimWorld", "Saves"))
	}
	return scanLocations(paths)
}
func scanLocations(paths map[string][]string) []found {
	out := []found{}
	seen := map[string]bool{}
	for _, game := range []string{"stardew", "rimworld", "minecraft"} {
		for _, dir := range paths[game] {
			if !filepath.IsAbs(dir) || seen[dir] {
				continue
			}
			seen[dir] = true
			list, e := os.ReadDir(dir)
			if e != nil {
				continue
			}
			for _, f := range list {
				if strings.HasPrefix(f.Name(), ".") || f.Type()&os.ModeSymlink != 0 {
					continue
				}
				path := filepath.Join(dir, f.Name())
				low := strings.ToLower(f.Name())
				if game == "rimworld" {
					if !f.Type().IsRegular() || !strings.HasSuffix(low, ".rws") && !strings.HasSuffix(low, ".rws.gz") {
						continue
					}
				} else {
					if !f.IsDir() {
						continue
					}
					main := "level.dat"
					if game == "stardew" {
						main = f.Name()
					}
					if st, e := os.Lstat(filepath.Join(path, main)); e != nil || !st.Mode().IsRegular() {
						continue
					}
				}
				out = append(out, found{path, game})
				if len(out) >= 300 {
					return out
				}
			}
		}
	}
	return out
}
