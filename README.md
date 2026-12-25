# 3D-DCView — 郑同学-3D数据中心

一个 **Go 单文件、开箱即用**的数据中心（机房）可视化管理系统：用 Three.js 在浏览器里以 3D 方式呈现机房、机柜、设备、面板与接线，数据由内嵌 SQLite 持久化，前端页面与三维引擎全部编译进一个 exe，无需安装 Node / Python / 数据库。

## 特性

- **单文件部署**：`go:embed` 内嵌整个 `web/` 目录（含本地化 Three.js），编译得到一个 exe，双击即用、完全离线。
- **全链路 3D 可视化**：机房 → 机柜 → 设备 → 面板 → 接线，支持旋转、缩放、平移、设备详情与连线展示。
- **面板设计器**：可视化拖拽添加网口 / 光口 / USB / 串口 / 电源 / 风扇，支持接口命名与矩形、圆形、直线绘制。
- **多机房隔离**：机柜、设备、面板、接线按当前机房过滤；当前机房记忆在浏览器本地。
- **自动落库与数据安全**：写前快照备份、`rev` 乐观锁、批量删除拦截、备份轮转、WAL 退出合并、`.roomdb` 导入导出。
- **局域网与移动端**：支持手机 / 平板访问及手势操作，一键脚本放行防火墙，可选访问令牌。
- **内置 MCP 服务**：HTTP（Streamable）与 stdio 双传输，提供 5 个工具与可编辑 Skill，让 AI 客户端直接读写机房数据。

## 功能概览

| 菜单 | 说明 |
| --- | --- |
| 可视场景 | 全屏 3D 机房视图，浅色背景，点击设备查看详情与对端连接 |
| 机房管理 | 机房增删改查、基础信息维护；「操作」列选择当前机房 |
| 机柜管理 | 机柜增删改查、3D 坐标、U 数、朝向与偏移、自定义颜色 |
| 设备管理 | 设备增删改查、分类 / 品牌 / 型号 / 起止 U 位 / 面板关联、CSV 导出 |
| 面板管理 | 可视化面板设计器、接口库、图形绘制、命名与 `.modb` 备份恢复 |
| 接线管理 | 本端 / 对端设备与接口选择、网线 / 光纤、接口占用检测、CSV 导出 |
| 备份管理 | 立即备份 / 列表 / 一键恢复 / 下载、`.roomdb` 导入导出、JSON 导出 |
| MCP 服务 | 接入信息、客户端配置、工具清单、读写能力与在线 Skill 编辑器 |

## 快速开始

```bash
# 1. 需要 Go 1.26+
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o DCView.exe .

# 2. 双击 DCView.exe（默认监听 127.0.0.1:10009，自动打开浏览器）
```

首次运行会在 exe 同级自动创建 `data/dcview.db`（SQLite）与 `data/backups/`，无需手工建库。

> 本仓库**不包含**任何数据库、备份或运行配置；这些文件均由程序在运行时生成。

## 目录结构

```
3D-DCView/
├── main.go             # HTTP 路由、启动参数、局域网与令牌鉴权
├── store.go            # SQLite 表结构、按行 diff 写入、乐观锁、备份轮转、Skill 存取
├── mcp.go              # MCP 服务端：JSON-RPC 2.0、5 个工具、约束校验、HTTP/stdio 双传输
├── skill.go            # 内置默认 Skill（作业规范 Markdown）
├── console_windows.go  # Windows 控制台切 UTF-8
├── console_other.go    # 非 Windows 占位
├── lan_test.go         # 局域网访问判定与令牌鉴权单元测试
├── go.mod / go.sum
├── start-lan.bat       # 一键局域网启动（首次自动提权放行防火墙）
├── LICENSE             # MIT
└── web/                # 前端资源（编译期嵌入 exe）
    ├── index.html
    ├── app.js          # 入口与事件绑定
    ├── data.js         # 内存数据模型、当前机房记忆、导入导出
    ├── store.js        # 前端 ↔ 数据库同步层（自动保存 / 冲突处理）
    ├── ui.js           # 界面与各管理模块、3D 渲染
    ├── touch.js        # 移动端手势层
    ├── backup.js       # 备份管理页
    ├── mcp.js          # MCP 服务页
    ├── styles.css
    └── vendor/three.min.js
```

## 运行参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-port` | `10009` | 监听端口 |
| `-host` | `127.0.0.1` | 监听地址（默认仅本机） |
| `-lan` | `false` | 允许局域网访问，等价 `-host 0.0.0.0` |
| `-token` | 空 | 局域网访问令牌；`auto` 自动生成。留空则不校验（本机始终免验） |
| `-db` | exe 同级 `data/dcview.db` | 数据库文件路径 |
| `-backup-dir` | 数据库同级 `backups/` | 备份目录 |
| `-backup-keep` | `30` | 保留备份份数，`0` 关闭备份 |
| `-backup-interval` | `5m` | 自动备份最小间隔 |
| `-open` | `true` | 启动后自动打开浏览器 |
| `-mcp` | `true` | 开启内置 MCP 服务（`POST /mcp`） |
| `-mcp-stdio` | `false` | 以 MCP stdio 模式运行（由客户端拉起，不监听端口） |

```bash
./DCView.exe                     # 默认 127.0.0.1:10009
./DCView.exe -lan                # 手机/平板可访问，启动日志打印局域网地址
./DCView.exe -lan -token auto    # 局域网加令牌
./DCView.exe -port 9000          # 换端口
./DCView.exe -mcp=false          # 关闭 MCP 服务
./DCView.exe -mcp-stdio          # 作为 MCP stdio 子进程运行
```

> **参数会被记住**：启动时把本次的 `port / host / lan / token` 写入 exe 同级的 `dcview.json`，之后双击 exe 即沿用上次设置；命令行显式参数优先级最高。删掉 `dcview.json` 可恢复默认。

## 主要交互

- **自动保存**：任意增删改触发 1.2 秒防抖后自动 `POST /api/state?rev=N`；关闭页面前用 `sendBeacon` 兜底。无需手动「保存」按钮。
- **当前机房**：在「机房管理 → 操作」列点「选择」切换；选择只改浏览器本地状态（`localStorage['dcview.lastRoomId']`），不写数据库。
- **弹窗**：添加 / 编辑机柜、设备、面板、连线采用纵向 flex 三段式结构，标题栏与按钮栏固定，仅正文滚动。
- **状态胶囊**：只在出错时出现（离线、保存失败、数据被其他端修改）；备份完成等主动操作回执 4 秒后自动消失。

### 3D 视图手势（移动端）

| 手势 | 效果 |
| --- | --- |
| 单指拖动 | 旋转视角 |
| 双指拖动 | 平移视角 |
| 双指捏合 | 缩放 |
| 单指轻点设备 | 显示设备详情 |

面板设计器中的接口与图形也支持手指拖动；输入框字号 16px，避免 iOS 聚焦缩放。界面使用 `100dvh` 并适配 `env(safe-area-inset-*)`。

## 局域网访问

Windows 下最省事：双击 `start-lan.bat`。它会自动检查并放行防火墙入站规则（规则名 `DCView LAN Access (TCP)`，`profile=any`），然后以 `-lan` 启动并打印手机可用的地址。也可手动 `./DCView.exe -lan`。

连不上时按顺序排查：是否只绑定 `127.0.0.1`、防火墙是否放行、网络类别、是否同一 Wi-Fi（注意访客网络 AP 隔离）、地址是否填错。

需要限制局域网访问时加 `-token auto`，日志会给出形如 `http://192.168.1.21:10009/?token=xxxx` 的地址；手机首次访问后令牌写入 Cookie（30 天），本机 `127.0.0.1` 始终免验。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/state` | 读取全量数据（rooms / racks / devices / panels / connections + `rev`） |
| `POST` | `/api/state?rev=N` | 保存数据，`rev` 不一致返回 409（乐观锁） |
| `POST` | `/api/state?force=1` | 跳过乐观锁与批量删除拦截（用于已确认的覆盖操作） |
| `GET` | `/api/health` | 健康检查（端口、库路径、记录数、`rev`） |
| `GET` | `/api/export` | 下载完整数据 JSON |
| `GET` / `POST` | `/api/backups` | 备份列表 / 立即创建备份 |
| `POST` | `/api/backups/restore?name=xxx` | 用指定备份覆盖当前数据（恢复前自动再备份） |
| `GET` | `/api/backups/download?name=xxx` | 下载某份备份 |
| `GET` / `POST` | `/api/mcp/skill` | 读取 / 保存 Skill（`{"reset":true}` 恢复默认） |
| `GET` | `/api/mcp/info` | MCP 接入信息（HTTP 地址、stdio 命令、工具清单、Skill 概况） |
| `POST` | `/mcp` | MCP JSON-RPC 2.0 端点（Streamable HTTP） |

## MCP 服务

让支持 MCP 的客户端（如 WorkBuddy 等）直接读写本系统数据：上传机房文档或设备清单，由客户端解析后调用工具生成机房、机柜、设备与接线。

| 方式 | 入口 | 适用 |
| --- | --- | --- |
| HTTP（推荐） | `POST http://127.0.0.1:10009/mcp` | 支持 Streamable HTTP 的客户端 |
| stdio | `DCView.exe -mcp-stdio` | 仅支持 STDIO 的客户端，由客户端拉起进程 |

| 工具 | 作用 | 读写 |
| --- | --- | --- |
| `dcview_query` | 查询现状，供模型获取真实 id 与端口名 | 读 |
| `dcview_validate` | 只校验不写库：引用完整性、端口独占、U 位不重叠、机柜坐标冲突 | 读 |
| `dcview_plan_import` | 导入预演并返回 `questions[]`（缺什么信息） | 读 |
| `dcview_commit_import` | 校验通过后真正落库，写前自动生成快照备份 | 写 |
| `dcview_skill` | 读取 / 更新 Skill（`get` / `set` / `append` / `reset`） | 读 + 写 |

Skill 是一份 Markdown 作业规范，决定模型「怎么规划布局与接线、缺信息时该问什么」，可通过 `resources/read`（`dcview://skill/dcview-data-model`）、`prompts/get`（`dcview_skill`）和工具 `dcview_skill` 三条标准通道获取，也可在「MCP 服务」页直接编辑并保存。端口独占、U 位不重叠、坐标冲突、引用完整性等硬约束由服务端 `validateDataset()` 强制执行，不依赖 Skill 文本。

写入统一走 `Store.Apply()`，继承备份、`rev` 乐观锁与批量删除拦截；`-mcp=false` 只关闭 HTTP 端点，`/mcp` 返回 404，Skill 仍可在页面编辑。

## 数据安全

| 机制 | 作用 |
| --- | --- |
| 写前备份 | 写入前若备份已到期，先保存改动前的快照，任何覆盖都能回退 |
| 乐观锁（`rev`） | 防止拿到旧数据的页面覆盖新数据，冲突返回 409 |
| 批量删除拦截 | 单次保存若删掉过半（且 >10 条）记录则拒绝，除非显式 `force=1` |
| 备份轮转 | 按时间戳命名，默认保留最近 30 份 |
| 退出时 WAL 合并 | 关闭服务执行 `wal_checkpoint(TRUNCATE)`，`.db` 可直接拷贝做冷备 |
| 空库启动提示 | 库为空但存在备份时，日志提示可在「备份管理」一键恢复 |

每张表除索引列外均带 `data` 列保存完整原始 JSON，前端新增字段无需改表结构。

| 表 | 索引列 |
| --- | --- |
| `rooms` | `name` `location` `width` `height` |
| `racks` | `room_id` `code` `coord_x` `coord_y` `u_count` `direction` |
| `devices` | `room_id` `rack_id` `panel_id` `name` `category` `brand` `model` `u_start` `u_end` |
| `panels` | `name` `u_size` |
| `connections` | `local_*` `remote_*` `conn_type` |
| `meta` | `version` `rev` `saved_at` `created_at` |

## 技术栈

- 后端：Go 1.26+，`modernc.org/sqlite`（纯 Go，无需 CGO）
- 前端：原生 JavaScript（无框架依赖），Three.js r128（本地化于 `web/vendor/`，离线可用）
- 部署：`go:embed` 单文件 exe

## 开源协议

[MIT](./LICENSE) © 2026 郑同学
