package steam

import (
	"net/url"
	"strconv"
	"strings"
	"unicode"
)

func Number(s string) bool {
	n, e := strconv.ParseUint(s, 10, 32)
	return e == nil && n != 0 && strconv.FormatUint(n, 10) == s
}

// Only a decimal AppID leaves this parser. The original user link is
// never opened. In particular, Steam launch arguments are not forwarded.
func AppID(raw string) string {
	raw = strings.TrimSpace(raw)
	if Number(raw) {
		return raw
	}
	if raw == "" || len(raw) > 2048 || strings.Contains(raw, "\\") || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return ""
	}
	u, e := url.Parse(raw)
	if e != nil || u.User != nil || u.Opaque != "" || u.Port() != "" || !strings.HasPrefix(u.Path, "/") {
		return ""
	}
	path := strings.Split(strings.TrimSuffix(u.Path[1:], "/"), "/")
	if len(path) == 0 {
		return ""
	}
	var id string
	switch strings.ToLower(u.Scheme) {
	case "https":
		switch strings.ToLower(u.Host) {
		case "store.steampowered.com", "steamcommunity.com", "www.steamcommunity.com":
		default:
			return ""
		}
		if len(path) < 2 || path[0] != "app" {
			return ""
		}
		id = path[1]
	case "steam":
		if u.RawQuery != "" || u.Fragment != "" || u.ForceQuery || u.RawPath != "" {
			return ""
		}
		switch strings.ToLower(u.Host) {
		case "rungameid", "run", "install":
			if len(path) != 1 {
				return ""
			}
			id = path[0]
		case "nav":
			if len(path) != 3 || path[0] != "games" || path[1] != "details" {
				return ""
			}
			id = path[2]
		}
	}
	if !Number(id) {
		return ""
	}
	return id
}
