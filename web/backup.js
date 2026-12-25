/**
 * backup.js —— 备份管理（只负责备份列表）
 *
 * 与其它模块一致：内容直接渲染在 #content-area 里，不使用弹窗。
 * 服务端每次真正产生改动时会按间隔自动生成快照（默认 5 分钟节流、保留 30 份），
 * 这里提供手动备份、备份列表、一键恢复、下载备份、导出 JSON / .roomdb，
 * 以及导入 .roomdb 文件（导入前的确认与落库逻辑在 app.js）。
 *
 * MCP 服务已独立成「MCP 服务」菜单页（见 mcp.js）。
 */
(function () {
    'use strict';

    function fmtSize(bytes) {
        if (!bytes) return '-';
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1024 / 1024).toFixed(2) + ' MB';
    }

    function fmtTime(s) {
        if (!s) return '-';
        const d = new Date(s);
        if (isNaN(d.getTime())) return s;
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }

    /** 备份文件名 → 可读时间（如 dcview_20260923_221500.json） */
    function fmtName(name) {
        const m = /dcview_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.json/.exec(name || '');
        if (!m) return name;
        return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
    }

    /** 轻量 HTML 转义（备份文件名 / 目录可能带特殊字符） */
    function esc(s) {
        return String(s == null ? '' : s).replace(/[<>&"]/g,
            (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
    }

    const Backup = {
        /** 渲染整个「备份管理」页面（由 ui.switchMenu('backup') 调用） */
        render() {
            const content = document.getElementById('content-area');
            if (!content) return;
            content.innerHTML = `
                <div class="card">
                    <div class="card-header">
                        <h3>备份管理</h3>
                        <div class="backup-actions">
                            <button class="btn btn-primary" id="bk-create">立即备份</button>
                            <button class="btn" id="bk-roomdb">导出 .roomdb 文件</button>
                            <button class="btn" id="bk-import">导入 .roomdb 文件</button>
                            <button class="btn" id="bk-json">导出 JSON</button>
                            <button class="btn" id="bk-refresh">刷新列表</button>
                        </div>
                    </div>
                    <div class="backup-list"><div class="empty-state"><h4>加载中…</h4></div></div>
                </div>
            `;
            this.bindShell();
            this.loadList();
        },

        bindShell() {
            const root = document.getElementById('content-area');
            if (!root) return;
            const bind = (id, fn) => {
                const el = root.querySelector('#' + id);
                if (el) el.onclick = fn;
            };
            bind('bk-create', () => this.create());
            bind('bk-roomdb', () => dataManager.saveToFile());
            // 导入：交给 app.js 里统一的文件选择与确认流程
            bind('bk-import', () => {
                const input = document.getElementById('file-input');
                if (input) input.click();
            });
            bind('bk-json', () => this.exportJSON());
            bind('bk-refresh', () => this.loadList());
        },

        /** 替换卡片内的列表区域 */
        showList(html) {
            const holder = document.querySelector('#content-area .backup-list');
            if (holder) holder.innerHTML = html;
        },

        async loadList() {
            let data;
            try {
                const res = await fetch('/api/backups', { cache: 'no-store' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                data = await res.json();
            } catch (err) {
                this.showList(`<div class="empty-state"><h4>无法读取备份列表</h4><p>${esc(err.message)}</p></div>`);
                return;
            }

            if (!data.backups || data.backups.length === 0) {
                this.showList('<div class="empty-state"><h4>还没有备份</h4><p>点击「立即备份」创建一份当前数据的快照</p></div>');
                return;
            }

            const rows = data.backups.map((b) => `
                <tr>
                    <td>${fmtTime(b.savedAt)}</td>
                    <td>${b.records != null ? b.records : '-'}</td>
                    <td>${b.rev != null ? b.rev : '-'}</td>
                    <td>${fmtSize(b.size)}</td>
                    <td>
                        <div class="action-buttons">
                            <button class="btn btn-sm btn-primary" data-restore="${esc(b.name)}">恢复</button>
                            <button class="btn btn-sm" data-download="${esc(b.name)}">下载</button>
                        </div>
                    </td>
                </tr>
            `).join('');

            this.showList(`
                <div class="backup-list-header">
                    <span>共 ${data.count} 份备份（保留最近 ${data.keep} 份）</span>
                    <span class="backup-dir" title="${esc(data.dir || '')}">${esc(data.dir || '')}</span>
                </div>
                <table>
                    <thead>
                        <tr><th>时间</th><th>记录数</th><th>rev</th><th>大小</th><th>操作</th></tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            `);

            const root = document.getElementById('content-area');
            root.querySelectorAll('[data-restore]').forEach((btn) => {
                btn.onclick = () => this.restore(btn.dataset.restore);
            });
            root.querySelectorAll('[data-download]').forEach((btn) => {
                btn.onclick = () => this.download(btn.dataset.download);
            });
        },

        async create() {
            const btn = document.querySelector('#content-area #bk-create');
            if (btn) { btn.disabled = true; btn.textContent = '备份中…'; }
            try {
                const res = await fetch('/api/backups', { method: 'POST' });
                const out = await res.json();
                if (!res.ok) throw new Error(out.error || 'HTTP ' + res.status);
                // 成功不弹窗，复用头部状态胶囊反馈
                if (window.store) store.setStatus('已创建备份 ' + fmtTime(out.backup && out.backup.savedAt), 'ok', 4000);
                await this.loadList();
            } catch (err) {
                ui.alert('备份失败：' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = '立即备份'; }
            }
        },

        restore(name) {
            ui.confirmDialog({
                title: '恢复备份',
                danger: true,
                message: `确定要用这份备份覆盖当前数据吗？<br><br>` +
                    `<code>${fmtName(name)}</code><br><br>` +
                    `恢复前会自动把当前数据再备份一份，所以操作可回退。`,
                confirmText: '覆盖恢复',
                onConfirm: async () => {
                    try {
                        const res = await fetch('/api/backups/restore?name=' + encodeURIComponent(name), { method: 'POST' });
                        const out = await res.json();
                        if (!res.ok) throw new Error(out.error || 'HTTP ' + res.status);
                        await store.reload();   // 重新载入数据并刷新当前页面（含备份列表）
                        if (window.store) store.setStatus(`已从备份恢复（改动 ${out.changed} 行，rev ${out.rev}）`, 'ok', 4000);
                    } catch (err) {
                        ui.alert('恢复失败：' + err.message);
                    }
                }
            });
        },

        download(name) {
            window.location.href = '/api/backups/download?name=' + encodeURIComponent(name);
        },

        exportJSON() {
            window.location.href = '/api/export';
        }
    };

    window.backupManager = Backup;
})();
