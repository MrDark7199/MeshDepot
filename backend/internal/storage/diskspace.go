package storage

import "syscall"

// DiskSpace is what the volume holding path has left and has in total, 0 and 0
// when it cannot be asked.
func DiskSpace(path string) (free, total int64) {
	var stat syscall.Statfs_t
	if failure := syscall.Statfs(path, &stat); failure != nil {
		return 0, 0
	}
	return int64(stat.Bavail) * int64(stat.Bsize), int64(stat.Blocks) * int64(stat.Bsize)
}
