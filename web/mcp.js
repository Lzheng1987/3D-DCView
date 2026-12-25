/**
 * mcp.js —— 「MCP 服务」页面
 *
 * 上：接入信息（HTTP 地址 / stdio 命令 / 客户端配置 / 写入能力 / 工具清单）
 * 下：Skill 编辑器 —— 一份 Markdown，通过 MCP 的 resources / prompts / tool 三条通道
 *     暴露给客户端，决定模型「怎么规划布局与接线、缺信息时问什么」。
 *
 * 接入信息与 Skill 都来自服务端（端口 / exe 路径 / 是否开启都是运行期才知道的，不能写死）：
 *   GET  /api/mcp/info    → 地址、命令、工具、写入能力、Skill 概况
 *   GET  /api/mcp/skill   → Skill 正文 + 默认正文
 *   POST /api/mcp/skill   → 保存（{content}）或恢复默认（{reset:true}）
 */
(function () {
    'use strict';

    function esc(s) {
        return String(s == null ? '' : s).replace(/[<>&"]/g,
            (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
    }

    function fmtTime(s) {
        if (!s) return '';
        const d = new Date(s);
        if (isNaN(d.getTime())) return s;
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    /** 一行「值 + 复制按钮」 */
    function copyRow(label, value) {
        return `
            <div class="mcp-row">
                <div class="mcp-label">${esc(label)}</div>
                <div class="mcp-value">
                    <code>${esc(value)}</code>
                    <button class="btn btn-sm" data-copy="${esc(value)}" data-copy-label="${esc(label)}">复制</button>
                </div>
            </div>`;
    }

    const MCP = {
        /** 渲染「MCP 服务」页面（由 ui.switchMenu('mcp') 调用） */
        render() {
            const content = document.getElementById('content-area');
            if (!content) return;
            content.innerHTML = `
                <div class="mcp-layout">
                    <div class="card">
                        <div class="card-header">
                            <h3>MCP 服务</h3>
                            <span class="mcp-status" id="mcp-status">检测中…</span>
                        </div>
                        <div id="mcp-body"><div class="empty-state"><h4>加载中…</h4></div></div>
                    </div>
                    <div class="card">
                        <div class="card-header">
                            <h3>Skill（模型作业规范）</h3>
                            <div class="mcp-actions">
                                <button class="btn btn-sm" id="sk-copy">复制全文</button>
                                <button class="btn btn-sm" id="sk-reset">恢复默认</button>
                                <button class="btn btn-sm btn-primary" id="sk-save">保存</button>
                            </div>
                        </div>
                        <div id="skill-body"><div class="empty-state"><h4>加载中…</h4></div></div>
                    </div>
                </div>
            `;
            this.bindShell();
            this.loadMCP();
            this.loadSkill();
        },

        bindShell() {
            const root = document.getElementById('content-area');
            if (!root) return;
            const bind = (id, fn) => {
                const el = root.querySelector('#' + id);
                if (el) el.onclick = fn;
            };
            bind('sk-save', () => this.saveSkill());
            bind('sk-reset', () => this.resetSkill());
            bind('sk-copy', () => {
                const ed = document.getElementById('sk-editor');
                if (ed) this.copy(ed.value, 'Skill 全文');
            });
        },

        // ------------------------------------------------------------ 接入信息

        async loadMCP() {
            const body = document.getElementById('mcp-body');
            const status = document.getElementById('mcp-status');
            if (!body) return;

            let info;
            try {
                const res = await fetch('/api/mcp/info', { cache: 'no-store' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                info = await res.json();
            } catch (err) {
                if (status) { status.textContent = '不可用'; status.className = 'mcp-status off'; }
                body.innerHTML = `<div class="empty-state"><h4>无法读取 MCP 状态</h4><p>${esc(err.message)}</p></div>`;
                return;
            }

            if (!info.enabled) {
                if (status) { status.textContent = '已关闭'; status.className = 'mcp-status off'; }
                body.innerHTML = `<div class="empty-state"><h4>MCP 服务已关闭</h4>` +
                    `<p>${esc(info.hint || '')}</p></div>`;
                this.bindMCP();
                return;
            }

            if (status) { status.textContent = '运行中'; status.className = 'mcp-status on'; }
            body.innerHTML = this.mcpHTML(info);
            this.bindMCP();
        },

        mcpHTML(info) {
            const httpUrl = (info.http && info.http.url) || '';
            const lanUrl = (info.http && info.http.lanUrl) || '';
            const exe = (info.stdio && info.stdio.command) || '';
            const args = (info.stdio && info.stdio.args) || [];

            const httpCfg = JSON.stringify({ mcpServers: { dcview: { type: 'http', url: httpUrl } } }, null, 2);
            const stdioCfg = JSON.stringify({ mcpServers: { dcview: { command: exe, args: args } } }, null, 2);

            const tools = (info.tools || []).map((t) => {
                const w = /commit_import|dcview_skill/.test(t.name);
                return `
                <details class="mcp-tool">
                    <summary><code>${esc(t.name)}</code>${w ? '<span class="mcp-flag write">写</span>' : '<span class="mcp-flag read">读</span>'}</summary>
                    <p>${esc(t.description)}</p>
                </details>`;
            }).join('');

            const counts = info.counts || {};
            const brief = `rooms ${counts.rooms || 0} · racks ${counts.racks || 0} · devices ${counts.devices || 0} · panels ${counts.panels || 0} · connections ${counts.connections || 0}`;

            const wr = info.write || {};
            const guards = (wr.guards || []).map((g) => `<li>${esc(g)}</li>`).join('');

            return `
                <p class="mcp-intro">让任何支持 <b>MCP 协议</b>的客户端直接<b>读写</b>本系统的数据：
                   上传机房文档或设备清单，由客户端解析后调用本服务，一键生成机房、机柜、设备与接线；
                   信息不全时客户端会反过来向你追问。</p>

                <div class="mcp-grid">
                    <div class="mcp-col">
                        <h4 class="mcp-section">接入地址（HTTP，推荐）</h4>
                        ${copyRow('本机', httpUrl)}
                        ${lanUrl ? copyRow('局域网（需访问令牌）', lanUrl) : ''}
                        <div class="mcp-note">POST JSON-RPC 2.0，无需额外安装。本机访问不需要令牌。</div>

                        <h4 class="mcp-section">接入命令（stdio）</h4>
                        ${copyRow('启动命令', `"${exe}" ${args.join(' ')}`)}
                        <div class="mcp-note">由客户端拉起本进程、自行打开数据库，不依赖主服务是否在线，也不占用端口。</div>

                        <h4 class="mcp-section">读写能力</h4>
                        <p class="mcp-note"><b class="mcp-yes">✓ 支持写入</b>：${esc(wr.transaction || '')}</p>
                        ${guards ? `<ul class="mcp-guards">${guards}</ul>` : ''}
                    </div>

                    <div class="mcp-col">
                        <h4 class="mcp-section">客户端配置</h4>
                        <details class="mcp-tool">
                            <summary>HTTP（推荐 · Streamable）</summary>
                            <p>适用于支持 HTTP / Streamable 传输的 MCP 客户端：在客户端「自定义连接器 / 添加 MCP 服务」处选择
                            <b>HTTP</b> 类型，地址填左侧的接入地址，保存后按客户端提示<b>信任 / 启用</b>该服务。
                            本机访问免令牌；局域网地址首次连接需在地址后带 <code>?token=访问令牌</code>（令牌见启动日志或 <code>dcview.json</code>）。</p>
                            <pre class="mcp-pre">${esc(httpCfg)}</pre>
                        </details>
                        <details class="mcp-tool">
                            <summary>STDIO</summary>
                            <p>适用于只支持 STDIO 传输的 MCP 客户端：传输类型选 <b>STDIO</b>（标准输入 / 输出），
                            命令填左侧启动命令里的 exe 绝对路径，参数固定为 <code>-mcp-stdio</code>。
                            进程由客户端拉起、自行打开数据库，主服务不在线也能用；首次连接报「运行失败」多为客户端启动时序问题，重试一次即可。</p>
                            <pre class="mcp-pre">${esc(stdioCfg)}</pre>
                        </details>
                        <p class="mcp-note">两种传输共用同一套工具、校验规则与 Skill，按客户端支持的传输类型任选其一即可。</p>

                        <h4 class="mcp-section">Skill 怎么给到客户端</h4>
                        <p class="mcp-note">下方那份 Skill 通过 MCP 标准协议暴露，<b>任何客户端都能拿到</b>，不依赖它自身是否支持 Skill 文件：</p>
                        <ol class="mcp-steps">
                            <li>资源 <code>${esc((info.skill && info.skill.uri) || '')}</code></li>
                            <li>提示词 <code>${esc((info.skill && info.skill.prompt) || '')}</code></li>
                            <li>工具 <code>dcview_skill</code>（action=get）</li>
                        </ol>
                    </div>
                </div>

                <h4 class="mcp-section">可用工具</h4>
                <ol class="mcp-steps">
                    <li><code>dcview_query</code> 读取现状</li>
                    <li><code>dcview_plan_import</code> 预演 + 追问缺口</li>
                    <li><code>dcview_commit_import</code> 落库（写前自动备份）</li>
                    <li><code>dcview_skill</code> 读写作业规范</li>
                </ol>
                ${tools}
                <div class="mcp-note">校验规则内置在服务端：端口独占、U 位不重叠、机柜坐标不冲突、引用完整性。
                    任何客户端都绕不过去，落库前会自动生成快照备份。</div>

                <div class="mcp-foot">当前数据：${esc(brief)}</div>
            `;
        },

        // ------------------------------------------------------------ Skill 编辑器

        async loadSkill() {
            const body = document.getElementById('skill-body');
            if (!body) return;
            let data;
            try {
                const res = await fetch('/api/mcp/skill', { cache: 'no-store' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                data = await res.json();
            } catch (err) {
                body.innerHTML = `<div class="empty-state"><h4>无法读取 Skill</h4><p>${esc(err.message)}</p></div>`;
                return;
            }
            this._skill = data;
            body.innerHTML = `
                <div class="skill-meta">
                    <span class="skill-badge ${data.custom ? 'custom' : ''}" id="sk-badge">${data.custom ? '自定义' : '内置默认'}</span>
                    <span id="sk-len">${data.length != null ? data.length : (data.content ? data.content.length : 0)} 字</span>
                    ${data.updatedAt ? `<span>更新于 ${esc(fmtTime(data.updatedAt))}</span>` : ''}
                    <span>生效地址 <code>${esc(data.uri || '')}</code></span>
                </div>
                <textarea id="sk-editor" class="skill-editor" spellcheck="false"
                    placeholder="在这里写作业规范：字段字典、文档→字段映射、分布与接线规则、缺信息时该问什么…">${esc(data.content || '')}</textarea>
                <div class="mcp-note">保存后立刻生效：客户端下一次
                    <code>resources/read</code> / <code>prompts/get</code> / <code>dcview_skill</code> 拿到的就是新内容。
                    已建立连接的客户端需要重新读一次（或重启会话）才会刷到新版本。
                    Skill 只描述「策略」——端口独占、U 位不重叠这类硬约束由服务端强制，改不了也绕不过。</div>
            `;
        },

        collect() {
            const ed = document.getElementById('sk-editor');
            return ed ? ed.value : '';
        },

        refreshMeta(res) {
            const badge = document.getElementById('sk-badge');
            const len = document.getElementById('sk-len');
            if (badge) {
                badge.textContent = res.custom ? '自定义' : '内置默认';
                badge.className = 'skill-badge' + (res.custom ? ' custom' : '');
            }
            if (len) len.textContent = (res.length != null ? res.length : 0) + ' 字';
        },

        async saveSkill() {
            const content = this.collect();
            if (!content.trim()) {
                ui.alert('Skill 内容不能为空。要恢复默认请点「恢复默认」。');
                return;
            }
            const btn = document.querySelector('#content-area #sk-save');
            if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
            try {
                const res = await fetch('/api/mcp/skill', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: content })
                });
                const out = await res.json();
                if (!res.ok) throw new Error(out.error || 'HTTP ' + res.status);
                this.refreshMeta(out);
                if (window.store) store.setStatus(`Skill 已保存（${out.length} 字，已对 MCP 客户端生效）`, 'ok', 4000);
            } catch (err) {
                ui.alert('保存 Skill 失败：' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = '保存'; }
            }
        },

        resetSkill() {
            ui.confirmDialog({
                title: '恢复默认 Skill',
                danger: true,
                message: '确定丢弃当前自定义内容、恢复成内置的默认作业规范吗？<br><br>' +
                    '恢复后仍可继续编辑，但被覆盖的内容无法找回。',
                confirmText: '恢复默认',
                onConfirm: async () => {
                    try {
                        const res = await fetch('/api/mcp/skill', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ reset: true })
                        });
                        const out = await res.json();
                        if (!res.ok) throw new Error(out.error || 'HTTP ' + res.status);
                        const ed = document.getElementById('sk-editor');
                        if (ed) ed.value = out.content || '';
                        this.refreshMeta(out);
                        if (window.store) store.setStatus('已恢复默认 Skill', 'ok', 4000);
                    } catch (err) {
                        ui.alert('恢复默认失败：' + err.message);
                    }
                }
            });
        },

        // ------------------------------------------------------------ 复制

        bindMCP() {
            const root = document.getElementById('content-area');
            if (!root) return;
            root.querySelectorAll('[data-copy]').forEach((btn) => {
                btn.onclick = () => this.copy(btn.dataset.copy, btn.dataset.copyLabel);
            });
        },

        /** 复制到剪贴板。localhost 是安全上下文可直接用 Clipboard API；
         *  局域网 IP（非安全上下文）或权限被拒时，回退到 execCommand。 */
        async copy(text, label) {
            let done = false;
            if (navigator.clipboard && window.isSecureContext) {
                try {
                    await navigator.clipboard.writeText(text);
                    done = true;
                } catch (e) {
                    done = false;   // 权限被拒 / 无用户手势：交给下面的兜底
                }
            }
            if (!done) {
                try {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed';
                    ta.style.top = '-1000px';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    ta.setSelectionRange(0, text.length);
                    done = document.execCommand('copy');
                    document.body.removeChild(ta);
                } catch (e) {
                    done = false;
                }
            }
            if (done) {
                if (window.store) store.setStatus('已复制' + (label ? '：' + label : ''), 'ok', 4000);
            } else {
                ui.alert('复制失败，请手动选中文本复制');
            }
        }
    };

    window.mcpManager = MCP;
})();
