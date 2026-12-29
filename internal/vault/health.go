package vault

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Individual format checks are bounded independently from the streaming hash
// of the whole save tree. "partial" must never be shown as in-game validation.
const maxInspect = 96 << 20
const maxInflated = 128 << 20

type Health struct {
	Status  string   `json:"status"`
	Format  string   `json:"format"`
	Code    string   `json:"code,omitempty"`
	File    string   `json:"file,omitempty"`
	Line    int      `json:"line,omitempty"`
	Field   string   `json:"field,omitempty"`
	Value   string   `json:"value,omitempty"`
	Method  string   `json:"method,omitempty"`
	Checks  []string `json:"checks,omitempty"`
	Regions int      `json:"regions,omitempty"`
}

func (h Health) publishable() bool          { return h.Status == "ok" || h.Status == "partial" }
func (h Health) failed(code string) Health  { h.Status = "bad"; h.Code = code; return h }
func (h Health) partial(code string) Health { h.Status = "partial"; h.Code = code; return h }
func (h Health) readError(e error) Health {
	switch Code(e) {
	case "missing", "empty":
		return h.failed(Code(e))
	case "limit":
		return h.partial("limit")
	default:
		h.Status = "blocked"
		h.Code = Code(e)
		return h
	}
}
func (h Health) checked(keys ...string) Health { h.Checks = append(h.Checks, keys...); return h }

func readBounded(path string, cap int64) ([]byte, error) {
	st, e := os.Lstat(path)
	if e != nil {
		return nil, e
	}
	if !st.Mode().IsRegular() {
		return nil, fault("link")
	}
	if st.Size() > cap {
		return nil, fault("limit")
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	current, e := f.Stat()
	if e != nil || !same(st, current) {
		return nil, fault("changed")
	}
	b, e := io.ReadAll(io.LimitReader(f, cap+1))
	if e != nil {
		return nil, e
	}
	current, e = os.Lstat(path)
	if e != nil || !same(st, current) || int64(len(b)) != st.Size() {
		return nil, fault("changed")
	}
	return b, nil
}
func boundedInflate(r io.Reader) ([]byte, error) {
	data, e := io.ReadAll(io.LimitReader(r, maxInflated+1))
	if len(data) > maxInflated {
		return nil, fault("limit")
	}
	return data, e
}
func gunzip(data []byte) ([]byte, error) {
	r, e := gzip.NewReader(bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	defer r.Close()
	return boundedInflate(r)
}
func isGzip(b []byte) bool { return len(b) >= 2 && b[0] == 31 && b[1] == 139 }
func allZero(b []byte) bool {
	for _, v := range b {
		if v != 0 {
			return false
		}
	}
	return true
}

func mainPath(p Profile, base string) string {
	if p.Dir {
		return filepath.Join(base, p.Main)
	}
	return base
}
func diagnose(p Profile, base string) Health {
	h := Health{Status: "ok", Format: p.Game, File: p.Main}
	if p.Game == "minecraft" {
		h.Format = p.Format
	}
	main := mainPath(p, base)
	data, e := readBounded(main, maxInspect)
	if e != nil {
		return h.readError(e)
	}
	if len(data) == 0 {
		return h.failed("empty")
	}
	if allZero(data) {
		return h.failed("zeros")
	}
	h = h.checked("read")
	switch p.Game {
	case "openttd":
		return diagnoseTTD(data, h)
	case "other":
		if p.Format == ".sav" && (p.App() == "1536610" || ttdMagic(data)) {
			return diagnoseTTD(data, h)
		}
		return h.partial("unknown")
	case "stardew", "rimworld":
		compressed := p.Format == ".rws.gz"
		if compressed {
			decoded, er := gunzip(data)
			if Code(er) == "limit" {
				return h.partial("limit")
			}
			if er != nil {
				if _, ok := completeGzipTrailer(data); ok {
					h.Method = "gzip-tail"
					return h.failed("gzip-tail")
				}
				return h.failed("gzip")
			}
			h = h.checked("gzip")
			data = decoded
		}
		root := "SaveGame"
		if p.Game == "rimworld" {
			root = "savegame"
		}
		// Read the whole XML document exactly once, including its end tag.
		// A complete document followed by zeros permits padding removal.
		input := data
		if !compressed {
			input = bytes.TrimRight(input, "\x00")
		}
		a, h := inspectXML(input, root, h)
		if !h.publishable() {
			return h
		}
		if len(input) != len(data) {
			if h.Status == "ok" {
				h.Method = "padding"
			}
			h.Line = bytes.Count(input, []byte("\n")) + 1
			return h.failed("xml")
		}
		if p.Game == "rimworld" {
			if a["ticksGame"] == "" {
				return h.partial("fields")
			}
			ticks, err := strconv.ParseUint(a["ticksGame"], 10, 64)
			if err != nil {
				return h.failed("ticks")
			}
			h.Field = "ticks"
			h.Value = strconv.FormatUint(ticks, 10)
			return h.checked("ticks")
		}
		if id := a["uniqueIDForThisGame"]; id != "" && id != p.Name[strings.LastIndex(p.Name, "_")+1:] {
			return h.failed("identity")
		}
		h.File = "SaveGameInfo"
		info, e := readBounded(filepath.Join(base, h.File), maxInspect)
		if e != nil {
			return h.readError(e)
		}
		meta, parsed := inspectXML(info, "Farmer", h)
		if !parsed.publishable() {
			return parsed
		}
		if a["farmName"] != "" && meta["farmName"] != "" && a["farmName"] != meta["farmName"] {
			return h.failed("pair")
		}
		if a["UniqueMultiplayerID"] != "" && meta["UniqueMultiplayerID"] != "" && a["UniqueMultiplayerID"] != meta["UniqueMultiplayerID"] {
			return h.failed("pair")
		}
		h = h.checked("companion")
		h.File = p.Main
		day, e1 := strconv.Atoi(a["dayOfMonth"])
		year, e2 := strconv.Atoi(a["year"])
		if a["year"] == "" || a["dayOfMonth"] == "" || a["uniqueIDForThisGame"] == "" {
			return h.partial("fields")
		}
		if e1 != nil || e2 != nil || day < 1 || year < 1 {
			return h.failed("date")
		}
		h.Field = "farm"
		h.Value = strconv.Itoa(year) + "/" + a["currentSeason"] + "/" + strconv.Itoa(day)
		return h.checked("identity")
	case "minecraft":
		if p.Format == "bedrock" {
			if len(data) < 12 || binary.LittleEndian.Uint32(data[4:8]) != uint32(len(data)-8) {
				if _, ok := bedrockPayload(data); ok {
					h = inspectWorld(base, data, h)
					if h.Code == "bedrock" {
						h.Method = "bedrock-header"
						return h.failed("bedrock-header")
					}
					return h
				}
				return h.failed("length")
			}
			data = data[8:]
			h = h.checked("length")
		} else if isGzip(data) {
			compressed := data
			data, e = gunzip(data)
			if Code(e) == "limit" {
				return h.partial("limit")
			}
			if e != nil {
				if _, ok := completeGzipTrailer(compressed); ok {
					h.Method = "gzip-tail"
					return h.failed("gzip-tail")
				}
				return h.failed("gzip")
			}
			h = h.checked("gzip")
		}
		return inspectWorld(base, data, h)
	}
	return h.partial("unknown")
}

// Parse the entire document, including its end, with bounded nesting and
// no DTDs. Only a small allow-list of simple fields is retained for comparison.
func inspectXML(data []byte, root string, h Health) (map[string]string, Health) {
	fields := map[string]string{}
	dec := xml.NewDecoder(bytes.NewReader(bytes.TrimPrefix(data, []byte{239, 187, 191})))
	var stack []string
	seen := false
	for n := 0; ; n++ {
		if n > 6000000 || len(stack) > 384 {
			return nil, h.partial("limit")
		}
		tok, e := dec.Token()
		if e == io.EOF {
			break
		}
		if e != nil {
			var err *xml.SyntaxError
			if errors.As(e, &err) {
				h.Line = err.Line
			}
			if strings.Contains(e.Error(), "encoding") && strings.Contains(e.Error(), "CharsetReader") {
				return nil, h.partial("encoding")
			}
			return nil, h.failed("xml")
		}
		switch v := tok.(type) {
		case xml.Directive:
			return nil, h.failed("xml")
		case xml.StartElement:
			if len(stack) == 0 {
				if seen || v.Name.Local != root {
					return nil, h.failed("root")
				}
				seen = true
			}
			stack = append(stack, v.Name.Local)
		case xml.EndElement:
			if len(stack) == 0 {
				return nil, h.failed("xml")
			}
			stack = stack[:len(stack)-1]
		case xml.CharData:
			b := bytes.TrimSpace(v)
			if len(b) == 0 {
				continue
			}
			if len(stack) == 0 {
				return nil, h.failed("xml")
			}
			if len(b) > 128 || !utf8.Valid(b) {
				continue
			}
			key := stack[len(stack)-1]
			if _, exists := fields[key]; exists {
				continue
			}
			switch key {
			case "year", "currentSeason", "dayOfMonth", "uniqueIDForThisGame":
				if root == "SaveGame" && len(stack) == 2 {
					fields[key] = string(b)
				}
			case "UniqueMultiplayerID", "farmName":
				if root == "Farmer" && len(stack) == 2 || root == "SaveGame" && len(stack) == 3 && stack[1] == "player" {
					fields[key] = string(b)
				}
			case "ticksGame":
				if root == "savegame" && len(stack) >= 2 {
					fields[key] = string(b)
				}
			}
		}
	}
	if !seen || len(stack) != 0 {
		return nil, h.failed("xml")
	}
	return fields, h.checked("xml")
}
