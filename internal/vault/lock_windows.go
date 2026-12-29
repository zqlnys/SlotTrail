//go:build windows

package vault

import (
	"os"
	"syscall"
	"unsafe"
)

func lockFile(f *os.File) error {
	var o syscall.Overlapped
	success, _, e := syscall.NewLazyDLL("kernel32.dll").NewProc("LockFileEx").Call(f.Fd(), 3, 0, 1, 0, uintptr(unsafe.Pointer(&o)))
	if success == 0 {
		return e
	}
	return nil
}
func syncDir(path string) {}
