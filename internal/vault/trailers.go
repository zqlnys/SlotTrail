package vault

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"encoding/binary"
	"github.com/ulikunitz/xz"
	"hash/crc32"
)

// A valid gzip header and a complete DEFLATE stream delimit the payload.
// Only missing CRC/size suffix bytes may be restored. A corrupt existing
// checksum is evidence of a different problem and must not be replaced.
func completeGzipTrailer(data []byte) ([]byte, bool) {
	in := bytes.NewReader(data)
	header, e := gzip.NewReader(in)
	if e != nil {
		return nil, false
	}
	defer header.Close()
	d := flate.NewReader(in)
	defer d.Close()
	plain, e := boundedInflate(d)
	if e != nil || in.Len() >= 8 {
		return nil, false
	}
	var footer [8]byte
	binary.LittleEndian.PutUint32(footer[:], crc32.ChecksumIEEE(plain))
	binary.LittleEndian.PutUint32(footer[4:], uint32(len(plain)))
	if !bytes.Equal(data[len(data)-in.Len():], footer[:in.Len()]) {
		return nil, false
	}
	fixed := append([]byte(nil), data...)
	return append(fixed, footer[in.Len():]...), true
}

// The XZ index has its own CRC. Locate a complete aligned index immediately
// before a partial footer, restore the documented footer, and then require
// the XZ reader to agree on *every* block, the index and flags. Never infer
// a missing index. Limit the search to small game-save indexes.
func completeXZTrailer(data []byte) ([]byte, bool) {
	if len(data) < 8+12+8 || string(data[:4]) != "OTTX" || binary.BigEndian.Uint16(data[4:6]) < 295 {
		return nil, false
	}
	stream := data[8:]
	if !bytes.HasPrefix(stream, []byte{0xfd, '7', 'z', 'X', 'Z', 0}) {
		return nil, false
	}
	for kept := len(stream) % 4; kept < 12; kept += 4 {
		end := len(stream) - kept
		for length := 8; length <= 1024 && length <= end-12; length += 4 {
			idx := stream[end-length : end]
			if idx[0] != 0 || crc32.ChecksumIEEE(idx[:length-4]) != binary.LittleEndian.Uint32(idx[length-4:]) {
				continue
			}
			var footer [12]byte
			binary.LittleEndian.PutUint32(footer[4:], uint32(length/4-1))
			copy(footer[8:10], stream[6:8])
			binary.LittleEndian.PutUint32(footer[:], crc32.ChecksumIEEE(footer[4:10]))
			copy(footer[10:], "YZ")
			if !bytes.Equal(stream[end:], footer[:kept]) {
				continue
			}
			result := append(append([]byte(nil), data...), footer[kept:]...)
			r, e := (xz.ReaderConfig{DictCap: 64 << 20, SingleStream: true}).NewReader(bytes.NewReader(result[8:]))
			if e != nil {
				return nil, false
			}
			body, e := boundedInflate(r)
			if e != nil {
				return nil, false
			}
			if _, ok, unsupported := checkChunks(body); !ok || unsupported {
				return nil, false
			}
			return result, true
		}
	}
	return nil, false
}
