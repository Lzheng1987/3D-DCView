//go:build !windows

package main

// setupConsole 在非 Windows 平台无需处理控制台代码页
func setupConsole() {}
