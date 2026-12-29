package steam

import "syscall"

// Read only the client location for the current user. Never read login data.
func registryHome() string {
	var key syscall.Handle
	path, _ := syscall.UTF16PtrFromString(`Software\Valve\Steam`)
	if syscall.RegOpenKeyEx(syscall.HKEY_CURRENT_USER, path, 0, syscall.KEY_QUERY_VALUE, &key) != nil {
		return ""
	}
	defer syscall.RegCloseKey(key)
	field, _ := syscall.UTF16PtrFromString("SteamPath")
	var buf [8192]byte
	kind, n := uint32(0), uint32(len(buf))
	if syscall.RegQueryValueEx(key, field, nil, &kind, &buf[0], &n) != nil || kind != syscall.REG_SZ || n%2 != 0 || n > uint32(len(buf)) {
		return ""
	}
	out := make([]uint16, n/2)
	for i := range out {
		out[i] = uint16(buf[i*2]) | uint16(buf[i*2+1])<<8
	}
	return syscall.UTF16ToString(out)
}
