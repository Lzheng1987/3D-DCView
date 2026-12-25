// mcp.go —— MCP（Model Context Protocol）服务端
//
// 让支持 MCP 协议的客户端直接读写本系统的数据中心数据。
//
// 两种传输，共用同一套工具实现：
//   - HTTP（Streamable HTTP）：POST /mcp，客户端填 URL 即可；本机访问免令牌
//   - stdio：DCView.exe -mcp-stdio，客户端 spawn 本进程，通过 stdin/stdout 通信
//
// 三条设计原则：
//  1. **约束进代码**：读写一律经过 validateDataset()。「端口独占 / U 位不重叠 /
//     机柜坐标不冲突 / 引用完整性」这些工程约束在这里固化，任何客户端都绕不过去。
//  2. **写库走同一扇门**：落库调用 Store.Apply()，因此自动继承备份、rev 乐观锁、
//     批量删除拦截等全部保护，与网页端完全一致。
//  3. **缺信息要追问**：dcview_plan_import 只校验不落库，把信息缺口整理成
//     questions[] 返回，由客户端用对话向用户补齐 —— 这是「一键生成」能落地的关键。
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"unicode/utf8"
)

const (
	mcpProtocolVersion = "2024-11-05"
	mcpServerName      = "dcview"
	mcpServerVersion   = "1.1.0"
)

// Skill 的对外标识。三条通道（资源 / Prompt / 工具）指向同一份内容，
// 客户端用哪个都行 —— 有的客户端走资源，只支持 Prompt 的走 prompts/get。
const (
	mcpSkillURI    = "dcview://skill/dcview-data-model"
	mcpSkillName   = "DCView 数据建模与导入规范"
	mcpSkillPrompt = "dcview_skill"
)

// ---------------------------------------------------------------- JSON-RPC 2.0

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

func rpcErr(id json.RawMessage, code int, msg string) *rpcResponse {
	return &rpcResponse{JSONRPC: "2.0", ID: id, Error: &rpcError{Code: code, Message: msg}}
}

// ---------------------------------------------------------------- MCP 服务

type mcpServer struct {
	store   *Store
	port    int
	exePath string
	enabled bool
}

func newMCPServer(st *Store, port int, enabled bool) *mcpServer {
	return &mcpServer{store: st, port: port, exePath: exePath(), enabled: enabled}
}

// exePath 返回当前可执行文件的绝对路径 —— 客户端配置 stdio 时要用它
func exePath() string {
	if p, err := os.Executable(); err == nil {
		return p
	}
	return "DCView.exe"
}

// mcpInstructions 会随 initialize 返回给客户端。
// 这里是「能力下限」：不依赖客户端是否装了 Skill，模型也能拿到完整的字段字典与工作流。
const mcpInstructions = `本服务是「数据中心可视化管理系统（DCView）」的 MCP 接口，可读取与写入机房三维可视化数据。

推荐工作流（请严格按此顺序）：
1. dcview_query（entity=summary）先看全貌；
2. 需要细节时再 dcview_query 具体类别，用返回的真实 id / 名称 / 端口名作为参照，不要凭空编造；
3. dcview_plan_import 预演导入 → 若返回 questions[] 非空，请用自然语言逐条向用户提问，拿到答复后补齐 data 再重新预演；
4. ok=true 后再 dcview_commit_import 落库（服务端会在写入前自动生成快照备份）。

数据模型（字段名区分大小写）：
- rooms:       {id?, name, location, width, height, remark}
               width/height = 机房能容纳的机柜格数（整数），机柜坐标就被限制在这个范围内
- racks:       {id?, roomId, code, coordX, coordY, uCount, length, direction, offsetN, offsetS, offsetW, offsetE, color}
               coordX ∈ 1..room.width，coordY ∈ 1..room.height；同一机房内两个机柜不能占同一格
               direction ∈ 东 / 南 / 西 / 北；uCount 通常 42 或 47；length 单位 mm（600~2000）
- devices:     {id?, roomId, rackId, name, category, brand, model, uStart, uEnd, panelId, color}
               U 位从 1 开始，要求 uStart <= uEnd <= rack.uCount，同一机柜内区间不允许重叠
- panels:      {id?, name, uSize, remark, interfaces:[{type,name,x,y}], svg, drawings}
               interfaces[].type ∈ 网口 / 光口 / USB / 串口 / 电源 / 风扇
               画布 480×uSize*40（像素），接口坐标 x/y 是中心点，别贴边（留 12px 半径）
- connections: {id?, localRoomId, localRackId, localDeviceId, localInterface,
                     remoteRoomId, remoteRackId, remoteDeviceId, remoteInterface, type}
               localInterface / remoteInterface 必须与设备所绑面板的 interfaces[].name 完全一致
               同一设备的同一端口只能出现在一条连线里（端口独占）

省略 id 时由服务端自动生成，不必自己编号。`

// mcpSkillHint 追加在 instructions 末尾，告诉模型「还有一份更完整的作业规范可读」。
// 这样即使客户端没有主动去读资源，模型也知道它存在。
const mcpSkillHint = `

本服务内置一份**可编辑的作业规范（Skill）**，内容比上面这段更完整：
机房/机柜/设备的分布策略、接线命名模板与分层规则、标准素材模板、缺信息时的追问清单、常见反例。

在开始规划**之前**请先读取它，三条通道任选：
- 资源：resources/read，uri = "` + mcpSkillURI + `"
- 提示词：prompts/get，name = "` + mcpSkillPrompt + `"
- 工具：dcview_skill（action="get"）

如果用户在对话中纠正了你的规划习惯（例如端口命名、通道留宽、机柜分区），
请用 dcview_skill(action="append", content="...") 把这条约定沉淀进 Skill，下次就不会再犯。`

// ---------------------------------------------------------------- 工具定义

type mcpTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func obj(props map[string]any, required ...string) map[string]any {
	m := map[string]any{"type": "object", "properties": props}
	if len(required) > 0 {
		m["required"] = required
	}
	return m
}

var dataProp = map[string]any{
	"type": "object",
	"description": "数据集，结构与 GET /api/state 的 data 字段一致：" +
		"{rooms:[], racks:[], devices:[], panels:[], connections:[]}",
}

var mcpTools = []mcpTool{
	{
		Name: "dcview_query",
		Description: "查询数据中心现有数据（机房 / 机柜 / 设备 / 面板 / 接线）。" +
			"强烈建议在生成任何导入数据之前先调用：拿到真实的机房 id、机柜名称、面板端口名作为参照。" +
			"返回 JSON 文本（含 rev、各表数量、明细）。",
		InputSchema: obj(map[string]any{
			"entity": map[string]any{
				"type": "string",
				"enum": []string{"summary", "rooms", "racks", "devices", "panels", "connections"},
				"description": "要查询的类别。summary 只返回各表数量与机房清单，" +
					"适合作为第一步；其余返回明细。",
			},
			"room":   map[string]any{"type": "string", "description": "按机房过滤：机房名称（支持部分匹配）或 id"},
			"rack":   map[string]any{"type": "string", "description": "按机柜过滤：机柜名称或 id"},
			"device": map[string]any{"type": "string", "description": "按设备过滤：设备名称（部分匹配）或 id"},
			"limit":  map[string]any{"type": "integer", "description": "明细返回条数上限，默认 200", "default": 200},
		}, "entity"),
	},
	{
		Name: "dcview_validate",
		Description: "校验数据集是否符合本系统的工程约束，**不会写库**。" +
			"校验项：① 引用完整性（机柜→机房、设备→机柜/面板、接线→设备）；" +
			"② 端口独占（同一设备的同一端口只能出现在一条连线里）；" +
			"③ U 位合法（1 ≤ uStart ≤ uEnd ≤ uCount）且同一机柜内不重叠；" +
			"④ 机柜坐标在机房范围内且同一机房内不重复占用同一格。" +
			"返回 errors[]（必须修正）与 warnings[]（建议修正）。传入 data 校验它，省略则校验当前数据库。",
		InputSchema: obj(map[string]any{"data": dataProp}),
	},
	{
		Name: "dcview_plan_import",
		Description: "导入预演：把待导入数据与现有数据合并、跑完整校验，并列出信息缺口。" +
			"**不会写库**，可反复调用。" +
			"返回 { ok, counts, applied, conflicts[], questions[], errors[], warnings[] }。" +
			"questions[] 是「还缺什么、必须问用户」的清单（每条含 field / question / hint / options / default），" +
			"请把它们用自然语言逐条问用户，补齐后再次调用本工具直到 ok=true。",
		InputSchema: obj(map[string]any{
			"data": dataProp,
			"mode": map[string]any{
				"type": "string", "enum": []string{"merge", "replace"}, "default": "merge",
				"description": "merge（默认）= 与现有数据合并，同 id 覆盖、新 id 追加；" +
					"replace = 用导入数据整体替换现有数据（危险，落库时通常需要 force=true）",
			},
		}, "data"),
	},
	{
		Name: "dcview_commit_import",
		Description: "把数据真正写入系统（落库）。会先执行与 dcview_plan_import 完全相同的校验，" +
			"只要存在 error 就拒绝写入并返回问题清单。" +
			"服务端在写入前会自动生成一份快照备份，可随时在网页「备份管理」里回退。",
		InputSchema: obj(map[string]any{
			"data": dataProp,
			"mode": map[string]any{
				"type": "string", "enum": []string{"merge", "replace"}, "default": "merge",
				"description": "同 dcview_plan_import",
			},
			"force": map[string]any{
				"type": "boolean", "default": false,
				"description": "replace 模式且新数据比现有数据小很多时，服务端会拦截（防误删全库）。" +
					"确认确实要整体替换时传 true。",
			},
			"expectRev": map[string]any{
				"type": "integer",
				"description": "可选。携带上一次 dcview_query 拿到的 rev；若期间有别的窗口改了数据则拒绝写入，" +
					"避免覆盖他人的修改。",
			},
		}, "data"),
	},
	{
		Name: "dcview_skill",
		Description: "读取 / 更新本系统的 Skill（作业规范，Markdown）。" +
			"Skill 决定「怎么规划布局与接线、缺信息时该问什么」，是服务端固化的硬约束之外的策略层。" +
			"action=get 读取全文（开始规划前先读一次）；set 整体替换；append 追加一节；reset 恢复出厂默认。" +
			"当用户纠正了你的规划习惯时，用 append 把它沉淀下来，后续所有客户端都会遵循。",
		InputSchema: obj(map[string]any{
			"action": map[string]any{
				"type": "string", "enum": []string{"get", "set", "append", "reset"}, "default": "get",
				"description": "get 读取；set 整体替换（需 content）；append 追加到末尾（需 content）；reset 恢复默认",
			},
			"content": map[string]any{
				"type":        "string",
				"description": "action=set / append 时的 Markdown 正文（append 只需写新增的那一节）",
			},
		}, "action"),
	},
}

// ---------------------------------------------------------------- 请求分发

func (m *mcpServer) handleRPC(req *rpcRequest) *rpcResponse {
	if len(req.ID) == 0 {
		return nil // JSON-RPC 通知（如 notifications/initialized）不需要回复
	}
	switch req.Method {
	case "initialize":
		text, _, _, _ := m.skill()
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{
			"protocolVersion": mcpProtocolVersion,
			"capabilities": map[string]any{
				"tools":     map[string]any{"listChanged": false},
				"resources": map[string]any{"subscribe": false, "listChanged": false},
				"prompts":   map[string]any{"listChanged": false},
			},
			"serverInfo": map[string]any{
				"name":    mcpServerName,
				"title":   "数据中心可视化管理系统",
				"version": mcpServerVersion,
			},
			"instructions": mcpInstructions + mcpSkillHint,
			// 有些客户端会读这个非标准字段来决定要不要提示用户去拉资源
			"skillBytes": len(text),
		}}

	case "ping":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}}

	case "tools/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{"tools": mcpTools}}

	case "tools/call":
		return m.callTool(req)

	case "resources/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{
			"resources": []any{map[string]any{
				"uri":         mcpSkillURI,
				"name":        "dcview-data-model",
				"title":       mcpSkillName,
				"description": "DCView 的数据模型、文档→字段映射、分布与接线规划规则、追问清单。开始规划前先读它。",
				"mimeType":    "text/markdown",
			}},
		}}

	case "resources/read":
		var p struct {
			URI string `json:"uri"`
		}
		_ = json.Unmarshal(req.Params, &p)
		if p.URI != "" && p.URI != mcpSkillURI {
			return rpcErr(req.ID, -32002, "未知资源: "+p.URI)
		}
		text, _, updated, _ := m.skill()
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{
			"contents": []any{map[string]any{
				"uri":       mcpSkillURI,
				"mimeType":  "text/markdown",
				"text":      text,
				"updatedAt": updated,
				"_meta":     map[string]any{"source": "dcview skill"},
			}},
		}}

	case "prompts/list":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{
			"prompts": []any{map[string]any{
				"name":        mcpSkillPrompt,
				"title":       mcpSkillName,
				"description": "把 DCView 的作业规范作为提示词注入，让模型按本系统的字段与工程约定建模。",
				"arguments":   []any{},
			}},
		}}

	case "prompts/get":
		var p struct {
			Name string `json:"name"`
		}
		_ = json.Unmarshal(req.Params, &p)
		if p.Name != "" && p.Name != mcpSkillPrompt {
			return rpcErr(req.ID, -32602, "未知提示词: "+p.Name)
		}
		text, _, _, _ := m.skill()
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{
			"description": mcpSkillName,
			"messages": []any{map[string]any{
				"role": "user",
				"content": map[string]any{
					"type": "text",
					"text": "以下是本系统的作业规范，请遵循它完成后续任务。\n\n" + text,
				},
			}},
		}}

	case "logging/setLevel":
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}}

	default:
		return rpcErr(req.ID, -32601, "不支持的方法: "+req.Method)
	}
}

func (m *mcpServer) callTool(req *rpcRequest) *rpcResponse {
	var p struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(req.Params, &p); err != nil {
		return rpcErr(req.ID, -32602, "参数解析失败: "+err.Error())
	}
	if p.Arguments == nil {
		p.Arguments = map[string]any{}
	}
	out, err := m.runTool(p.Name, p.Arguments)
	if err != nil {
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{
			"content": []any{map[string]any{"type": "text", "text": err.Error()}},
			"isError": true,
		}}
	}
	text, _ := json.MarshalIndent(out, "", "  ")
	return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{
		"content": []any{map[string]any{"type": "text", "text": string(text)}},
	}}
}

func (m *mcpServer) runTool(name string, args map[string]any) (any, error) {
	switch name {
	case "dcview_query":
		return m.toolQuery(args)
	case "dcview_validate":
		return m.toolValidate(args)
	case "dcview_plan_import":
		return m.toolPlan(args)
	case "dcview_commit_import":
		return m.toolCommit(args)
	case "dcview_skill":
		return m.toolSkill(args)
	default:
		return nil, fmt.Errorf("未知工具: %s（可用: dcview_query / dcview_validate / dcview_plan_import / dcview_commit_import / dcview_skill）", name)
	}
}

// skill 读取当前生效的 Skill。store 为空（理论上不会）时退回内置默认值。
func (m *mcpServer) skill() (string, bool, string, error) {
	if m.store == nil {
		return defaultSkill, false, "", nil
	}
	return m.store.GetSkill()
}

// ---------------------------------------------------------------- 参数小工具

func argStr(args map[string]any, key string) string {
	if v, ok := args[key].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func argInt(args map[string]any, key string) (int, bool) {
	switch v := args[key].(type) {
	case float64:
		return int(v), true
	case int:
		return v, true
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return int(n), true
		}
	}
	return 0, false
}

func argBool(args map[string]any, key string) bool {
	if v, ok := args[key].(bool); ok {
		return v
	}
	return false
}

func itemID(m map[string]any) string {
	if v, ok := m["id"].(string); ok {
		return v
	}
	return ""
}

func mcpStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		switch v := m[k].(type) {
		case string:
			if v != "" {
				return v
			}
		case float64:
			return fmt.Sprintf("%v", v)
		}
	}
	return ""
}

func mcpNum(m map[string]any, keys ...string) float64 {
	for _, k := range keys {
		switch v := m[k].(type) {
		case float64:
			return v
		case int:
			return float64(v)
		case string:
			var f float64
			if _, err := fmt.Sscanf(strings.TrimSpace(v), "%g", &f); err == nil {
				return f
			}
		}
	}
	return 0
}

// matchIDs 返回与查询串匹配的记录 id 集合；q 为空时返回 nil（表示「不做过滤」）。
func matchIDs(items []map[string]any, q string, nameKeys ...string) map[string]bool {
	if q == "" {
		return nil
	}
	out := map[string]bool{}
	ql := strings.ToLower(q)
	for _, it := range items {
		id := itemID(it)
		hit := strings.EqualFold(id, q)
		if !hit {
			for _, k := range nameKeys {
				v := strings.ToLower(mcpStr(it, k))
				if v != "" && strings.Contains(v, ql) {
					hit = true
					break
				}
			}
		}
		if hit {
			out[id] = true
		}
	}
	return out
}

// ---------------------------------------------------------------- 工具：查询

type queryOut struct {
	Rev       int64            `json:"rev"`
	Records   int              `json:"records"`
	Counts    map[string]int   `json:"counts"`
	Rooms     []map[string]any `json:"rooms,omitempty"`
	Items     []map[string]any `json:"items"`
	Returned  int              `json:"returned"`
	Truncated bool             `json:"truncated"`
	Note      string           `json:"note,omitempty"`
}

func (m *mcpServer) toolQuery(args map[string]any) (any, error) {
	ds, err := m.store.Load()
	if err != nil {
		return nil, err
	}
	entity := strings.ToLower(argStr(args, "entity"))
	if entity == "" {
		entity = "summary"
	}
	limit := 200
	if n, ok := argInt(args, "limit"); ok && n > 0 {
		limit = n
	}
	roomQ, rackQ, deviceQ := argStr(args, "room"), argStr(args, "rack"), argStr(args, "device")

	roomsByID := map[string]map[string]any{}
	for _, r := range ds.Rooms {
		roomsByID[itemID(r)] = r
	}
	racksByID := map[string]map[string]any{}
	for _, r := range ds.Racks {
		racksByID[itemID(r)] = r
	}
	devicesByID := map[string]map[string]any{}
	for _, d := range ds.Devices {
		devicesByID[itemID(d)] = d
	}
	panelsByID := map[string]map[string]any{}
	for _, p := range ds.Panels {
		panelsByID[itemID(p)] = p
	}

	roomSet := matchIDs(ds.Rooms, roomQ, "name")
	rackSet := matchIDs(ds.Racks, rackQ, "code", "name")
	deviceSet := matchIDs(ds.Devices, deviceQ, "name")

	out := queryOut{
		Rev:     ds.Rev,
		Records: countRecords(ds),
		Counts:  countsOf(ds),
		Items:   []map[string]any{},
	}
	notes := []string{}
	if roomQ != "" && len(roomSet) == 0 {
		notes = append(notes, fmt.Sprintf("没有匹配「%s」的机房", roomQ))
	}
	if rackQ != "" && len(rackSet) == 0 {
		notes = append(notes, fmt.Sprintf("没有匹配「%s」的机柜", rackQ))
	}
	if deviceQ != "" && len(deviceSet) == 0 {
		notes = append(notes, fmt.Sprintf("没有匹配「%s」的设备", deviceQ))
	}

	take := func(list []map[string]any) []map[string]any {
		if len(list) > limit {
			out.Truncated = true
			return list[:limit]
		}
		return list
	}

	switch entity {
	case "summary":
		roomBrief := []map[string]any{}
		for _, r := range ds.Rooms {
			id := itemID(r)
			nRack, nDev := 0, 0
			for _, rk := range ds.Racks {
				if mcpStr(rk, "roomId") == id {
					nRack++
				}
			}
			for _, d := range ds.Devices {
				if mcpStr(d, "roomId") == id {
					nDev++
				}
			}
			roomBrief = append(roomBrief, map[string]any{
				"id": id, "name": mcpStr(r, "name"),
				"location": mcpStr(r, "location"),
				"width":    mcpNum(r, "width"), "height": mcpNum(r, "height"),
				"racks": nRack, "devices": nDev,
			})
		}
		out.Rooms = roomBrief
		out.Note = "summary 只返回各表数量与机房清单；用 entity=rooms/racks/devices/panels/connections 取明细"

	case "rooms":
		for _, r := range ds.Rooms {
			if roomSet != nil && !roomSet[itemID(r)] {
				continue
			}
			out.Items = append(out.Items, r)
		}

	case "racks":
		for _, rk := range ds.Racks {
			if roomSet != nil && !roomSet[mcpStr(rk, "roomId")] {
				continue
			}
			if rackSet != nil && !rackSet[itemID(rk)] {
				continue
			}
			cp := cloneMap(rk)
			cp["roomName"] = mcpStr(roomsByID[mcpStr(rk, "roomId")], "name")
			out.Items = append(out.Items, cp)
		}

	case "devices":
		for _, d := range ds.Devices {
			if roomSet != nil && !roomSet[mcpStr(d, "roomId")] {
				continue
			}
			if rackSet != nil && !rackSet[mcpStr(d, "rackId")] {
				continue
			}
			if deviceSet != nil && !deviceSet[itemID(d)] {
				continue
			}
			cp := cloneMap(d)
			cp["roomName"] = mcpStr(roomsByID[mcpStr(d, "roomId")], "name")
			cp["rackCode"] = mcpStr(racksByID[mcpStr(d, "rackId")], "code")
			cp["panelName"] = mcpStr(panelsByID[mcpStr(d, "panelId")], "name")
			out.Items = append(out.Items, cp)
		}

	case "panels":
		for _, p := range ds.Panels {
			// svg / drawings 体量大且对模型无意义，只保留接口清单
			cp := cloneMap(p)
			delete(cp, "svg")
			delete(cp, "drawings")
			out.Items = append(out.Items, cp)
		}
		notes = append(notes, "已省略 svg / drawings（图形数据），interfaces 里就是该面板可用的端口名")

	case "connections":
		for _, c := range ds.Connections {
			if roomSet != nil && !roomSet[mcpStr(c, "localRoomId")] && !roomSet[mcpStr(c, "remoteRoomId")] {
				continue
			}
			cp := cloneMap(c)
			cp["localDeviceName"] = mcpStr(devicesByID[mcpStr(c, "localDeviceId")], "name")
			cp["localRackCode"] = mcpStr(racksByID[mcpStr(c, "localRackId")], "code")
			cp["remoteDeviceName"] = mcpStr(devicesByID[mcpStr(c, "remoteDeviceId")], "name")
			cp["remoteRackCode"] = mcpStr(racksByID[mcpStr(c, "remoteRackId")], "code")
			out.Items = append(out.Items, cp)
		}

	default:
		return nil, fmt.Errorf("未知的 entity: %s（可用: summary / rooms / racks / devices / panels / connections）", entity)
	}

	out.Items = take(out.Items)
	out.Returned = len(out.Items)
	if len(notes) > 0 {
		if out.Note != "" {
			out.Note += "；"
		}
		out.Note += strings.Join(notes, "；")
	}
	return out, nil
}

func cloneMap(m map[string]any) map[string]any {
	out := make(map[string]any, len(m)+4)
	for k, v := range m {
		out[k] = v
	}
	return out
}

// ---------------------------------------------------------------- 校验

type issue struct {
	Code    string `json:"code"`
	Level   string `json:"level"` // error | warning
	Path    string `json:"path"`
	Message string `json:"message"`
	Hint    string `json:"hint,omitempty"`
	// PreExisting：这条问题在导入之前就已经存在于库里了。
	// 区分它是为了让「合并导入」不被存量问题挡住 —— 否则用户库里只要有一条历史脏数据，
	// 任何导入都会被判失败，模型会误以为是自己生成的数据有问题。
	PreExisting bool `json:"preExisting,omitempty"`
}

type question struct {
	Field    string   `json:"field"`
	Question string   `json:"question"`
	Hint     string   `json:"hint,omitempty"`
	Options  []string `json:"options,omitempty"`
	Default  string   `json:"default,omitempty"`
	Required bool     `json:"required"`
}

// validateDataset 把工程约束固化下来。
// 这些规则在网页端是交互式提示，在 MCP 里是硬拦截 —— 任何客户端都绕不过去。
func validateDataset(ds Dataset) []issue {
	issues := []issue{}
	add := func(code, level, path, msg, hint string) {
		issues = append(issues, issue{Code: code, Level: level, Path: path, Message: msg, Hint: hint})
	}

	roomsByID := map[string]map[string]any{}
	for _, r := range ds.Rooms {
		roomsByID[itemID(r)] = r
	}
	racksByID := map[string]map[string]any{}
	for _, r := range ds.Racks {
		racksByID[itemID(r)] = r
	}
	devicesByID := map[string]map[string]any{}
	for _, d := range ds.Devices {
		devicesByID[itemID(d)] = d
	}
	panelsByID := map[string]map[string]any{}
	for _, p := range ds.Panels {
		panelsByID[itemID(p)] = p
	}

	// ---- 机房
	for i, r := range ds.Rooms {
		path := fmt.Sprintf("rooms[%d]", i)
		if mcpStr(r, "name") == "" {
			add("E_ROOM_NAME", "error", path+".name", "机房缺少名称", "给机房起一个名字，便于后续引用")
		}
		if mcpNum(r, "width") < 1 || mcpNum(r, "height") < 1 {
			add("E_ROOM_SIZE", "error", path,
				fmt.Sprintf("机房「%s」的宽/高不合法（%v × %v）", mcpStr(r, "name"), mcpNum(r, "width"), mcpNum(r, "height")),
				"width / height 是机房能容纳的机柜格数，必须是 ≥1 的整数")
		}
	}

	// ---- 机柜
	type slot struct{ room, x, y string }
	used := map[slot]string{}
	for i, rk := range ds.Racks {
		path := fmt.Sprintf("racks[%d]", i)
		roomID := mcpStr(rk, "roomId")
		room, ok := roomsByID[roomID]
		if roomID == "" || !ok {
			add("E_REF_ROOM", "error", path+".roomId",
				fmt.Sprintf("机柜「%s」指向的机房不存在（roomId=%q）", mcpStr(rk, "code"), roomID),
				"请先创建机房，或把 roomId 改成已有机房的 id")
		}
		if mcpStr(rk, "code") == "" {
			add("E_RACK_CODE", "error", path+".code", "机柜缺少名称（code）", "")
		}
		u := mcpNum(rk, "uCount")
		if u < 1 || u > 60 {
			add("E_RACK_U", "error", path+".uCount",
				fmt.Sprintf("机柜「%s」的 U 位数不合法：%v", mcpStr(rk, "code"), u),
				"常见值为 42 或 47，允许范围 1~60")
		}
		x, y := mcpNum(rk, "coordX"), mcpNum(rk, "coordY")
		if x < 1 || y < 1 {
			add("E_RACK_COORD", "error", path,
				fmt.Sprintf("机柜「%s」未指定坐标（coordX=%v, coordY=%v）", mcpStr(rk, "code"), x, y),
				"coordX ≥ 1、coordY ≥ 1，从机房的左上角开始数（第 1 行第 1 列 = 1,1）")
		} else if ok {
			if w, h := mcpNum(room, "width"), mcpNum(room, "height"); x > w || y > h {
				add("E_RACK_OUT", "error", path,
					fmt.Sprintf("机柜「%s」坐标 (%v,%v) 超出机房「%s」范围（%v × %v）",
						mcpStr(rk, "code"), x, y, mcpStr(room, "name"), w, h),
					"coordX 不能大于机房 width，coordY 不能大于机房 height")
			}
		}
		if roomID != "" {
			k := slot{roomID, fmt.Sprintf("%v", x), fmt.Sprintf("%v", y)}
			if prev, dup := used[k]; dup && x >= 1 && y >= 1 {
				add("E_RACK_SLOT", "error", path,
					fmt.Sprintf("机柜「%s」与「%s」落在同一格 (%v,%v)", mcpStr(rk, "code"), prev, x, y),
					"同一机房里一个坐标只能放一个机柜；请错开坐标或改用其他机房")
			} else if x >= 1 && y >= 1 {
				used[k] = mcpStr(rk, "code")
			}
		}
	}

	// ---- 设备
	type uSpan struct {
		start, end float64
		name       string
	}
	byRack := map[string][]uSpan{}
	for i, d := range ds.Devices {
		path := fmt.Sprintf("devices[%d]", i)
		name := mcpStr(d, "name")
		roomID, rackID := mcpStr(d, "roomId"), mcpStr(d, "rackId")

		if _, ok := roomsByID[roomID]; roomID == "" || !ok {
			add("E_REF_ROOM", "error", path+".roomId",
				fmt.Sprintf("设备「%s」指向的机房不存在（roomId=%q）", name, roomID), "")
		}
		rack, hasRack := racksByID[rackID]
		if rackID == "" || !hasRack {
			add("E_REF_RACK", "error", path+".rackId",
				fmt.Sprintf("设备「%s」指向的机柜不存在（rackId=%q）", name, rackID),
				"每台设备必须上架到某个机柜")
		} else if rackRoom := mcpStr(rack, "roomId"); rackRoom != roomID {
			add("W_DEVICE_ROOM", "warning", path+".roomId",
				fmt.Sprintf("设备「%s」的 roomId 与所属机柜「%s」的机房不一致", name, mcpStr(rack, "code")),
				"建议把设备的 roomId 改成机柜所在的机房，否则网页上可能看不到它")
		}
		if pid := mcpStr(d, "panelId"); pid != "" {
			if _, ok := panelsByID[pid]; !ok {
				add("E_REF_PANEL", "error", path+".panelId",
					fmt.Sprintf("设备「%s」绑定的面板不存在（panelId=%q）", name, pid), "")
			}
		} else {
			add("W_NO_PANEL", "warning", path+".panelId",
				fmt.Sprintf("设备「%s」还没有绑定面板", name),
				"绑定面板后才有端口可选，才能接线；可以先在「面板管理」里按型号建一个模板")
		}
		if mcpStr(d, "category") == "" {
			add("W_DEVICE_CATEGORY", "warning", path+".category",
				fmt.Sprintf("设备「%s」没有分类", name), "常见分类：服务器 / 交换机 / 路由器 / 防火墙 / 存储 / PDU")
		}

		s, e := mcpNum(d, "uStart"), mcpNum(d, "uEnd")
		if s < 1 || e < 1 {
			add("E_DEVICE_U_MISSING", "error", path,
				fmt.Sprintf("设备「%s」未指定 U 位（uStart=%v, uEnd=%v）", name, s, e),
				fmt.Sprintf("请给出上架位置，例如 uStart=1、uEnd=%d（用 uEnd-uStart+1 算出设备高度）", 4))
		} else if s > e {
			add("E_DEVICE_U_ORDER", "error", path,
				fmt.Sprintf("设备「%s」的 uStart(%v) 大于 uEnd(%v)", name, s, e), "U 位从下往上数，uStart 应≤ uEnd")
		} else if hasRack {
			if max := mcpNum(rack, "uCount"); e > max {
				add("E_DEVICE_U_RANGE", "error", path,
					fmt.Sprintf("设备「%s」的 U 位 %v~%v 超出机柜「%s」的 %v U", name, s, e, mcpStr(rack, "code"), max),
					"U 位最大不能超过机柜的 uCount")
			}
		}
		if rackID != "" && s >= 1 && e >= s {
			for _, sp := range byRack[rackID] {
				if s <= sp.end && e >= sp.start {
					add("E_DEVICE_U_OVERLAP", "error", path,
						fmt.Sprintf("设备「%s」的 U 位 %v~%v 与机柜内「%s」的 %v~%v 重叠",
							name, s, e, sp.name, sp.start, sp.end),
						"同一机柜里两台设备的 U 位区间不能相交")
					break
				}
			}
			byRack[rackID] = append(byRack[rackID], uSpan{start: s, end: e, name: name})
		}
	}

	// ---- 接线
	type port struct{ dev, iface string }
	usedPort := map[port]string{}
	for i, c := range ds.Connections {
		path := fmt.Sprintf("connections[%d]", i)
		ls := [2]struct {
			side    string
			devID   string
			iface   string
			devName string
		}{
			{"local", mcpStr(c, "localDeviceId"), mcpStr(c, "localInterface"), ""},
			{"remote", mcpStr(c, "remoteDeviceId"), mcpStr(c, "remoteInterface"), ""},
		}
		for _, s := range ls {
			dev, ok := devicesByID[s.devID]
			if s.devID == "" || !ok {
				add("E_CONN_DEVICE", "error", path+"."+s.side+"DeviceId",
					fmt.Sprintf("第 %d 条接线的%s设备不存在（%sDeviceId=%q）", i+1, s.side, s.side, s.devID), "")
			} else {
				s.devName = mcpStr(dev, "name")
			}
			if s.iface == "" {
				add("E_CONN_IFACE", "error", path+"."+s.side+"Interface",
					fmt.Sprintf("第 %d 条接线的%s端口为空", i+1, s.side),
					"端口名必须与设备所绑面板的 interfaces[].name 完全一致")
				continue
			}
			if s.devID == "" {
				continue
			}
			k := port{s.devID, s.iface}
			if prev, dup := usedPort[k]; dup {
				add("E_PORT_DUP", "error", path+"."+s.side+"Interface",
					fmt.Sprintf("设备「%s」的端口「%s」被重复占用（第 %s 条与第 %d 条）", s.devName, s.iface, prev, i+1),
					"一个物理端口只能接一条线；多口链路请逐口分开建连线（如 GE1/0/1 与 GE1/0/2 各一条）")
			} else {
				usedPort[k] = fmt.Sprintf("%d", i+1)
			}
			// 端口是否真的存在于面板上
			if dev != nil {
				if pid := mcpStr(dev, "panelId"); pid != "" {
					if p, ok := panelsByID[pid]; ok {
						names := panelInterfaceNames(p)
						if len(names) > 0 && !containsStr(names, s.iface) {
							add("W_IFACE_UNKNOWN", "warning", path+"."+s.side+"Interface",
								fmt.Sprintf("设备「%s」的面板「%s」上没有名为「%s」的端口", s.devName, mcpStr(p, "name"), s.iface),
								"面板上现有端口："+strings.Join(names, ", "))
						}
					}
				}
			}
		}
		if mcpStr(c, "localDeviceId") != "" && mcpStr(c, "localDeviceId") == mcpStr(c, "remoteDeviceId") &&
			mcpStr(c, "localInterface") == mcpStr(c, "remoteInterface") {
			add("E_CONN_SELF", "error", path,
				fmt.Sprintf("第 %d 条接线的两端是同一设备的同一端口", i+1), "一根线不能接到自己身上")
		}
		if mcpStr(c, "type") == "" {
			add("W_CONN_TYPE", "warning", path+".type",
				fmt.Sprintf("第 %d 条接线没有指定线缆类型", i+1), "常见取值：网线 / 光纤")
		}
	}

	return issues
}

func panelInterfaceNames(p map[string]any) []string {
	raw, ok := p["interfaces"].([]any)
	if !ok {
		return nil
	}
	out := []string{}
	for _, it := range raw {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		if n := mcpStr(m, "name"); n != "" {
			out = append(out, n)
		}
	}
	return out
}

func containsStr(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// buildQuestions 把「缺什么、必须问用户」整理成结构化追问清单。
// 这是「客户端通过对话让用户补充」的落点。
//
// scope  = 本次要导入的记录（只对这些追问，避免拿库里的历史遗留问题去烦用户）
// lookup = 合并后的全集（用于查机柜 U 位等上下文）
// issues = 只针对本次导入新出现的问题
func buildQuestions(scope, lookup Dataset, issues []issue) []question {
	qs := []question{}
	seen := map[string]bool{}
	push := func(q question) {
		if seen[q.Field] {
			return
		}
		seen[q.Field] = true
		qs = append(qs, q)
	}

	roomsByID := map[string]map[string]any{}
	for _, r := range lookup.Rooms {
		roomsByID[itemID(r)] = r
	}
	racksByID := map[string]map[string]any{}
	for _, r := range lookup.Racks {
		racksByID[itemID(r)] = r
	}

	for _, r := range scope.Rooms {
		if mcpNum(r, "width") < 1 || mcpNum(r, "height") < 1 {
			push(question{
				Field:    fmt.Sprintf("rooms[%s].size", mcpStr(r, "name")),
				Question: fmt.Sprintf("机房「%s」的长和宽是多少个机柜位？（标准机柜占 1 格）", mcpStr(r, "name")),
				Hint:     "例如：长 10 格 × 宽 6 格，就填 width=10、height=6",
				Options:  []string{"10 × 6", "8 × 5", "12 × 8", "其他（请说明）"},
				Required: true,
			})
		}
	}

	for _, rk := range scope.Racks {
		name := mcpStr(rk, "code")
		if mcpNum(rk, "coordX") < 1 || mcpNum(rk, "coordY") < 1 {
			push(question{
				Field:    fmt.Sprintf("racks[%s].coord", name),
				Question: fmt.Sprintf("机柜「%s」摆在机房第几行第几列？（左上角为 1,1）", name),
				Hint:     "coordX 是列号（从左往右），coordY 是行号（从上往下）",
				Required: true,
			})
		}
		if mcpNum(rk, "uCount") < 1 {
			push(question{
				Field:    fmt.Sprintf("racks[%s].uCount", name),
				Question: fmt.Sprintf("机柜「%s」是多少 U 的机柜？", name),
				Options:  []string{"42U", "47U", "其他（请说明）"},
				Default:  "42",
				Required: true,
			})
		}
	}

	for _, d := range scope.Devices {
		name := mcpStr(d, "name")
		if mcpStr(d, "panelId") == "" {
			push(question{
				Field:    fmt.Sprintf("devices[%s].panelId", name),
				Question: fmt.Sprintf("设备「%s」的面板怎么看？需要它的端口清单（例如 24 个千兆电口 + 4 个万兆光口）。", name),
				Hint:     "可以直接给端口清单，或说明型号（如 S5720-28X-SI），我会按型号建面板模板",
				Options:  []string{"按型号自动生成模板", "我提供端口清单", "该设备不接线"},
				Required: true,
			})
		}
		if mcpNum(d, "uStart") < 1 || mcpNum(d, "uEnd") < 1 {
			rack := racksByID[mcpStr(d, "rackId")]
			push(question{
				Field: fmt.Sprintf("devices[%s].u", name),
				Question: fmt.Sprintf("设备「%s」装在「%s」的第几 U 到第几 U？",
					name, mcpStr(rack, "code")),
				Hint:     fmt.Sprintf("从机柜底部往上是 1U；该机柜共 %v U", mcpNum(rack, "uCount")),
				Required: true,
			})
		}
		for _, is := range issues {
			if is.Code == "E_DEVICE_U_OVERLAP" && strings.Contains(is.Message, name) {
				push(question{
					Field:    fmt.Sprintf("devices[%s].u", name),
					Question: fmt.Sprintf("设备「%s」的 U 位和同机柜其他设备撞了，请调整它的上架位置。", name),
					Hint:     is.Message,
					Required: true,
				})
				break
			}
		}
	}

	for i, c := range scope.Connections {
		if mcpStr(c, "localInterface") == "" || mcpStr(c, "remoteInterface") == "" {
			push(question{
				Field: fmt.Sprintf("connections[%d].interface", i),
				Question: fmt.Sprintf("第 %d 条接线用哪个端口？（%s ↔ %s）",
					i+1, mcpStr(c, "localDeviceId"), mcpStr(c, "remoteDeviceId")),
				Hint:     "端口名要与设备面板上的名称完全一致",
				Required: true,
			})
		}
	}

	// 结构性问题（不是某条记录缺失，而是整体信息不足）
	if len(lookup.Rooms) == 0 {
		push(question{
			Field:    "rooms",
			Question: "你还没有机房。请提供机房的名称、位置、长宽（机柜格数）。",
			Required: true,
		})
	}
	if len(lookup.Racks) == 0 && len(lookup.Rooms) > 0 {
		push(question{
			Field:    "racks",
			Question: "还没有机柜。请提供每个机柜的名称、所在机房、摆放坐标、U 位数。",
			Required: true,
		})
	}

	return qs
}

func splitIssues(all []issue) (errs, warns []issue) {
	errs, warns = []issue{}, []issue{}
	for _, is := range all {
		if is.Level == "error" {
			errs = append(errs, is)
		} else {
			warns = append(warns, is)
		}
	}
	return
}

// ---------------------------------------------------------------- 引用解析

// refFix 记录一次「按名称写的引用」被翻译成 id 的动作
type refFix struct {
	Path string `json:"path"`
	From string `json:"from"`
	To   string `json:"to"`
	As   string `json:"as"`
}

// resolveReferences 允许把父子表的引用直接写成名称。
//
// 文档驱动的一键生成里，模型不可能预先知道服务端生成的 id：机房和机柜同时提交时，
// 机柜的 roomId 只能写「XX机房」。所以这里在「按 id 找不到」时兜底按名称匹配。
// 只做兜底、不覆盖已正确的 id；每一条替换都会回报，避免悄悄张冠李戴。
func resolveReferences(ds *Dataset) []refFix {
	fixes := []refFix{}

	roomByID := map[string]map[string]any{}
	roomByName := map[string]map[string]any{}
	for _, r := range ds.Rooms {
		roomByID[itemID(r)] = r
		if n := strings.ToLower(mcpStr(r, "name")); n != "" {
			roomByName[n] = r
		}
	}
	rackByID := map[string]map[string]any{}
	rackByCodeIn := map[string]map[string]any{} // key: roomId + "\x00" + code
	rackByCode := map[string]map[string]any{}
	for _, r := range ds.Racks {
		rackByID[itemID(r)] = r
		code := strings.ToLower(mcpStr(r, "code", "name"))
		if code == "" {
			continue
		}
		if _, dup := rackByCode[code]; !dup {
			rackByCode[code] = r
		}
		rackByCodeIn[mcpStr(r, "roomId")+"\x00"+code] = r
	}
	deviceByID := map[string]map[string]any{}
	deviceByName := map[string]map[string]any{}
	for _, d := range ds.Devices {
		deviceByID[itemID(d)] = d
		if n := strings.ToLower(mcpStr(d, "name")); n != "" {
			if _, dup := deviceByName[n]; !dup {
				deviceByName[n] = d
			}
		}
	}
	panelByID := map[string]map[string]any{}
	panelByName := map[string]map[string]any{}
	for _, p := range ds.Panels {
		panelByID[itemID(p)] = p
		if n := strings.ToLower(mcpStr(p, "name")); n != "" {
			panelByName[n] = p
		}
	}

	// 按 id 找不到时，再按名称找；名称也找不到就原样留着，交给校验报错
	lookup := func(v string, byID, byName map[string]map[string]any) (string, bool) {
		if v == "" {
			return "", false
		}
		if _, ok := byID[v]; ok {
			return v, false
		}
		if m, ok := byName[strings.ToLower(v)]; ok {
			return itemID(m), true
		}
		return v, false
	}

	apply := func(holder map[string]any, field, path string, byID, byName map[string]map[string]any) {
		cur := mcpStr(holder, field)
		if cur == "" {
			return
		}
		if id, fixed := lookup(cur, byID, byName); fixed && id != "" {
			holder[field] = id
			fixes = append(fixes, refFix{Path: path + "." + field, From: cur, To: id, As: "名称→id"})
		}
	}

	for i, rk := range ds.Racks {
		apply(rk, "roomId", fmt.Sprintf("racks[%d]", i), roomByID, roomByName)
	}
	for i, d := range ds.Devices {
		path := fmt.Sprintf("devices[%d]", i)
		apply(d, "roomId", path, roomByID, roomByName)
		apply(d, "panelId", path, panelByID, panelByName)
		// 机柜先按「本机房内的名称」匹配，再退回全局名称，避免跨机房同名机柜误配
		cur := mcpStr(d, "rackId")
		if cur != "" {
			if _, ok := rackByID[cur]; !ok {
				key := mcpStr(d, "roomId") + "\x00" + strings.ToLower(cur)
				if rk, ok := rackByCodeIn[key]; ok {
					d["rackId"] = itemID(rk)
					fixes = append(fixes, refFix{Path: path + ".rackId", From: cur, To: itemID(rk), As: "机柜名→id"})
				} else if rk, ok := rackByCode[strings.ToLower(cur)]; ok {
					d["rackId"] = itemID(rk)
					fixes = append(fixes, refFix{Path: path + ".rackId", From: cur, To: itemID(rk), As: "机柜名→id（全局唯一）"})
				}
			}
		}
	}
	for i, c := range ds.Connections {
		path := fmt.Sprintf("connections[%d]", i)
		apply(c, "localRoomId", path, roomByID, roomByName)
		apply(c, "remoteRoomId", path, roomByID, roomByName)
		apply(c, "localRackId", path, rackByID, rackByCode)
		apply(c, "remoteRackId", path, rackByID, rackByCode)
		apply(c, "localDeviceId", path, deviceByID, deviceByName)
		apply(c, "remoteDeviceId", path, deviceByID, deviceByName)
	}
	return fixes
}

// ---------------------------------------------------------------- 工具：校验

func (m *mcpServer) toolValidate(args map[string]any) (any, error) {
	ds := Dataset{}
	if raw, ok := args["data"].(map[string]any); ok && raw != nil {
		b, err := json.Marshal(raw)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(b, &ds); err != nil {
			return nil, fmt.Errorf("data 结构无法解析: %w", err)
		}
		ds.normalize()
	} else {
		loaded, err := m.store.Load()
		if err != nil {
			return nil, err
		}
		ds = loaded
	}
	// 允许引用写成名称（与导入路径保持一致，避免同样的数据在两处得到不同结论）
	resolved := resolveReferences(&ds)
	all := validateDataset(ds)
	errs, warns := splitIssues(all)
	return map[string]any{
		"ok":       len(errs) == 0,
		"source":   map[bool]string{true: "参数 data", false: "当前数据库"}[args["data"] != nil],
		"counts":   countsOf(ds),
		"resolved": resolved,
		"errors":   errs,
		"warnings": warns,
	}, nil
}

// ---------------------------------------------------------------- 工具：导入预演

func parseDatasetArg(args map[string]any) (Dataset, error) {
	raw, ok := args["data"].(map[string]any)
	if !ok || raw == nil {
		return Dataset{}, fmt.Errorf("缺少 data 参数")
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return Dataset{}, err
	}
	var in Dataset
	if err := json.Unmarshal(b, &in); err != nil {
		return Dataset{}, fmt.Errorf("data 结构无法解析: %w", err)
	}
	in.normalize()
	return in, nil
}

func (m *mcpServer) mergeMode(args map[string]any) string {
	md := strings.ToLower(argStr(args, "mode"))
	if md != "replace" {
		return "merge"
	}
	return "replace"
}

// mergeDataset 把导入数据并入现有数据：同 id 覆盖、无 id 或新 id 追加。
func mergeDataset(base, add Dataset) Dataset {
	out := Dataset{Version: base.Version}
	if out.Version == "" {
		out.Version = "1.0"
	}
	merge := func(dst *[]map[string]any, src []map[string]any) {
		index := map[string]int{}
		for i, it := range *dst {
			if id := itemID(it); id != "" {
				index[id] = i
			}
		}
		for _, it := range src {
			cp := cloneMap(it)
			if id := itemID(cp); id != "" {
				if i, ok := index[id]; ok {
					(*dst)[i] = cp
					continue
				}
			}
			*dst = append(*dst, cp)
		}
	}
	merge(&out.Rooms, base.Rooms)
	merge(&out.Rooms, add.Rooms)
	merge(&out.Racks, base.Racks)
	merge(&out.Racks, add.Racks)
	merge(&out.Devices, base.Devices)
	merge(&out.Devices, add.Devices)
	merge(&out.Panels, base.Panels)
	merge(&out.Panels, add.Panels)
	merge(&out.Connections, base.Connections)
	merge(&out.Connections, add.Connections)
	out.normalize()
	return out
}

// assignMissingIDs 给没有 id 的记录补一个 id，并让子表通过「同批次内的名称」能引用到父表。
// 简化处理：只补 id，不猜引用 —— 引用错了更有害。
func assignMissingIDs(ds *Dataset) (int, map[string]string) {
	assigned := map[string]string{}
	n := 0
	fix := func(list []map[string]any, label string) {
		for _, it := range list {
			if itemID(it) == "" {
				id := generateID()
				it["id"] = id
				assigned[label+"/"+mcpStr(it, "name", "code")] = id
				n++
			}
		}
	}
	fix(ds.Rooms, "rooms")
	fix(ds.Racks, "racks")
	fix(ds.Devices, "devices")
	fix(ds.Panels, "panels")
	fix(ds.Connections, "connections")
	return n, assigned
}

type planOut struct {
	OK        bool           `json:"ok"`
	Mode      string         `json:"mode"`
	Counts    map[string]int `json:"counts"`
	Delta     map[string]int `json:"delta,omitempty"`
	Resolved  []refFix       `json:"resolved"`
	Conflicts []issue        `json:"conflicts"`
	Errors    []issue        `json:"errors"`
	Warnings  []issue        `json:"warnings"`
	Questions []question     `json:"questions"`
	Next      string         `json:"next"`
	// Existing = 库里原本就存在的 error 条数（不计入 ok 判定）
	Existing int            `json:"existingIssues"`
	Current  map[string]any `json:"current,omitempty"`
}

func (m *mcpServer) buildPlan(args map[string]any, label string) (*planOut, Dataset, error) {
	in, err := parseDatasetArg(args)
	if err != nil {
		return nil, Dataset{}, err
	}
	assigned, idMap := assignMissingIDs(&in)
	resolved := resolveReferences(&in)

	cur, err := m.store.Load()
	if err != nil {
		return nil, Dataset{}, err
	}
	mode := m.mergeMode(args)

	final := in
	if mode == "merge" {
		final = mergeDataset(cur, in)
	}

	// 先给库里现有数据做一次同样的校验，用来标记「本来就有的问题」：
	// merge 模式下这些不应该算到本次导入头上，否则用户库里有一条历史脏数据，
	// 任何导入都会被判失败，模型还以为是自己的数据有问题。
	baseKeys := map[string]bool{}
	for _, is := range validateDataset(cur) {
		baseKeys[is.Code+"|"+is.Message] = true
	}

	all := validateDataset(final)
	for i := range all {
		if baseKeys[all[i].Code+"|"+all[i].Message] {
			all[i].PreExisting = true
		}
	}
	errs, warns := splitIssues(all)
	newErrs := []issue{}
	for _, e := range errs {
		if !e.PreExisting {
			newErrs = append(newErrs, e)
		}
	}
	preExisting := len(errs) - len(newErrs)

	// 追问只针对本次导入的记录 + 本次新出现的问题
	qs := buildQuestions(in, final, append(append([]issue{}, newErrs...), warns...))

	delta := map[string]int{}
	cc, fc := countsOf(cur), countsOf(final)
	for k := range fc {
		delta[k] = fc[k] - cc[k]
	}

	out := &planOut{
		OK:        len(newErrs) == 0,
		Mode:      mode,
		Counts:    fc,
		Delta:     delta,
		Resolved:  resolved,
		Conflicts: []issue{},
		Errors:    errs,
		Warnings:  warns,
		Questions: qs,
		Existing:  preExisting,
		Current: map[string]any{
			"rev":    cur.Rev,
			"counts": cc,
		},
	}
	if assigned > 0 {
		_ = idMap
		out.Warnings = append(out.Warnings, issue{
			Code: "W_ID_ASSIGNED", Level: "warning", Path: label,
			Message: fmt.Sprintf("有 %d 条记录没带 id，已自动分配", assigned),
			Hint:    "如果这些记录本意是「引用」已有数据，请改用已有记录的 id，否则会被当成新增",
		})
	}
	switch {
	case len(newErrs) > 0:
		out.Next = "存在 errors，请先修正；并把 questions 里缺的信息问用户补齐，然后再次调用 dcview_plan_import。"
	case len(qs) > 0:
		out.Next = "本次导入本身没有错误，但仍有 questions 需要向用户确认。补齐后再次调用 dcview_plan_import，再 dcview_commit_import。"
	case preExisting > 0:
		out.Next = fmt.Sprintf("可以落库。另外提示：库里本来就有 %d 条既有问题（errors 里 preExisting=true 的那些），"+
			"与本次导入无关，不影响提交，但建议提醒用户抽空修正。", preExisting)
	default:
		out.Next = "校验通过且没有待确认项，可以直接调用 dcview_commit_import 落库。"
	}
	return out, final, nil
}

func (m *mcpServer) toolPlan(args map[string]any) (any, error) {
	out, _, err := m.buildPlan(args, "data")
	return out, err
}

// ---------------------------------------------------------------- 工具：落库

func (m *mcpServer) toolCommit(args map[string]any) (any, error) {
	plan, final, err := m.buildPlan(args, "data")
	if err != nil {
		return nil, err
	}
	if !plan.OK {
		blocking := []issue{}
		for _, e := range plan.Errors {
			if !e.PreExisting {
				blocking = append(blocking, e)
			}
		}
		return map[string]any{
			"ok":        false,
			"committed": false,
			"reason":    "校验未通过，已拒绝写入（数据未发生任何变化）",
			"errors":    blocking,
			"questions": plan.Questions,
			"next":      plan.Next,
		}, nil
	}

	// 乐观锁：客户端带上读到的 rev，期间被别的窗口改过就拒绝，避免静默覆盖
	if rev, ok := argInt(args, "expectRev"); ok {
		if cur, err := m.store.rev(); err == nil && int(cur) != rev {
			return map[string]any{
				"ok": false, "committed": false,
				"reason": fmt.Sprintf("数据已被其他窗口修改（当前 rev=%d，你提供的是 %d），请重新 dcview_query 后再提交", cur, rev),
			}, nil
		}
	}

	force := argBool(args, "force")
	res, err := m.store.Apply(final, force)
	if err != nil {
		if strings.Contains(err.Error(), "mass_delete") {
			return map[string]any{
				"ok": false, "committed": false,
				"reason": "服务端拦截了这次写入：" + strings.TrimPrefix(err.Error(), "mass_delete: "),
				"hint":   "本次写入会删掉库里大半记录。确认确实要整体替换时，请带上 force=true 重新调用。",
			}, nil
		}
		return nil, err
	}

	return map[string]any{
		"ok":        true,
		"committed": true,
		"mode":      plan.Mode,
		"changed":   res.Changed,
		"rev":       res.Rev,
		"counts":    res.Counts,
		"savedAt":   res.SavedAt,
		"backuped":  res.Backuped,
		"warnings":  plan.Warnings,
		"message": fmt.Sprintf("已写入 %d 行，当前 rev=%d。若需回退，可在网页「备份管理」里恢复最近的快照。",
			res.Changed, res.Rev),
	}, nil
}

// ---------------------------------------------------------------- 工具：Skill

// toolSkill 读写作业规范。写操作立刻生效，客户端下一次 resources/read 就能拿到新版本。
func (m *mcpServer) toolSkill(args map[string]any) (any, error) {
	action := strings.ToLower(argStr(args, "action"))
	if action == "" {
		action = "get"
	}
	switch action {
	case "get":
	case "set", "append":
		content := argStr(args, "content")
		if content == "" {
			return nil, fmt.Errorf("action=%s 需要提供 content", action)
		}
		if action == "append" {
			cur, _, _, _ := m.skill()
			content = strings.TrimRight(cur, "\n") + "\n\n" + content
		}
		if err := m.store.SetSkill(content); err != nil {
			return nil, fmt.Errorf("保存 Skill 失败: %w", err)
		}
	case "reset":
		if err := m.store.SetSkill(""); err != nil {
			return nil, fmt.Errorf("恢复默认 Skill 失败: %w", err)
		}
	default:
		return nil, fmt.Errorf("未知 action: %s（可用: get / set / append / reset）", action)
	}

	text, custom, updated, _ := m.skill()
	out := map[string]any{
		"ok":        true,
		"action":    action,
		"custom":    custom,                       // false = 正在使用内置默认值
		"length":    utf8.RuneCountInString(text), // 字数，与网页上显示的「N 字」一致
		"bytes":     len(text),                    // UTF-8 字节数
		"uri":       mcpSkillURI,
		"prompt":    mcpSkillPrompt,
		"updatedAt": updated,
		"note": "Skill 已生效：客户端可通过 resources/read 或 prompts/get 读取，" +
			"完成 initialize 的客户端还需重新读取一次才会拿到新版本。",
	}
	if action == "get" {
		out["content"] = text
	}
	return out, nil
}

// ---------------------------------------------------------------- HTTP 传输

// handleMCP 实现 MCP Streamable HTTP 传输：
//
//	POST /mcp  —— JSON-RPC 请求（支持单条与批量）
//	GET  /mcp  —— 规范里的服务端推送通道，本实现无推送，返回 405 让客户端走 POST
//	DELETE /mcp —— 结束会话，直接 204
//
// 响应默认是 application/json；仅当客户端明确只要 text/event-stream 时才用 SSE。
func (m *mcpServer) handleHTTP(w http.ResponseWriter, r *http.Request) {
	if !m.enabled {
		fail(w, http.StatusNotFound, "MCP 服务已关闭（启动时加 -mcp 打开）")
		return
	}
	switch r.Method {
	case http.MethodGet:
		w.Header().Set("Allow", "POST, DELETE")
		fail(w, http.StatusMethodNotAllowed, "请用 POST 发送 JSON-RPC 请求")
		return
	case http.MethodDelete:
		w.WriteHeader(http.StatusNoContent)
		return
	case http.MethodPost:
	default:
		w.Header().Set("Allow", "POST, DELETE")
		fail(w, http.StatusMethodNotAllowed, "不支持的请求方法")
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, rpcErr(nil, -32700, "读取请求体失败"))
		return
	}
	body = bytes.TrimSpace(body)
	if len(body) == 0 {
		writeJSON(w, http.StatusBadRequest, rpcErr(nil, -32700, "空请求体"))
		return
	}

	var out []*rpcResponse
	if body[0] == '[' { // 批量
		var reqs []*rpcRequest
		if err := json.Unmarshal(body, &reqs); err != nil {
			writeJSON(w, http.StatusBadRequest, rpcErr(nil, -32700, "JSON 解析失败: "+err.Error()))
			return
		}
		for _, req := range reqs {
			if req == nil {
				continue
			}
			if resp := m.dispatch(req, w); resp != nil {
				out = append(out, resp)
			}
		}
	} else {
		var req rpcRequest
		if err := json.Unmarshal(body, &req); err != nil {
			writeJSON(w, http.StatusBadRequest, rpcErr(nil, -32700, "JSON 解析失败: "+err.Error()))
			return
		}
		if resp := m.dispatch(&req, w); resp != nil {
			out = append(out, resp)
		}
	}

	switch len(out) {
	case 0:
		w.WriteHeader(http.StatusAccepted) // 全是通知
	case 1:
		m.writeRPC(w, r, out[0])
	default:
		m.writeRPCList(w, r, out)
	}
}

func (m *mcpServer) dispatch(req *rpcRequest, w http.ResponseWriter) *rpcResponse {
	// 没有 id 的是通知（如 notifications/initialized）：不产生任何响应。
	// 注意别在这里给 ID 兜底成 "null" —— 那会让通知看起来像请求，进而被回一个 -32601 错误。
	if len(req.ID) == 0 {
		return nil
	}
	if req.Method == "initialize" {
		// 规范要求 initialize 时下发会话 id，后续请求带上即可（本实现无状态，不作强校验）
		if w.Header().Get("Mcp-Session-Id") == "" {
			w.Header().Set("Mcp-Session-Id", generateToken())
		}
	}
	return m.handleRPC(req)
}

func wantsSSE(r *http.Request) bool {
	accept := strings.ToLower(r.Header.Get("Accept"))
	return strings.Contains(accept, "text/event-stream") && !strings.Contains(accept, "application/json")
}

func (m *mcpServer) writeRPC(w http.ResponseWriter, r *http.Request, resp *rpcResponse) {
	b, _ := json.Marshal(resp)
	if wantsSSE(r) {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("event: message\ndata: " + string(b) + "\n\n"))
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(b)
}

func (m *mcpServer) writeRPCList(w http.ResponseWriter, r *http.Request, list []*rpcResponse) {
	b, _ := json.Marshal(list)
	if wantsSSE(r) {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("event: message\ndata: " + string(b) + "\n\n"))
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(b)
}

// handleInfo 给网页「MCP 服务」页提供接入信息（地址、命令、工具清单、写入能力、Skill 概况）。
func (m *mcpServer) handleInfo(w http.ResponseWriter, r *http.Request) {
	text, custom, updated, _ := m.skill()
	skillBrief := map[string]any{
		"uri":       mcpSkillURI,
		"prompt":    mcpSkillPrompt,
		"tool":      "dcview_skill",
		"custom":    custom,
		"length":    utf8.RuneCountInString(text),
		"bytes":     len(text),
		"updatedAt": updated,
	}
	// 写入能力：读工具与写工具分开列，避免用户以为 MCP 只能查
	writeBrief := map[string]any{
		"supported":   true,
		"writeTools":  []string{"dcview_commit_import", "dcview_skill"},
		"readTools":   []string{"dcview_query", "dcview_validate", "dcview_plan_import", "dcview_skill"},
		"transaction": "写入走 Store.Apply()：逐行 diff、rev 乐观锁、批量删除拦截，与网页端完全一致",
		"guards": []string{
			"存在 error 的数据一律拒绝写入（端口独占 / U 位不重叠 / 坐标不冲突 / 引用完整性）",
			"实际写入前自动生成一份快照备份，可在「备份管理」里一键回退",
			"可用 -mcp=false 整体关闭 MCP（含写入）",
		},
	}
	if !m.enabled {
		writeJSON(w, http.StatusOK, map[string]any{
			"enabled": false,
			"hint":    "MCP 服务已关闭。用 DCView.exe -mcp 启动即可开启（默认开启）。",
			"skill":   skillBrief,
			"write":   writeBrief,
		})
		return
	}
	exposed := m.port > 0
	lan := ""
	if exposed {
		for _, u := range lanURLs(m.port) {
			lan = strings.TrimSuffix(u, "/") + "/mcp"
			break
		}
	}
	toolBriefs := make([]map[string]any, 0, len(mcpTools))
	for _, t := range mcpTools {
		toolBriefs = append(toolBriefs, map[string]any{
			"name":        t.Name,
			"description": t.Description,
			"schema":      t.InputSchema,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":         true,
		"protocolVersion": mcpProtocolVersion,
		"server":          map[string]any{"name": mcpServerName, "version": mcpServerVersion},
		"http": map[string]any{
			"transport": "streamable-http",
			"url":       fmt.Sprintf("http://127.0.0.1:%d/mcp", m.port),
			"lanUrl":    lan,
			"method":    "POST",
		},
		"stdio": map[string]any{
			"transport": "stdio",
			"command":   m.exePath,
			"args":      []string{"-mcp-stdio"},
		},
		"skill":  skillBrief,
		"write":  writeBrief,
		"counts": m.store.Counts(),
		"tools":  toolBriefs,
	})
}

// handleSkill 供网页「MCP 服务 → Skill」编辑用。
//
//	GET  /api/mcp/skill        → {content, custom, updatedAt, defaultContent}
//	POST /api/mcp/skill        → {content:"..."} 保存，或 {"reset":true} 恢复默认
//
// 与业务数据分开：Skill 存在 meta 表，不参与 rev 与备份，所以编辑它不会影响前端的乐观锁。
func (m *mcpServer) handleSkill(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		text, custom, updated, err := m.store.GetSkill()
		if err != nil {
			fail(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"content":        text,
			"custom":         custom,
			"updatedAt":      updated,
			"defaultContent": defaultSkill,
			"length":         utf8.RuneCountInString(text),
			"bytes":          len(text),
			"uri":            mcpSkillURI,
			"prompt":         mcpSkillPrompt,
		})

	case http.MethodPost:
		var body struct {
			Content string `json:"content"`
			Reset   bool   `json:"reset"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&body); err != nil {
			fail(w, http.StatusBadRequest, "请求体解析失败: "+err.Error())
			return
		}
		if !body.Reset && strings.TrimSpace(body.Content) == "" {
			fail(w, http.StatusBadRequest, "内容为空。要恢复默认请传 {\"reset\":true}")
			return
		}
		save := body.Content
		if body.Reset {
			save = "" // 空串 = 回到内置默认值
		}
		if err := m.store.SetSkill(save); err != nil {
			fail(w, http.StatusInternalServerError, "保存失败: "+err.Error())
			return
		}
		text, custom, updated, _ := m.store.GetSkill()
		log.Printf("Skill 已更新（%d 字, custom=%v）", utf8.RuneCountInString(text), custom)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"custom":    custom,
			"length":    utf8.RuneCountInString(text),
			"bytes":     len(text),
			"updatedAt": updated,
			"content":   text,
		})

	default:
		w.Header().Set("Allow", "GET, POST")
		fail(w, http.StatusMethodNotAllowed, "不支持的请求方法")
	}
}

// ---------------------------------------------------------------- stdio 传输

// runMCPStdio 走 stdin/stdout 的 JSON-RPC（一行一条消息）。
// 客户端以子进程方式拉起本 exe，因此这里自己打开数据库，
// 不依赖主服务是否在运行；写入同样走 Store.Apply，备份与拦截一样生效。
func runMCPStdio(st *Store) {
	m := newMCPServer(st, 0, true)
	log.SetOutput(os.Stderr) // stdout 只能有协议消息
	log.Printf("DCView MCP (stdio) 已就绪，数据库: %s", st.path)

	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 0, 1<<20), 32<<20)
	out := bufio.NewWriter(os.Stdout)

	for in.Scan() {
		line := bytes.TrimSpace(in.Bytes())
		if len(line) == 0 {
			continue
		}
		var resp *rpcResponse
		if line[0] == '[' {
			var reqs []*rpcRequest
			if err := json.Unmarshal(line, &reqs); err != nil {
				resp = rpcErr(nil, -32700, "JSON 解析失败: "+err.Error())
			} else {
				list := []*rpcResponse{}
				for _, req := range reqs {
					if req == nil {
						continue
					}
					if r := m.handleRPC(req); r != nil {
						list = append(list, r)
					}
				}
				if len(list) == 0 {
					continue
				}
				b, _ := json.Marshal(list)
				out.Write(b)
				out.WriteByte('\n')
				out.Flush()
				continue
			}
		} else {
			var req rpcRequest
			if err := json.Unmarshal(line, &req); err != nil {
				resp = rpcErr(nil, -32700, "JSON 解析失败: "+err.Error())
			} else {
				if r := m.handleRPC(&req); r != nil {
					resp = r
				} else {
					continue
				}
			}
		}
		if resp == nil {
			continue
		}
		b, err := json.Marshal(resp)
		if err != nil {
			log.Printf("序列化响应失败: %v", err)
			continue
		}
		out.Write(b)
		out.WriteByte('\n')
		out.Flush()
	}
	if err := in.Err(); err != nil {
		log.Printf("MCP stdin 读取结束: %v", err)
	}
}
