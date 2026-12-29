//go:build !windows

package vault

import (
	"os"
	"syscall"
)

func lockFile(f *os.File) error { return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) }
func syncDir(path string) {
	if f, e := os.Open(path); e == nil {
		_ = f.Sync()
		f.Close()
	}
}
