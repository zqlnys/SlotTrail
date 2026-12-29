package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
)

func localLibraryBase() (string, error) {
	// Large save backups should stay out of roaming Windows profiles.
	if runtime.GOOS == "windows" {
		if d := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(d) {
			return d, nil
		}
	}
	return os.UserConfigDir()
}

func spawn(program string, args ...string) error {
	cmd := exec.Command(program, args...)
	if e := cmd.Start(); e != nil {
		return e
	}
	go cmd.Wait()
	return nil
}
func openItem(item string) error {
	switch runtime.GOOS {
	case "windows":
		return spawn("rundll32.exe", "url.dll,FileProtocolHandler", item)
	case "darwin":
		return spawn("open", item)
	default:
		return spawn("xdg-open", item)
	}
}

var steamID = regexp.MustCompile(`^[1-9][0-9]{0,9}$`)

func steamLink(game, id string) string {
	switch game {
	case "stardew":
		id = "413150"
	case "rimworld":
		id = "294100"
	case "openttd":
		id = "1536610"
	case "other":
	default:
		return ""
	}
	if !steamID.MatchString(id) {
		return ""
	}
	if _, e := strconv.ParseUint(id, 10, 32); e != nil {
		return ""
	}
	return "steam://rungameid/" + id
}

// No commands, executable paths or free-form URLs arrive from the web UI.
func launchGame(game, id string) error {
	if link := steamLink(game, id); link != "" {
		return openItem(link)
	}
	if game == "bedrock" && runtime.GOOS == "windows" {
		return openItem("minecraft://")
	}
	if game == "java" {
		switch runtime.GOOS {
		case "darwin":
			return spawn("open", "-a", "Minecraft")
		case "windows":
			for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles"} {
				path := filepath.Join(os.Getenv(env), "Minecraft Launcher", "MinecraftLauncher.exe")
				if filepath.IsAbs(path) {
					if st, e := os.Stat(path); e == nil && st.Mode().IsRegular() {
						return spawn(path)
					}
				}
			}
		default:
			return spawn("minecraft-launcher")
		}
	}
	return errors.New("launcher")
}
func pickPath(ctx context.Context, folder bool) (string, error) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		init := "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; "
		selector := "$p=New-Object System.Windows.Forms.OpenFileDialog; $p.CheckFileExists=$true; $p.Multiselect=$false; if($p.ShowDialog() -eq 'OK'){[Console]::Write($p.FileName)}"
		if folder {
			selector = "$p=New-Object System.Windows.Forms.FolderBrowserDialog; $p.ShowNewFolderButton=$false; if($p.ShowDialog() -eq 'OK'){[Console]::Write($p.SelectedPath)}"
		}
		cmd = exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-STA", "-Command", init+selector)
	case "darwin":
		script := "POSIX path of (choose file)"
		if folder {
			script = "POSIX path of (choose folder)"
		}
		cmd = exec.CommandContext(ctx, "/usr/bin/osascript", "-e", script)
	default:
		if _, e := exec.LookPath("zenity"); e == nil {
			args := []string{"--file-selection", "--title=SlotTrail"}
			if folder {
				args = append(args, "--directory")
			}
			cmd = exec.CommandContext(ctx, "zenity", args...)
		} else if _, e := exec.LookPath("kdialog"); e == nil {
			mode := "--getopenfilename"
			if folder {
				mode = "--getexistingdirectory"
			}
			cmd = exec.CommandContext(ctx, "kdialog", mode)
		} else {
			pick := "askopenfilename"
			if folder {
				pick = "askdirectory"
			}
			cmd = exec.CommandContext(ctx, "python3", "-I", "-c", "from tkinter import Tk,filedialog;root=Tk();root.withdraw();print(filedialog."+pick+"(title='SlotTrail'));root.destroy()")
		}
	}
	out, e := cmd.Output()
	if r, ok := e.(*exec.ExitError); ok && r.ExitCode() == 1 && runtime.GOOS != "windows" && len(r.Stderr) == 0 {
		return "", nil
	}
	if e != nil {
		return "", e
	}
	return strings.TrimRight(string(out), "\r\n"), nil
}
