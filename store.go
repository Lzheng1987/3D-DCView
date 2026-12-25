package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

// ErrMassDelete：一次写入会删掉库里大半数据，通常是客户端拿着过期/空数据造成的，需要显式确认
var ErrMassDelete = errors.New("mass_delete")

// Dataset 是整个系统的全量数据快照，与前端 dataManager.data 结构一一对应。
// 用 map[string]any 承载，保证前端新增字段时无需改动服务端。
type Dataset struct {
	Rooms       []map[string]any `json:"rooms"`
	Racks       []map[string]any `json:"racks"`
	Devices     []map[string]any `json:"devices"`
	Panels      []map[string]any `json:"panels"`
	Connections []map[string]any `json:"connections"`
	Version     string           `json:"version"`
	// Rev 是服务端版本号：每次真正产生改动时 +1，用于多端并发时的乐观锁。
	Rev int64 `json:"rev"`
}

func newDataset() Dataset {
	return Dataset{
		Rooms:       []map[string]any{},
		Racks:       []map[string]any{},
		Devices:     []map[string]any{},
		Panels:      []map[string]any{},
		Connections: []map[string]any{},
		Version:     "1.0",
	}
}

func (d *Dataset) slice(i int) *[]map[string]any {
	switch i {
	case 0:
		return &d.Rooms
	case 1:
		return &d.Racks
	case 2:
		return &d.Devices
	case 3:
		return &d.Panels
	default:
		return &d.Connections
	}
}

// 归一化：任何一项为 nil 时补成空切片，保证 JSON 输出是 [] 而不是 null
func (d *Dataset) normalize() {
	if d.Rooms == nil {
		d.Rooms = []map[string]any{}
	}
	if d.Racks == nil {
		d.Racks = []map[string]any{}
	}
	if d.Devices == nil {
		d.Devices = []map[string]any{}
	}
	if d.Panels == nil {
		d.Panels = []map[string]any{}
	}
	if d.Connections == nil {
		d.Connections = []map[string]any{}
	}
	if d.Version == "" {
		d.Version = "1.0"
	}
}

// ---------------------------------------------------------------- 表结构描述

type colKind int

const (
	colText colKind = iota
	colInt
)

type colSpec struct {
	name string
	kind colKind
	keys []string // 前端字段名候选（容错：字段更名也能落库）
}

type tableSpec struct {
	name string
	cols []colSpec
}

// 表定义：id / sort / data / updated_at 四列由代码统一处理，这里只声明业务索引列。
// data 列保存完整原始 JSON —— 前端新增字段无需改表结构，且不会丢字段。
var tables = []tableSpec{
	{"rooms", []colSpec{
		{"name", colText, []string{"name"}},
		{"location", colText, []string{"location"}},
		{"width", colInt, []string{"width"}},
		{"height", colInt, []string{"height"}},
		{"remark", colText, []string{"remark"}},
	}},
	{"racks", []colSpec{
		{"room_id", colText, []string{"roomId"}},
		{"code", colText, []string{"code", "name"}},
		{"coord_x", colInt, []string{"coordX", "x"}},
		{"coord_y", colInt, []string{"coordY", "y"}},
		{"u_count", colInt, []string{"uCount"}},
		{"direction", colText, []string{"direction"}},
	}},
	{"devices", []colSpec{
		{"room_id", colText, []string{"roomId"}},
		{"rack_id", colText, []string{"rackId"}},
		{"panel_id", colText, []string{"panelId"}},
		{"name", colText, []string{"name"}},
		{"category", colText, []string{"category"}},
		{"brand", colText, []string{"brand"}},
		{"model", colText, []string{"model"}},
		{"u_start", colInt, []string{"uStart"}},
		{"u_end", colInt, []string{"uEnd"}},
	}},
	{"panels", []colSpec{
		{"name", colText, []string{"name"}},
		{"u_size", colInt, []string{"uSize"}},
		{"remark", colText, []string{"remark"}},
	}},
	{"connections", []colSpec{
		{"local_room_id", colText, []string{"localRoomId"}},
		{"local_rack_id", colText, []string{"localRackId"}},
		{"local_device_id", colText, []string{"localDeviceId"}},
		{"local_interface", colText, []string{"localInterface"}},
		{"remote_room_id", colText, []string{"remoteRoomId"}},
		{"remote_rack_id", colText, []string{"remoteRackId"}},
		{"remote_device_id", colText, []string{"remoteDeviceId"}},
		{"remote_interface", colText, []string{"remoteInterface"}},
		{"conn_type", colText, []string{"type"}},
	}},
}

func (t tableSpec) columns() []string {
	names := make([]string, 0, len(t.cols)+4)
	names = append(names, "id")
	for _, c := range t.cols {
		names = append(names, c.name)
	}
	return append(names, "sort", "data", "updated_at")
}

func (t tableSpec) insertSQL() string {
	cols := t.columns()
	ph := make([]string, len(cols))
	for i := range ph {
		ph[i] = "?"
	}
	return fmt.Sprintf("INSERT INTO %s(%s) VALUES(%s)",
		t.name, strings.Join(cols, ","), strings.Join(ph, ","))
}

func (t tableSpec) updateSQL() string {
	sets := make([]string, 0, len(t.cols)+3)
	for _, c := range t.cols {
		sets = append(sets, c.name+"=?")
	}
	sets = append(sets, "sort=?", "data=?", "updated_at=?")
	return fmt.Sprintf("UPDATE %s SET %s WHERE id=?", t.name, strings.Join(sets, ","))
}

func (t tableSpec) values(m map[string]any, id string, sortIdx int, raw, now string) []any {
	args := make([]any, 0, len(t.cols)+4)
	args = append(args, id)
	for _, c := range t.cols {
		if c.kind == colInt {
			args = append(args, fieldInt(m, c.keys...))
		} else {
			args = append(args, fieldString(m, c.keys...))
		}
	}
	return append(args, sortIdx, raw, now)
}

func (t tableSpec) createSQL() string {
	defs := []string{"id TEXT PRIMARY KEY"}
	for _, c := range t.cols {
		typ := "TEXT"
		if c.kind == colInt {
			typ = "INTEGER"
		}
		defs = append(defs, c.name+" "+typ)
	}
	defs = append(defs,
		"sort INTEGER NOT NULL DEFAULT 0",
		"data TEXT NOT NULL",
		"updated_at TEXT NOT NULL")
	return fmt.Sprintf("CREATE TABLE IF NOT EXISTS %s (%s);", t.name, strings.Join(defs, ", "))
}

var schema = buildSchema()

func buildSchema() string {
	var b strings.Builder
	b.WriteString(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
	for _, t := range tables {
		b.WriteString("\n" + t.createSQL())
	}
	b.WriteString(`
CREATE INDEX IF NOT EXISTS idx_racks_room      ON racks(room_id);
CREATE INDEX IF NOT EXISTS idx_devices_room    ON devices(room_id);
CREATE INDEX IF NOT EXISTS idx_devices_rack    ON devices(rack_id);
CREATE INDEX IF NOT EXISTS idx_conn_local_dev  ON connections(local_device_id);
CREATE INDEX IF NOT EXISTS idx_conn_remote_dev ON connections(remote_device_id);
`)
	return b.String()
}

// ---------------------------------------------------------------- 取值容错

func fieldString(m map[string]any, keys ...string) sql.NullString {
	for _, k := range keys {
		v, ok := m[k]
		if !ok || v == nil {
			continue
		}
		switch t := v.(type) {
		case string:
			if t != "" {
				return sql.NullString{String: t, Valid: true}
			}
		case float64:
			return sql.NullString{String: strconv.FormatFloat(t, 'f', -1, 64), Valid: true}
		case bool:
			return sql.NullString{String: strconv.FormatBool(t), Valid: true}
		}
	}
	return sql.NullString{}
}

func fieldInt(m map[string]any, keys ...string) sql.NullInt64 {
	for _, k := range keys {
		v, ok := m[k]
		if !ok || v == nil {
			continue
		}
		switch t := v.(type) {
		case float64:
			return sql.NullInt64{Int64: int64(t), Valid: true}
		case int:
			return sql.NullInt64{Int64: int64(t), Valid: true}
		case string:
			if n, err := strconv.Atoi(strings.TrimSpace(t)); err == nil {
				return sql.NullInt64{Int64: int64(n), Valid: true}
			}
		}
	}
	return sql.NullInt64{}
}

func encode(item map[string]any) (string, error) {
	b, err := json.Marshal(item)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// ---------------------------------------------------------------- Store

type Store struct {
	db         *sql.DB
	path       string
	backupDir  string
	keep       int
	interval   time.Duration
	mu         sync.Mutex
	lastBackup time.Time
	newData    bool // 本次启动是否新建了数据库文件
}

func openStore(path, backupDir string, keep int, interval time.Duration) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("创建数据目录失败: %w", err)
	}
	if backupDir != "" {
		if err := os.MkdirAll(backupDir, 0o755); err != nil {
			return nil, fmt.Errorf("创建备份目录失败: %w", err)
		}
	}

	isNew := false
	if _, err := os.Stat(path); os.IsNotExist(err) {
		isNew = true
	}

	dsn := "file:" + filepath.ToSlash(path) +
		"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // SQLite 单写者，串行化最稳
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("初始化表结构失败: %w", err)
	}

	s := &Store{db: db, path: path, backupDir: backupDir, keep: keep, interval: interval, newData: isNew}
	if err := s.initMeta(); err != nil {
		db.Close()
		return nil, err
	}
	if bks, err := s.ListBackups(); err == nil && len(bks) > 0 {
		if ts, err := time.ParseInLocation("20060102_150405", bks[0].stamp, time.Local); err == nil {
			s.lastBackup = ts
		}
	}
	return s, nil
}

func (s *Store) initMeta() error {
	stmts := []string{
		`INSERT INTO meta(key,value) VALUES('version','1.0') ON CONFLICT(key) DO NOTHING`,
		`INSERT INTO meta(key,value) VALUES('rev','0') ON CONFLICT(key) DO NOTHING`,
		`INSERT INTO meta(key,value) VALUES('created_at','` + time.Now().Format(time.RFC3339) + `') ON CONFLICT(key) DO NOTHING`,
	}
	for _, q := range stmts {
		if _, err := s.db.Exec(q); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) Close() error {
	// 退出前把 WAL 合并回主库，保证 .db 文件自身就是完整的（便于直接拷贝备份）
	if _, err := s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return err
	}
	return s.db.Close()
}

func (s *Store) Checkpoint() {
	_, _ = s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
}

func (s *Store) rev() (int64, error) {
	var v string
	err := s.db.QueryRow("SELECT value FROM meta WHERE key='rev'").Scan(&v)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	n, _ := strconv.ParseInt(v, 10, 64)
	return n, nil
}

// ---------------------------------------------------------------- Skill 存取

// metaValue 读取 meta 表的单个键（不存在时返回空串）
func (s *Store) metaValue(key string) (string, error) {
	var v string
	err := s.db.QueryRow("SELECT value FROM meta WHERE key=?", key).Scan(&v)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return v, err
}

// metaSet 写入 meta 表的单个键。**不加锁** —— 加锁的调用方自己持有 s.mu。
func (s *Store) metaSet(key, val string) error {
	_, err := s.db.Exec(`INSERT INTO meta(key,value) VALUES(?,?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, val)
	return err
}

// GetSkill 返回当前生效的 Skill 文本。
// 第二个返回值表示「用户是否自定义过」：从未编辑过时返回内置默认值，此时为 false。
// Skill 属于接入配置而不是业务数据，所以存在 meta 表、**不参与 rev 与备份**，
// 免得改一段说明文字就把前端的乐观锁搅乱。
func (s *Store) GetSkill() (text string, custom bool, updatedAt string, err error) {
	raw, err := s.metaValue("skill")
	if err != nil {
		return defaultSkill, false, "", err
	}
	if strings.TrimSpace(raw) == "" {
		return defaultSkill, false, "", nil
	}
	updatedAt, _ = s.metaValue("skill_updated_at")
	return raw, true, updatedAt, nil
}

// SetSkill 保存 Skill 文本。传空串表示恢复内置默认值（删除自定义内容）。
func (s *Store) SetSkill(text string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.metaSet("skill", text); err != nil {
		return err
	}
	if strings.TrimSpace(text) == "" {
		return s.metaSet("skill_updated_at", "")
	}
	return s.metaSet("skill_updated_at", time.Now().Format(time.RFC3339))
}

// Load 读取全量数据快照
func (s *Store) Load() (Dataset, error) {
	ds := newDataset()
	for i, t := range tables {
		rows, err := s.db.Query("SELECT data FROM " + t.name + " ORDER BY sort, id")
		if err != nil {
			return ds, err
		}
		dst := ds.slice(i)
		for rows.Next() {
			var raw string
			if err := rows.Scan(&raw); err != nil {
				rows.Close()
				return ds, err
			}
			var item map[string]any
			if err := json.Unmarshal([]byte(raw), &item); err != nil {
				continue // 单条脏数据不影响整体
			}
			*dst = append(*dst, item)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return ds, err
		}
	}
	var ver string
	_ = s.db.QueryRow("SELECT value FROM meta WHERE key='version'").Scan(&ver)
	if ver != "" {
		ds.Version = ver
	}
	if r, err := s.rev(); err == nil {
		ds.Rev = r
	}
	ds.normalize()
	return ds, nil
}

type ApplyResult struct {
	Changed  int            `json:"changed"`
	Rev      int64          `json:"rev"`
	Counts   map[string]int `json:"counts"`
	SavedAt  string         `json:"savedAt"`
	Backuped bool           `json:"backuped"`
}

// Apply 增量写入：逐行比对，只 INSERT / UPDATE 真正变化的行，删除已消失的行。
// 相比"清空全表再插入"，写入量、WAL 膨胀和误删风险都小得多，updated_at 也有意义。
//
// 两道保护：
//  1. 写入前（若备份到期）先快照当前数据 —— 任何覆盖都可通过备份回退
//  2. 大批量删除拦截 —— 防止某个客户端拿着空数据/过期数据把库清空
func (s *Store) Apply(in Dataset, force bool) (ApplyResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	res := ApplyResult{Counts: map[string]int{}}
	in.normalize()

	// 写前备份：此时库里还是写入之前的数据，这才是真正有用的快照
	if s.backupDir != "" && s.keep > 0 && time.Since(s.lastBackup) >= s.interval {
		if s.TotalRecords() > 0 {
			if _, err := s.createBackupLocked(); err == nil {
				res.Backuped = true
			}
		}
	}

	tx, err := s.db.Begin()
	if err != nil {
		return res, err
	}
	defer tx.Rollback()

	// 预扫描：算出会被删除的行数，用于拦截批量删除
	existingIDs := make([]map[string]bool, len(tables))
	existingTotal, deletes := 0, 0
	for ti, t := range tables {
		ids := map[string]bool{}
		rows, err := tx.Query("SELECT id FROM " + t.name)
		if err != nil {
			return res, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return res, err
			}
			ids[id] = true
		}
		rows.Close()
		existingIDs[ti] = ids
		existingTotal += len(ids)

		incoming := make(map[string]bool, len(*in.slice(ti)))
		for _, m := range *in.slice(ti) {
			if id := fieldString(m, "id").String; id != "" {
				incoming[id] = true
			}
		}
		for id := range ids {
			if !incoming[id] {
				deletes++
			}
		}
	}
	if !force && deletes > 10 && deletes*2 > existingTotal {
		return res, fmt.Errorf("%w: 本次保存将删除 %d/%d 条记录", ErrMassDelete, deletes, existingTotal)
	}

	now := time.Now().Format(time.RFC3339)

	for ti, t := range tables {
		items := *in.slice(ti)
		res.Counts[t.name] = len(items)

		type rowState struct {
			data string
			sort int64
		}
		existing := map[string]rowState{}
		rows, err := tx.Query("SELECT id, data, sort FROM " + t.name)
		if err != nil {
			return res, err
		}
		for rows.Next() {
			var id, data string
			var sortIdx int64
			if err := rows.Scan(&id, &data, &sortIdx); err != nil {
				rows.Close()
				return res, err
			}
			existing[id] = rowState{data: data, sort: sortIdx}
		}
		rows.Close()

		insStmt, err := tx.Prepare(t.insertSQL())
		if err != nil {
			return res, err
		}
		updStmt, err := tx.Prepare(t.updateSQL())
		if err != nil {
			insStmt.Close()
			return res, err
		}

		seen := make(map[string]bool, len(items))
		for idx, m := range items {
			id := fieldString(m, "id").String
			if id == "" {
				id = generateID()
				m["id"] = id
			}
			if seen[id] {
				continue // 同一 id 重复出现，只保留第一条，避免主键冲突
			}
			seen[id] = true

			raw, err := encode(m)
			if err != nil {
				insStmt.Close()
				updStmt.Close()
				return res, err
			}
			old, ok := existing[id]
			if ok && old.data == raw && old.sort == int64(idx) {
				continue // 没有任何变化，跳过写操作
			}
			vals := t.values(m, id, idx, raw, now)
			if ok {
				args := append(vals[1:], id) // UPDATE 把 id 放到最后（WHERE 条件）
				if _, err := updStmt.Exec(args...); err != nil {
					insStmt.Close()
					updStmt.Close()
					return res, err
				}
			} else {
				if _, err := insStmt.Exec(vals...); err != nil {
					insStmt.Close()
					updStmt.Close()
					return res, err
				}
			}
			res.Changed++
		}
		insStmt.Close()
		updStmt.Close()

		for id := range existingIDs[ti] {
			if seen[id] {
				continue
			}
			if _, err := tx.Exec("DELETE FROM "+t.name+" WHERE id=?", id); err != nil {
				return res, err
			}
			res.Changed++
		}
	}

	if _, err := tx.Exec(`INSERT INTO meta(key,value) VALUES('version',?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`, in.Version); err != nil {
		return res, err
	}
	if res.Changed > 0 {
		if _, err := tx.Exec(`INSERT INTO meta(key,value) VALUES('rev','1')
			ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT)`); err != nil {
			return res, err
		}
	}
	if _, err := tx.Exec(`INSERT INTO meta(key,value) VALUES('saved_at',?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`, now); err != nil {
		return res, err
	}

	if err := tx.Commit(); err != nil {
		return res, err
	}

	if r, err := s.rev(); err == nil {
		res.Rev = r
	}
	res.SavedAt = now
	return res, nil
}

func (s *Store) Counts() map[string]int {
	out := map[string]int{}
	for _, t := range tables {
		var n int
		_ = s.db.QueryRow("SELECT COUNT(*) FROM " + t.name).Scan(&n)
		out[t.name] = n
	}
	return out
}

func generateID() string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "id_" + strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return "id_" + strconv.FormatInt(time.Now().UnixMilli(), 36) + "_" + hex.EncodeToString(b[:])
}

func (s *Store) TotalRecords() int {
	total := 0
	for _, n := range s.Counts() {
		total += n
	}
	return total
}

// ---------------------------------------------------------------- 备份

type BackupInfo struct {
	Name    string         `json:"name"`
	Size    int64          `json:"size"`
	SavedAt string         `json:"savedAt"`
	Rev     int64          `json:"rev"`
	Records int            `json:"records"`
	Counts  map[string]int `json:"counts"`
	stamp   string
}

type backupFile struct {
	App     string  `json:"app"`
	Rev     int64   `json:"rev"`
	SavedAt string  `json:"savedAt"`
	Data    Dataset `json:"data"`
}

var backupNameRe = regexp.MustCompile(`^dcview_\d{8}_\d{6}\.json$`)

func (s *Store) backupPath(stamp string) string {
	return filepath.Join(s.backupDir, "dcview_"+stamp+".json")
}

// CreateBackup 生成一份当前状态的快照备份
func (s *Store) CreateBackup() (BackupInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.createBackupLocked()
}

func (s *Store) createBackupLocked() (BackupInfo, error) {
	empty := BackupInfo{}
	if s.backupDir == "" || s.keep <= 0 {
		return empty, fmt.Errorf("备份未启用")
	}
	// 先做 checkpoint，确保读到的是完整状态
	s.Checkpoint()

	ds, err := s.Load()
	if err != nil {
		return empty, err
	}
	stamp := time.Now().Format("20060102_150405")
	payload := backupFile{
		App:     "dcview",
		Rev:     ds.Rev,
		SavedAt: time.Now().Format(time.RFC3339),
		Data:    ds,
	}
	body, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return empty, err
	}
	tmp := s.backupPath(stamp) + ".tmp"
	if err := os.WriteFile(tmp, body, 0o644); err != nil {
		return empty, err
	}
	final := s.backupPath(stamp)
	if err := os.Rename(tmp, final); err != nil {
		return empty, err
	}
	s.lastBackup = time.Now()
	s.rotateLocked()

	return BackupInfo{
		Name:    filepath.Base(final),
		Size:    int64(len(body)),
		SavedAt: payload.SavedAt,
		Rev:     ds.Rev,
		Records: countRecords(ds),
		Counts:  countsOf(ds),
		stamp:   stamp,
	}, nil
}

func (s *Store) rotateLocked() {
	entries, err := os.ReadDir(s.backupDir)
	if err != nil {
		return
	}
	names := []string{}
	for _, e := range entries {
		if !e.IsDir() && backupNameRe.MatchString(e.Name()) {
			names = append(names, e.Name())
		}
	}
	if len(names) <= s.keep {
		return
	}
	sort.Strings(names) // 文件名含时间戳，字典序即时间序
	for _, n := range names[:len(names)-s.keep] {
		_ = os.Remove(filepath.Join(s.backupDir, n))
	}
}

// ListBackups 按时间倒序返回备份列表
func (s *Store) ListBackups() ([]BackupInfo, error) {
	out := []BackupInfo{}
	if s.backupDir == "" {
		return out, nil
	}
	entries, err := os.ReadDir(s.backupDir)
	if err != nil {
		return out, nil
	}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !backupNameRe.MatchString(name) {
			continue
		}
		info := BackupInfo{Name: name, stamp: strings.TrimSuffix(strings.TrimPrefix(name, "dcview_"), ".json")}
		if fi, err := e.Info(); err == nil {
			info.Size = fi.Size()
		}
		if b, err := os.ReadFile(filepath.Join(s.backupDir, name)); err == nil {
			var payload backupFile
			if json.Unmarshal(b, &payload) == nil {
				payload.Data.normalize()
				info.SavedAt = payload.SavedAt
				info.Rev = payload.Rev
				info.Records = countRecords(payload.Data)
				info.Counts = countsOf(payload.Data)
			}
		}
		if info.SavedAt == "" {
			if ts, err := time.ParseInLocation("20060102_150405", info.stamp, time.Local); err == nil {
				info.SavedAt = ts.Format(time.RFC3339)
			}
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name > out[j].Name })
	return out, nil
}

func (s *Store) backupFilePath(name string) (string, error) {
	if !backupNameRe.MatchString(name) {
		return "", fmt.Errorf("非法的备份文件名")
	}
	return filepath.Join(s.backupDir, name), nil
}

func (s *Store) ReadBackup(name string) (Dataset, error) {
	p, err := s.backupFilePath(name)
	if err != nil {
		return newDataset(), err
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return newDataset(), err
	}
	var payload backupFile
	if err := json.Unmarshal(b, &payload); err != nil {
		return newDataset(), fmt.Errorf("备份内容解析失败: %w", err)
	}
	payload.Data.normalize()
	return payload.Data, nil
}

// Restore 用备份覆盖当前数据（恢复前会先自动备份当前状态）
func (s *Store) Restore(name string) (ApplyResult, error) {
	ds, err := s.ReadBackup(name)
	if err != nil {
		return ApplyResult{}, err
	}
	_, _ = s.CreateBackup() // 恢复前留一份现场
	return s.Apply(ds, true)
}

// LatestBackup 返回最新一份备份的信息（用于启动提示）
func (s *Store) LatestBackup() (BackupInfo, bool) {
	list, err := s.ListBackups()
	if err != nil || len(list) == 0 {
		return BackupInfo{}, false
	}
	return list[0], true
}

func countsOf(ds Dataset) map[string]int {
	return map[string]int{
		"rooms":       len(ds.Rooms),
		"racks":       len(ds.Racks),
		"devices":     len(ds.Devices),
		"panels":      len(ds.Panels),
		"connections": len(ds.Connections),
	}
}

func countRecords(ds Dataset) int {
	n := 0
	for _, c := range countsOf(ds) {
		n += c
	}
	return n
}
