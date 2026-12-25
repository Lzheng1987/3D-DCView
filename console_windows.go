//go:build windows

package main

import "syscall"

var (
	kernel32               = syscall.NewLazyDLL("kernel32.dll")
	procSetConsoleOutputCP = kernel32.NewProc("SetConsoleOutputCP")
	procSetConsoleCP       = kernel32.NewProc("SetConsoleCP")
)

// setupConsole 把控制台代码页切到 UTF-8。
// 否则在中文 Windows（代码页 936）里，日志中的中文会显示成乱码，
// 而启动日志里的防火墙提示正是用户需要照着敲的内容。
func setupConsole() {
	procSetConsoleOutputCP.Call(65001)
	procSetConsoleCP.Call(65001)
}
