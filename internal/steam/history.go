package steam

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

type History struct {
	App        string `json:"appID"`
	Account    string `json:"account,omitempty"`
	Root       string `json:"root"`
	Cache      string `json:"cache,omitempty"`
	CacheIssue string `json:"cacheIssue,omitempty"`
	Log        string `json:"log,omitempty"`
	LogIssue   string `json:"logIssue,omitempty"`
	Limited    bool   `json:"limited,omitempty"`
}

func issue(e error) string {
	if os.IsNotExist(e) {
		return "missing"
	}
	if errors.Is(e, ErrLimit) {
		return "limit"
	}
	return "unreadable"
}

var appLine = regexp.MustCompile(`(?i)^\[[0-9:. T-]{19,32}\]\s*\[AppID\s*:?\s*(\d{1,10})\]`)

// Remote cache metadata is account-specific. The client's log is per
// machine, so the UI must label those events as app-wide rather than as
// receipts for the selected account.
func Read(input, id, account string) (History, error) {
	result := History{App: id}
	if !Number(id) || account != "" && !Number(account) {
		return result, ErrAccount
	}
	root, e := client(input)
	if e != nil {
		return result, e
	}
	result.Root = root
	accounts, more := listing(filepath.Join(root, "userdata"), 256)
	var matching []string
	for _, entry := range accounts {
		if entry.IsDir() && Number(entry.Name()) && dirAt(root, "userdata", entry.Name(), id) {
			matching = append(matching, entry.Name())
		}
	}
	if account == "" && (more || len(matching) > 1) {
		return result, ErrAccount
	}
	if account == "" && len(matching) == 1 {
		account = matching[0]
	}
	if account != "" && !slices.Contains(matching, account) {
		return result, ErrAccount
	}
	result.Account = account
	if account != "" {
		data, _, err := read(root, 4<<20, false, "userdata", account, id, "remotecache.vdf")
		if err != nil {
			result.CacheIssue = issue(err)
		} else if !utf8.Valid(data) || len(data) == 0 {
			result.CacheIssue = "invalid"
		} else {
			result.Cache = string(data)
		}
	} else {
		result.CacheIssue = "missing"
	}
	log, short, err := read(root, 8<<20, true, "logs", "cloud_log.txt")
	result.Limited = short
	if err != nil {
		result.LogIssue = issue(err)
		return result, nil
	}
	var lines [][]byte
	for line := range bytes.SplitSeq(log, []byte("\n")) {
		if len(line) > 8192 {
			result.Limited = true
			continue
		}
		line = bytes.TrimSpace(bytes.TrimPrefix(line, []byte{239, 187, 191}))
		m := appLine.FindSubmatch(line)
		if m != nil && string(m[1]) == id {
			lines = append(lines, line)
		}
	}
	if len(lines) > 30000 {
		result.Limited = true
		lines = lines[len(lines)-30000:]
	}
	result.Log = strings.ToValidUTF8(string(bytes.Join(lines, []byte("\n"))), "�")
	return result, nil
}

// Identify the account and app encoded in a userdata path. Never let that
// save be paired with another user's cache, even with a manually typed ID.
func Userdata(path string) (string, string, string) {
	for parent := filepath.Dir(path); parent != filepath.Dir(parent); parent = filepath.Dir(parent) {
		if !strings.EqualFold(filepath.Base(parent), "remote") {
			continue
		}
		game := filepath.Dir(parent)
		user := filepath.Dir(game)
		base := filepath.Dir(user)
		if !strings.EqualFold(filepath.Base(base), "userdata") {
			continue
		}
		if Number(filepath.Base(game)) && Number(filepath.Base(user)) {
			return filepath.Dir(base), filepath.Base(user), filepath.Base(game)
		}
	}
	return "", "", ""
}
