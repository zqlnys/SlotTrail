package vault

import (
	"bytes"
	"compress/flate"
	"compress/zlib"
	"encoding/binary"
	"hash/adler32"
	"io"
	"os"
	"strconv"

	"github.com/ulikunitz/xz"
)

func ttdMagic(b []byte) bool {
	if len(b) < 4 {
		return false
	}
	switch string(b[:4]) {
	case "OTTZ", "OTTX", "OTTN", "OTTD", "OTTS":
		return true
	}
	return false
}
func hasTTDHeader(path string) bool {
	if !regular(path) {
		return false
	}
	f, e := os.Open(path)
	if e != nil {
		return false
	}
	defer f.Close()
	var header [4]byte
	_, e = io.ReadFull(f, header[:])
	return e == nil && ttdMagic(header[:])
}
func diagnoseTTD(data []byte, h Health) Health {
	h.Format = "openttd"
	if len(data) < 12 || !ttdMagic(data) {
		return h.failed("header")
	}
	version := binary.BigEndian.Uint16(data[4:6])
	if version == 0 || version >= 32768 {
		return h.partial("version")
	}
	h = h.checked("header")
	var plain []byte
	var e error
	switch string(data[:4]) {
	case "OTTZ":
		var z io.ReadCloser
		in := bytes.NewReader(data[8:])
		z, e = zlib.NewReader(in)
		if e == nil {
			plain, e = boundedInflate(z)
			z.Close()
		}
		if Code(e) == "limit" {
			return h.partial("limit")
		}
		if e != nil {
			if _, ok := completeZlibTrailer(data); ok {
				h.Method = "zlib-tail"
				return h.failed("zlib-tail")
			}
			return h.failed("zlib")
		}
		if in.Len() != 0 {
			return h.failed("trailing")
		}
		h = h.checked("zlib")
	case "OTTX":
		r, err := (xz.ReaderConfig{DictCap: 64 << 20, SingleStream: true}).NewReader(bytes.NewReader(data[8:]))
		if err != nil {
			return h.failed("xz")
		}
		plain, e = boundedInflate(r)
		if Code(e) == "limit" {
			return h.partial("limit")
		}
		if e != nil {
			if _, ok := completeXZTrailer(data); ok {
				h.Method = "xz-tail"
				return h.failed("xz-tail")
			}
			return h.failed("xz")
		}
		h = h.checked("xz")
	case "OTTN":
		plain = data[8:]
	default:
		return h.partial("codec")
	}
	if version < 295 {
		return h.partial("version")
	}
	count, ok, unsupported := checkChunks(plain)
	if unsupported {
		return h.partial("version")
	}
	if !ok {
		return h.failed("chunks")
	}
	h.Field = "chunks"
	h.Value = strconv.Itoa(count)
	return h.checked("chunks")
}

// OpenTTD length prefixes use zero to four leading one bits. All records
// must fit in the decompressed body, including the four-byte end marker.
func gamma(data []byte) (uint64, int) {
	if len(data) == 0 {
		return 0, 0
	}
	b := data[0]
	n := 0
	for mask := byte(128); n < 4 && b&mask != 0; mask >>= 1 {
		n++
		b &^= mask
	}
	if n >= len(data) || n == 4 && b != 0 {
		return 0, 0
	}
	v := uint64(b)
	for _, c := range data[1 : n+1] {
		v = v<<8 | uint64(c)
	}
	return v, n + 1
}

func checkChunks(data []byte) (int, bool, bool) {
	chunks, records := 0, 0
	var maps, tiles, heights, date bool
	for len(data) >= 4 && chunks < 65536 {
		name := string(data[:4])
		data = data[4:]
		if name == "\x00\x00\x00\x00" {
			return chunks, len(data) == 0 && maps && tiles && heights && date, false
		}
		if len(data) < 1 {
			return chunks, false, false
		}
		for _, c := range []byte(name) {
			if c < 32 || c > 126 {
				return chunks, false, false
			}
		}
		mode := data[0]
		data = data[1:]
		if mode&15 == 0 {
			if len(data) < 3 {
				return chunks, false, false
			}
			size := int(mode>>4)<<24 | int(data[0])<<16 | int(data[1])<<8 | int(data[2])
			data = data[3:]
			if size > len(data) {
				return chunks, false, false
			}
			data = data[size:]
		} else {
			if mode > 4 {
				return chunks, false, true
			}
			for {
				n, k := gamma(data)
				if k == 0 {
					return chunks, false, false
				}
				data = data[k:]
				if n == 0 {
					break
				}
				records++
				if n-1 > uint64(len(data)) || records > 4000000 {
					return chunks, false, false
				}
				data = data[n-1:]
			}
		}
		chunks++
		switch name {
		case "MAPS":
			maps = true
		case "MAPT":
			tiles = true
		case "MAPH":
			heights = true
		case "DATE":
			date = true
		}
	}
	return chunks, false, false
}

// Repair only an absent or prefix-truncated zlib footer after a *complete*
// DEFLATE stream and an independently validated OpenTTD record sequence.
// A mismatching stored checksum or truncated body is never "fixed" this way.
func completeZlibTrailer(data []byte) ([]byte, bool) {
	if len(data) < 13 || string(data[:4]) != "OTTZ" || binary.BigEndian.Uint16(data[4:6]) < 295 {
		return nil, false
	}
	head := data[8:10]
	if head[0]&15 != 8 || head[0]>>4 > 7 || head[1]&32 != 0 || binary.BigEndian.Uint16(head)%31 != 0 {
		return nil, false
	}
	in := bytes.NewReader(data[10:])
	d := flate.NewReader(in)
	defer d.Close()
	plain, e := boundedInflate(d)
	if e != nil || in.Len() >= 4 {
		return nil, false
	}
	if _, ok, unsupported := checkChunks(plain); !ok || unsupported {
		return nil, false
	}
	var footer [4]byte
	binary.BigEndian.PutUint32(footer[:], adler32.Checksum(plain))
	if !bytes.Equal(data[len(data)-in.Len():], footer[:in.Len()]) {
		return nil, false
	}
	patched := append([]byte(nil), data...)
	return append(patched, footer[in.Len():]...), true
}
