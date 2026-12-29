package vault

import (
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// A bounded NBT walker consumes every field, including nested lists and
// arrays. It retains only the world clock and never instantiates a world.
type nbtWalker struct {
	b              []byte
	order          binary.ByteOrder
	budget         int
	hasData        bool
	hasLevelName   bool
	hasCurrentTick bool
	storage        uint32
	clock          string
}

func (n *nbtWalker) take(count int) []byte {
	if count < 0 || count > len(n.b) {
		return nil
	}
	part := n.b[:count]
	n.b = n.b[count:]
	return part
}
func (n *nbtWalker) number() int {
	p := n.take(4)
	if p == nil {
		return -1
	}
	return int(int32(n.order.Uint32(p)))
}
func (n *nbtWalker) str() ([]byte, bool) {
	p := n.take(2)
	if p == nil {
		return nil, false
	}
	data := n.take(int(n.order.Uint16(p)))
	return data, data != nil
}
func (n *nbtWalker) walk(kind byte, depth int) bool {
	n.budget--
	if n.budget < 0 || depth > 128 {
		return false
	}
	width := [13]int{0, 1, 2, 4, 8, 4, 8}
	if kind > 0 && kind < 7 {
		return n.take(width[kind]) != nil
	}
	switch kind {
	case 7, 11, 12:
		k := n.number()
		size := 1
		if kind == 11 {
			size = 4
		} else if kind == 12 {
			size = 8
		}
		return k >= 0 && k <= len(n.b)/size && n.take(size*k) != nil
	case 8:
		_, ok := n.str()
		return ok
	case 9:
		tag := n.take(1)
		if tag == nil {
			return false
		}
		k := n.number()
		if k < 0 || k > n.budget || tag[0] > 12 || tag[0] == 0 && k != 0 {
			return false
		}
		for range k {
			if !n.walk(tag[0], depth+1) {
				return false
			}
		}
		return true
	case 10:
		for {
			tag := n.take(1)
			if tag == nil {
				return false
			}
			if tag[0] == 0 {
				return true
			}
			name, ok := n.str()
			if !ok {
				return false
			}
			if depth == 0 && tag[0] == 10 && string(name) == "Data" {
				n.hasData = true
			}
			if depth == 0 && n.order == binary.LittleEndian {
				if tag[0] == 8 && string(name) == "LevelName" {
					n.hasLevelName = true
				}
				if tag[0] == 4 && string(name) == "currentTick" {
					n.hasCurrentTick = true
				}
				if tag[0] == 3 && string(name) == "StorageVersion" && len(n.b) >= 4 {
					n.storage = n.order.Uint32(n.b[:4])
				}
			}
			if tag[0] == 4 && len(n.b) >= 8 && (string(name) == "Time" || string(name) == "currentTick") && depth <= 1 {
				n.clock = strconv.FormatInt(int64(n.order.Uint64(n.b)), 10)
			}
			if !n.walk(tag[0], depth+1) {
				return false
			}
		}
	}
	return false
}
func inspectWorld(base string, data []byte, h Health) Health {
	n := nbtWalker{b: data, order: binary.BigEndian, budget: 2000000}
	if h.Format == "bedrock" {
		n.order = binary.LittleEndian
	}
	tag := n.take(1)
	_, ok := n.str()
	if tag == nil || tag[0] != 10 || !ok || !n.walk(10, 0) || len(n.b) != 0 {
		if n.budget < 0 {
			return h.partial("limit")
		}
		return h.failed("nbt")
	}
	h = h.checked("nbt")
	if n.clock != "" {
		h.Field = "world"
		h.Value = n.clock
	}
	if h.Format == "bedrock" {
		if !directory(filepath.Join(base, "db")) {
			return h.failed("database")
		}
		h.File = "db/CURRENT"
		cur, e := readBounded(filepath.Join(base, "db", "CURRENT"), 4096)
		if e != nil {
			return h.readError(e)
		}
		manifest := strings.TrimSpace(string(cur))
		if unsafeName(manifest) || !strings.HasPrefix(manifest, "MANIFEST-") {
			return h.failed("database")
		}
		st, e := os.Lstat(filepath.Join(base, "db", manifest))
		if e != nil || !st.Mode().IsRegular() || st.Size() == 0 {
			return h.failed("database")
		}
		h.File = "level.dat"
		return h.checked("db").partial("bedrock")
	}
	if !directory(filepath.Join(base, "region")) && !directory(filepath.Join(base, "data")) {
		return h.failed("region")
	}
	if !n.hasData {
		return h.failed("nbt-data")
	}
	// The file walk for snapshotting already rejects symlinks. Check them
	// again in case a game changed a region while the report was requested.
	var limited bool
	count := 0
	e := filepath.WalkDir(base, func(path string, d os.DirEntry, e error) error {
		if e != nil {
			return e
		}
		count++
		if count > MaxFiles {
			return fault("limit")
		}
		if d.Type()&os.ModeSymlink != 0 {
			return fault("link")
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".mca") {
			return nil
		}
		if h.Regions >= 4096 {
			limited = true
			return filepath.SkipAll
		}
		rel, _ := filepath.Rel(base, path)
		h.File = filepath.ToSlash(rel)
		if !validRegion(path) {
			return fault("region")
		}
		h.Regions++
		return nil
	})
	if Code(e) == "region" {
		return h.failed("region")
	}
	if e != nil {
		return h.readError(e)
	}
	h.File = "level.dat"
	if limited {
		return h.partial("limit")
	}
	if h.Regions > 0 {
		h = h.checked("region")
	}
	return h
}
func validRegion(path string) bool {
	st, e := os.Lstat(path)
	if e != nil || !st.Mode().IsRegular() || st.Size() < 8192 || st.Size()%4096 != 0 {
		return false
	}
	f, e := os.Open(path)
	if e != nil {
		return false
	}
	defer f.Close()
	var table [4096]byte
	if _, e = io.ReadFull(f, table[:]); e != nil {
		return false
	}
	claimed := map[uint32]bool{}
	for i := 0; i < len(table); i += 4 {
		raw := binary.BigEndian.Uint32(table[i:])
		if raw == 0 {
			continue
		}
		pos, num := raw>>8, raw&255
		if pos < 2 || num == 0 || int64(pos+num) > st.Size()/4096 {
			return false
		}
		for s := pos; s < pos+num; s++ {
			if claimed[s] {
				return false
			}
			claimed[s] = true
		}
		var head [5]byte
		if _, e = f.ReadAt(head[:], int64(pos)*4096); e != nil {
			return false
		}
		length := binary.BigEndian.Uint32(head[:4])
		if length < 1 || length > num*4096-4 || head[4]&127 == 0 {
			return false
		}
	}
	return true
}

// Some tools export the payload without Bedrock's eight-byte envelope.
// Recreate it only for a full little-endian compound declaring its own
// storage version, world name and clock. Never replace a conflicting prefix.
func bedrockPayload(data []byte) (uint32, bool) {
	if len(data) < 12 || data[0] != 10 || data[1] != 0 || data[2] != 0 {
		return 0, false
	}
	n := nbtWalker{b: data[3:], order: binary.LittleEndian, budget: 2000000}
	if !n.walk(10, 0) || len(n.b) > 0 || !n.hasLevelName || !n.hasCurrentTick || n.storage == 0 || n.storage > 64 {
		return 0, false
	}
	return n.storage, true
}
func wrapBedrock(data []byte) []byte {
	version, ok := bedrockPayload(data)
	if !ok {
		return nil
	}
	out := make([]byte, 8, len(data)+8)
	binary.LittleEndian.PutUint32(out, version)
	binary.LittleEndian.PutUint32(out[4:], uint32(len(data)))
	return append(out, data...)
}
