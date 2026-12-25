// 数据中心可视化管理系统 —— 单文件内嵌服务
//
// 特性：
//   - 前端资源（HTML/JS/CSS/three.js）通过 go:embed 编译进 exe，零外部依赖、离线可用
//   - 内嵌 SQLite 数据库（modernc.org/sqlite，纯 Go 实现，CGO_ENABLED=0 即可编译）
//   - 默认监听 127.0.0.1:10009，加 -lan 可供局域网内手机/平板访问
//   - 增量写入 + rev 乐观锁 + 自动轮转备份，数据可回滚
//
// 构建：CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o DCView.exe .
package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

//go:embed all:web
var embeddedWeb embed.FS

type Server struct {
	store *Store
	port  int
	mcp   *mcpServer
}

// ---------------------------------------------------------------- HTTP 工具

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// ---------------------------------------------------------------- /api/state

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		ds, err := s.store.Load()
		if err != nil {
			fail(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, ds)

	case http.MethodPost:
		body, err := io.ReadAll(io.LimitReader(r.Body, 64<<20)) // 上限 64MB
		if err != nil {
			fail(w, http.StatusBadRequest, "读取请求体失败")
			return
		}
		if len(body) == 0 {
			fail(w, http.StatusBadRequest, "空请求体")
			return
		}
		in := newDataset()
		if err := json.Unmarshal(body, &in); err != nil {
			fail(w, http.StatusBadRequest, "JSON 解析失败: "+err.Error())
			return
		}
		in.normalize()

		// 乐观锁：客户端带上自己读到的 rev，若已被其他端改过就拒绝静默覆盖
		q := r.URL.Query()
		force := q.Get("force") == "1"
		if !force && q.Has("rev") {
			if clientRev, perr := strconv.ParseInt(q.Get("rev"), 10, 64); perr == nil {
				if cur, lerr := s.store.rev(); lerr == nil && cur != clientRev {
					payload := map[string]any{
						"error":   "conflict",
						"message": "数据已被其他窗口或设备修改",
						"rev":     cur,
					}
					if ds, lerr := s.store.Load(); lerr == nil {
						payload["counts"] = countsOf(ds)
					}
					writeJSON(w, http.StatusConflict, payload)
					return
				}
			}
		}

		res, err := s.store.Apply(in, force)
		if err != nil {
			if errors.Is(err, ErrMassDelete) {
				payload := map[string]any{
					"error":   "mass_delete",
					"message": strings.TrimPrefix(err.Error(), "mass_delete: "),
				}
				if cur, lerr := s.store.rev(); lerr == nil {
					payload["rev"] = cur
				}
				if ds, lerr := s.store.Load(); lerr == nil {
					payload["counts"] = countsOf(ds)
				}
				log.Printf("已拦截可疑的批量删除请求: %v", err)
				writeJSON(w, http.StatusConflict, payload)
				return
			}
			log.Printf("写入数据库失败: %v", err)
			fail(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"changed":  res.Changed,
			"rev":      res.Rev,
			"counts":   res.Counts,
			"savedAt":  res.SavedAt,
			"backuped": res.Backuped,
		})

	default:
		w.Header().Set("Allow", "GET, POST")
		fail(w, http.StatusMethodNotAllowed, "不支持的请求方法")
	}
}

// ---------------------------------------------------------------- /api/health

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	rev, _ := s.store.rev()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"port":    s.port,
		"db":      s.store.path,
		"backups": s.store.backupDir,
		"records": s.store.TotalRecords(),
		"counts":  s.store.Counts(),
		"rev":     rev,
		"time":    time.Now().Format(time.RFC3339),
	})
}

// ---------------------------------------------------------------- 备份接口

func (s *Server) handleBackups(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		list, err := s.store.ListBackups()
		if err != nil {
			fail(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"dir":     s.store.backupDir,
			"keep":    s.store.keep,
			"count":   len(list),
			"backups": list,
		})

	case http.MethodPost:
		info, err := s.store.CreateBackup()
		if err != nil {
			fail(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "backup": info})

	default:
		w.Header().Set("Allow", "GET, POST")
		fail(w, http.StatusMethodNotAllowed, "不支持的请求方法")
	}
}

func (s *Server) handleBackupRestore(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		fail(w, http.StatusMethodNotAllowed, "不支持的请求方法")
		return
	}
	name := r.URL.Query().Get("name")
	if name == "" {
		var body struct {
			Name string `json:"name"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body)
		name = body.Name
	}
	if name == "" {
		fail(w, http.StatusBadRequest, "缺少备份文件名")
		return
	}
	res, err := s.store.Restore(name)
	if err != nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	log.Printf("已从备份恢复: %s (改动 %d 行, rev=%d)", name, res.Changed, res.Rev)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"name":    name,
		"changed": res.Changed,
		"rev":     res.Rev,
		"counts":  res.Counts,
	})
}

func (s *Server) handleBackupDownload(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.backupFilePath(r.URL.Query().Get("name"))
	if err != nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	f, err := os.Open(p)
	if err != nil {
		fail(w, http.StatusNotFound, "备份不存在")
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filepath.Base(p)+`"`)
	http.ServeContent(w, r, filepath.Base(p), time.Now(), f)
}

// ---------------------------------------------------------------- /api/export

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	ds, err := s.store.Load()
	if err != nil {
		fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	body, err := json.MarshalIndent(ds, "", "  ")
	if err != nil {
		fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	name := "dcview_" + time.Now().Format("20060102_150405") + ".json"
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(body)
}

// ---------------------------------------------------------------- 静态资源

func (s *Server) staticHandler() http.Handler {
	sub, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		log.Fatalf("内嵌资源读取失败: %v", err)
	}
	fileServer := http.FileServerFS(sub)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if p == "/edit.html" || p == "/index.html" {
			p = "/"
		}
		if p != "/" && strings.HasSuffix(p, "/") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		r.URL.Path = p
		fileServer.ServeHTTP(w, r)
	})
}

// ---------------------------------------------------------------- 启动辅助

func defaultDBPath() string {
	exe, err := os.Executable()
	if err != nil {
		return filepath.Join("data", "dcview.db")
	}
	return filepath.Join(filepath.Dir(exe), "data", "dcview.db")
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	if err := cmd.Start(); err != nil {
		log.Printf("自动打开浏览器失败（请手动访问 %s）: %v", url, err)
	}
}

// ---------------------------------------------------------------- 局域网访问

// fwRuleName 是写入 Windows 防火墙的入站规则名，便于用户自行删除
const fwRuleName = "DCView LAN Access (TCP)"

// lanURLs 列出本机局域网地址，便于手机/平板访问
func lanURLs(port int) []string {
	urls := []string{}
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return urls
	}
	for _, a := range addrs {
		ipnet, ok := a.(*net.IPNet)
		if !ok || ipnet.IP.IsLoopback() || ipnet.IP.IsLinkLocalUnicast() {
			continue
		}
		if ip4 := ipnet.IP.To4(); ip4 != nil {
			urls = append(urls, fmt.Sprintf("http://%s:%d/", ip4.String(), port))
		}
	}
	return urls
}

// isLoopbackAddr 判断请求是否来自本机
func isLoopbackAddr(remoteAddr string) bool {
	h := remoteAddr
	if host, _, err := net.SplitHostPort(remoteAddr); err == nil {
		h = host
	}
	ip := net.ParseIP(strings.Trim(h, "[]"))
	return ip != nil && ip.IsLoopback()
}

// authMiddleware 访问令牌校验。
// 本机（127.0.0.1）免验，避免自己的浏览器也被挡；
// 局域网设备首次带 ?token=xxx 访问后写入 Cookie，之后自动携带。
func authMiddleware(next http.Handler, token string) http.Handler {
	if token == "" {
		return next
	}
	want := []byte(token)
	match := func(v string) bool {
		return len(v) == len(want) && subtle.ConstantTimeCompare([]byte(v), want) == 1
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isLoopbackAddr(r.RemoteAddr) {
			next.ServeHTTP(w, r)
			return
		}
		if q := r.URL.Query().Get("token"); q != "" && match(q) {
			http.SetCookie(w, &http.Cookie{
				Name:     "dcview_token",
				Value:    token,
				Path:     "/",
				MaxAge:   30 * 24 * 3600,
				HttpOnly: true,
				SameSite: http.SameSiteLaxMode,
			})
			// 验证通过后把地址栏里的令牌抹掉，避免被顺手转发出去
			u := *r.URL
			vals := u.Query()
			vals.Del("token")
			u.RawQuery = vals.Encode()
			http.Redirect(w, r, u.String(), http.StatusFound)
			return
		}
		if c, err := r.Cookie("dcview_token"); err == nil && match(c.Value) {
			next.ServeHTTP(w, r)
			return
		}
		if match(r.Header.Get("X-DCView-Token")) {
			next.ServeHTTP(w, r)
			return
		}
		log.Printf("拒绝未授权的访问: %s %s (%s)", r.Method, r.URL.Path, r.RemoteAddr)
		http.Error(w, "401 未授权：请在地址后加上 ?token=你的访问令牌", http.StatusUnauthorized)
	})
}

func generateToken() string {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(b)
}

// firewallRuleExists 检查入站放行规则是否已存在（netsh 查不到规则时退出码为 1）
func firewallRuleExists() bool {
	if runtime.GOOS != "windows" {
		return true
	}
	return exec.Command("netsh", "advfirewall", "firewall", "show", "rule",
		"name="+fwRuleName).Run() == nil
}

// ensureFirewallRule 幂等地放行入站 TCP 端口，避免「本机能开、手机连不上」。
// profile=any 是必要的：Windows 常把新网络判定为「公用」，只放行专用网络会失效。
func ensureFirewallRule(port int) (bool, string) {
	if runtime.GOOS != "windows" {
		return true, ""
	}
	if firewallRuleExists() {
		return true, ""
	}
	out, err := exec.Command("netsh", "advfirewall", "firewall", "add", "rule",
		"name="+fwRuleName, "dir=in", "action=allow", "protocol=TCP",
		"localport="+strconv.Itoa(port), "profile=any", "enable=yes").CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return false, msg
	}
	return true, ""
}

// ---------------------------------------------------------------- 运行配置持久化

// runConfig 记住上次的运行方式，这样双击 exe 也能保持局域网可访问，
// 不必每次都去命令行加参数。
type runConfig struct {
	Port  *int    `json:"port,omitempty"`
	Host  *string `json:"host,omitempty"`
	LAN   *bool   `json:"lan,omitempty"`
	Token *string `json:"token,omitempty"`
}

func configPath() string {
	if exe, err := os.Executable(); err == nil {
		return filepath.Join(filepath.Dir(exe), "dcview.json")
	}
	return "dcview.json"
}

func loadRunConfig() runConfig {
	var c runConfig
	if b, err := os.ReadFile(configPath()); err == nil {
		_ = json.Unmarshal(b, &c)
	}
	return c
}

func (c runConfig) save() error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(configPath(), append(b, '\n'), 0o644)
}

func main() {
	setupConsole() // 中文 Windows 下切到 UTF-8，否则日志中文乱码

	// 先读上次的运行配置：命令行上显式给出的参数仍然优先
	cfg := loadRunConfig()
	defPort, defHost, defLAN, defToken := 10009, "127.0.0.1", false, ""
	if cfg.Port != nil {
		defPort = *cfg.Port
	}
	if cfg.Host != nil {
		defHost = *cfg.Host
	}
	if cfg.LAN != nil {
		defLAN = *cfg.LAN
	}
	if cfg.Token != nil {
		defToken = *cfg.Token
	}

	port := flag.Int("port", defPort, "监听端口")
	dbPath := flag.String("db", "", "SQLite 数据库文件路径（默认 exe 同级 data/dcview.db）")
	host := flag.String("host", defHost, "监听地址；设为 0.0.0.0 可供局域网访问")
	lan := flag.Bool("lan", defLAN, "允许局域网内手机/平板访问（等价 -host 0.0.0.0；可用 -lan=false 关闭并记住）")
	token := flag.String("token", defToken, "局域网访问令牌；设为 auto 自动生成。留空则不校验")
	backupDir := flag.String("backup-dir", "", "备份目录（默认 数据库同级的 backups 目录）")
	backupKeep := flag.Int("backup-keep", 30, "保留的自动备份份数，0 表示关闭备份")
	backupEvery := flag.Duration("backup-interval", 5*time.Minute, "自动备份的最小时间间隔")
	autoOpen := flag.Bool("open", true, "启动后自动打开浏览器")
	enableMCP := flag.Bool("mcp", true, "开启内置 MCP 服务（POST /mcp），供支持 MCP 协议的客户端调用")
	mcpStdio := flag.Bool("mcp-stdio", false, "以 MCP stdio 模式运行（由客户端 spawn，本进程不再监听端口）")
	flag.Parse()

	if *dbPath == "" {
		*dbPath = defaultDBPath()
	}
	bkDir := *backupDir
	if *backupKeep <= 0 {
		bkDir = ""
	} else if bkDir == "" {
		bkDir = filepath.Join(filepath.Dir(*dbPath), "backups")
	}
	if *lan {
		*host = "0.0.0.0"
	}

	// MCP stdio 模式：客户端把本 exe 当子进程拉起，用 stdin/stdout 通信。
	// 这时不监听端口、不写运行配置，直接进协议循环（数据库仍由本进程独占打开）。
	if *mcpStdio {
		st, err := openStore(*dbPath, bkDir, *backupKeep, *backupEvery)
		if err != nil {
			log.Fatalf("打开数据库失败: %v", err)
		}
		runMCPStdio(st)
		_ = st.Close()
		return
	}
	if *token == "auto" {
		*token = generateToken()
		log.Printf("已自动生成访问令牌: %s", *token)
	}
	// 局域网可访问 = 绑定了通配地址（0.0.0.0 / 空 / ::）
	exposed := *host == "0.0.0.0" || *host == "" || *host == "::"

	// 记住本次运行方式，下次双击即沿用
	if err := (runConfig{Port: port, Host: host, LAN: lan, Token: token}).save(); err != nil {
		log.Printf("保存运行配置失败（不影响使用）: %v", err)
	}

	addr := net.JoinHostPort(*host, strconv.Itoa(*port))
	url := "http://127.0.0.1:" + strconv.Itoa(*port) + "/"

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		if strings.Contains(err.Error(), "Only one usage") || strings.Contains(err.Error(), "in use") {
			log.Printf("端口 %d 已被占用，服务可能已在运行，直接打开 %s", *port, url)
			if *autoOpen {
				openBrowser(url)
			}
			return
		}
		log.Fatalf("监听 %s 失败: %v", addr, err)
	}

	st, err := openStore(*dbPath, bkDir, *backupKeep, *backupEvery)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}

	srv := &Server{store: st, port: *port}
	srv.mcp = newMCPServer(st, *port, *enableMCP)

	mux := http.NewServeMux()
	mux.HandleFunc("/api/state", srv.handleState)
	mux.HandleFunc("/api/health", srv.handleHealth)
	mux.HandleFunc("/api/export", srv.handleExport)
	mux.HandleFunc("/api/backups", srv.handleBackups)
	mux.HandleFunc("/api/backups/restore", srv.handleBackupRestore)
	mux.HandleFunc("/api/backups/download", srv.handleBackupDownload)
	mux.HandleFunc("/api/mcp/info", srv.mcp.handleInfo)
	mux.HandleFunc("/api/mcp/skill", srv.mcp.handleSkill)
	mux.HandleFunc("/mcp", srv.mcp.handleHTTP)
	mux.Handle("/", srv.staticHandler())

	httpSrv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 15 * time.Second,
	}

	rev, _ := st.rev()
	go func() {
		log.Printf("数据中心可视化管理系统已启动")
		log.Printf("  本机访问: %s", url)
		if exposed {
			addrs := lanURLs(*port)
			if len(addrs) == 0 {
				log.Printf("  局域网访问: 未检测到局域网地址（请确认已连上 WiFi / 网线）")
			}
			for _, u := range addrs {
				if *token != "" {
					u += "?token=" + *token
				}
				log.Printf("  局域网访问: %s", u)
			}
			if ok, msg := ensureFirewallRule(*port); !ok {
				log.Printf("  注意: 防火墙未放行，手机/其他电脑很可能连不上（%s）", msg)
				log.Printf("        以管理员身份运行一次以下命令即可放行（或直接双击 start-lan.bat）:")
				log.Printf("        netsh advfirewall firewall add rule name=\"%s\" dir=in action=allow protocol=TCP localport=%d profile=any",
					fwRuleName, *port)
			}
			if *token == "" {
				log.Printf("  注意: 未设置访问令牌，同一局域网内的任何人都能读写数据。")
				log.Printf("        建议加上 -token auto（自动生成令牌，按上面带 ?token= 的地址访问即可）")
			}
		}
		log.Printf("  数据库:   %s (rev=%d, 记录=%d)", st.path, rev, st.TotalRecords())
		if bkDir != "" {
			log.Printf("  备份目录: %s (保留 %d 份, 间隔 %s)", bkDir, *backupKeep, *backupEvery)
		} else {
			log.Printf("  自动备份: 已关闭")
		}
		if *enableMCP {
			log.Printf("  MCP 服务: http://127.0.0.1:%d/mcp （供 MCP 客户端调用，本机免令牌）", *port)
			log.Printf("            可读可写（写前自动备份）；内置 Skill 可在页面「MCP 服务」里编辑")
			log.Printf("            也可用 stdio 方式接入: %s -mcp-stdio", exePath())
		} else {
			log.Printf("  MCP 服务: 已关闭（加 -mcp 可开启）")
		}
		if st.TotalRecords() == 0 {
			if b, ok := st.LatestBackup(); ok {
				log.Printf("  提示: 当前数据库是空的，但存在备份 %s（%d 条记录）。", b.Name, b.Records)
				log.Printf("        可在页面的「备份」面板中一键恢复。")
			}
		}
		if *autoOpen {
			time.Sleep(300 * time.Millisecond)
			openBrowser(url)
		}
		if err := httpSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("服务异常退出: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop

	log.Println("正在关闭...")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(ctx)
	if err := st.Close(); err != nil { // 内含 WAL checkpoint，保证 .db 文件自身完整
		log.Printf("关闭数据库时出错: %v", err)
	}
	log.Println("已退出")
}
