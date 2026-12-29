// Package steam reads selected files from an installed Steam client. It never
// contacts the network, writes metadata or accepts an external launch command.
package steam

import (
	"bytes"
	"errors"
	"strings"
	"unicode/utf8"
)

var errVDF = errors.New("malformed Steam metadata")

// Steam uses quoted, nested KeyValues for its manifests. Only keys, values,
// braces and line comments are supported. Reject duplicate case-folded keys,
// unterminated strings and trailing garbage instead of guessing an app ID.
type value struct {
	text     string
	children map[string]value
}

func (v value) get(key string) string { return v.children[key].text }

type parser struct {
	data []byte
	left int
}

func (p *parser) skip() {
	for {
		p.data = bytes.TrimLeft(p.data, " \r\n\t")
		if !bytes.HasPrefix(p.data, []byte("//")) {
			return
		}
		if i := bytes.IndexByte(p.data, '\n'); i >= 0 {
			p.data = p.data[i+1:]
		} else {
			p.data = nil
			return
		}
	}
}
func (p *parser) quoted() (string, error) {
	p.skip()
	if len(p.data) < 2 || p.data[0] != '"' {
		return "", errVDF
	}
	p.data = p.data[1:]
	var b strings.Builder
	for len(p.data) > 0 && b.Len() < 8192 {
		ch := p.data[0]
		p.data = p.data[1:]
		switch ch {
		case '"':
			return b.String(), nil
		case '\x00', '\r', '\n':
			return "", errVDF
		case '\\':
			if len(p.data) > 0 && (p.data[0] == '\\' || p.data[0] == '"') {
				ch = p.data[0]
				p.data = p.data[1:]
			}
		}
		b.WriteByte(ch)
	}
	return "", errVDF
}
func (p *parser) read(depth int) (value, error) {
	var out value
	if depth > 20 {
		return out, errVDF
	}
	p.skip()
	if len(p.data) == 0 {
		return out, errVDF
	}
	if p.data[0] != '{' {
		v, e := p.quoted()
		out.text = v
		return out, e
	}
	p.data = p.data[1:]
	out.children = map[string]value{}
	for {
		p.skip()
		if len(p.data) == 0 {
			return out, errVDF
		}
		if p.data[0] == '}' {
			p.data = p.data[1:]
			return out, nil
		}
		p.left--
		if p.left < 0 {
			return out, errVDF
		}
		key, e := p.quoted()
		if e != nil || key == "" {
			return out, errVDF
		}
		key = strings.ToLower(key)
		if _, found := out.children[key]; found {
			return out, errVDF
		}
		child, e := p.read(depth + 1)
		if e != nil {
			return out, e
		}
		out.children[key] = child
	}
}
func parse(data []byte, root string) (value, error) {
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return value{}, errVDF
	}
	p := parser{bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf}), 90000}
	key, e := p.quoted()
	if e != nil || !strings.EqualFold(key, root) {
		return value{}, errVDF
	}
	v, e := p.read(1)
	p.skip()
	if e != nil || v.children == nil || len(p.data) != 0 {
		return value{}, errVDF
	}
	return v, nil
}
