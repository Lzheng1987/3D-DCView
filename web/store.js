/**
 * store.js —— 前端 ↔ 内嵌数据库（Go + SQLite）同步层
 *
 * 数据流：
 *   启动   → GET  /api/state   从 SQLite 载入全量数据到 dataManager.data，记录 rev
 *   改动   → 自动防抖 POST /api/state?rev=<rev>（服务端做增量比对 + 乐观锁）
 *   手动保存 → 立即 POST
 *   关闭前  → sendBeacon 兜底落库
 *   冲突   → 服务端返回 409，前端提示"覆盖 / 重新载入"，绝不静默丢数据
 *
 * 原有的 .roomdb 文件导入/导出（data.js）保持不变，作为离线备份通道。
 */
(function () {
    'use strict';

    const API_STATE = '/api/state';
    const AUTOSAVE_DELAY = 1000;   // 改动后 1s 落库
    const RETRY_DELAY = 3000;
    const MAX_RETRY = 5;

    const Store = {
        online: false,
        pending: false,
        timer: null,
        retryTimer: null,
        retries: 0,
        rev: 0,
        lastSavedAt: null,
        conflictOpen: false,
        statusEl: null,

        statusTimer: null,

        init() {
            this.statusEl = document.getElementById('db-status');
            this.wrapMutations();
        },

        /**
         * 状态胶囊只用来报"出问题了"：离线、保存失败、数据被其他端改动。
         * 常规流程（连接中 / 待保存 / 已保存 / 已同步其他端）一律不提示。
         * ttl（毫秒）用于操作回执类提示（如备份完成），到点自动消失，不会常驻头部。
         */
        setStatus(text, cls, ttl) {
            if (!this.statusEl) return;
            if (this.statusTimer) { clearTimeout(this.statusTimer); this.statusTimer = null; }
            this.statusEl.textContent = text || '';
            // 没有内容时整个胶囊隐藏，平时不占位、不打扰
            this.statusEl.className = 'db-status' + (cls ? ' ' + cls : '') + (text ? '' : ' hidden');
            this.statusEl.title = text || '';
            if (text && ttl) {
                const shown = text;
                this.statusTimer = setTimeout(() => {
                    this.statusTimer = null;
                    // 期间若已被新提示替换，就不要误清
                    if (this.statusEl.textContent === shown) this.setStatus('');
                }, ttl);
            }
        },

        normalize(payload) {
            const empty = { rooms: [], racks: [], devices: [], panels: [], connections: [], version: '1.0' };
            if (!payload || typeof payload !== 'object') return empty;
            return {
                rooms: Array.isArray(payload.rooms) ? payload.rooms : [],
                racks: Array.isArray(payload.racks) ? payload.racks : [],
                devices: Array.isArray(payload.devices) ? payload.devices : [],
                panels: Array.isArray(payload.panels) ? payload.panels : [],
                connections: Array.isArray(payload.connections) ? payload.connections : [],
                version: payload.version || '1.0'
            };
        },

        /** 从内嵌数据库加载全量数据 */
        async load() {
            try {
                const res = await fetch(API_STATE, { cache: 'no-store' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                const payload = await res.json();
                dataManager.data = this.normalize(payload);
                if (typeof payload.rev === 'number') this.rev = payload.rev;
                this.online = true;
                this.retries = 0;
                this.setStatus('');   // 载入成功不提示，避免状态胶囊常驻
                return true;
            } catch (err) {
                this.online = false;
                this.setStatus('数据库：离线（' + err.message + '）', 'error');
                return false;
            }
        },

        /** 重新载入服务器数据并刷新界面（冲突时使用） */
        async reload() {
            const ok = await this.load();
            if (ok && typeof ui !== 'undefined' && ui) {
                dataManager.restoreCurrentRoom();   // 服务端数据可能已删掉当前机房
                ui.updateCurrentRoom();
                ui.switchMenu(ui.currentMenu);
            }
            return ok;
        },

        /** 全量写回内嵌数据库；服务端按行比对只写变化部分 */
        async save(opts) {
            opts = opts || {};
            if (this.timer) { clearTimeout(this.timer); this.timer = null; }
            if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
            this.pending = false;

            // 始终带上 rev：即使本次是"0"（未成功载入过）也要带，
            // 否则一个拿到空数据的客户端会把库里的真实数据全部覆盖掉
            const params = new URLSearchParams();
            if (opts.force) params.set('force', '1');
            else params.set('rev', String(this.rev));
            const qs = params.toString();
            const url = API_STATE + (qs ? '?' + qs : '');

            try {
                const res = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(dataManager.data)
                });

                if (res.status === 409) {
                    const info = await res.json().catch(() => ({}));
                    if (typeof info.rev === 'number') this.rev = info.rev;
                    this.setStatus('数据库：数据已被其他端修改', 'error');
                    this.promptConflict(info);
                    if (opts.onDone) opts.onDone(new Error('conflict'));
                    return false;
                }
                if (!res.ok) {
                    const detail = await res.text().catch(() => '');
                    throw new Error('HTTP ' + res.status + (detail ? ' ' + detail.slice(0, 120) : ''));
                }

                const out = await res.json().catch(() => ({}));
                if (typeof out.rev === 'number') this.rev = out.rev;
                this.online = true;
                this.retries = 0;
                this.lastSavedAt = new Date();
                // 保存成功不提示：改动静默落库，状态胶囊只在异常时出现
                if (opts.onDone) opts.onDone(null, out);
                return true;
            } catch (err) {
                this.online = false;
                this.retries += 1;
                this.pending = true;
                if (this.retries <= MAX_RETRY) {
                    this.setStatus(`数据库：保存失败，${Math.round(RETRY_DELAY / 1000)}s 后重试（${this.retries}/${MAX_RETRY}）`, 'error');
                    this.retryTimer = setTimeout(() => this.save(), RETRY_DELAY);
                } else {
                    this.setStatus('数据库：保存失败（' + err.message + '），请检查服务是否在运行', 'error');
                }
                if (opts.onDone) opts.onDone(err);
                return false;
            }
        },

        /** 多端并发冲突：让用户决定覆盖还是重新载入，不静默丢数据 */
        promptConflict(info) {
            if (this.conflictOpen) return;
            this.conflictOpen = true;

            const finish = () => { this.conflictOpen = false; };
            const counts = info && info.counts
                ? Object.keys(info.counts).map(k => `${k} ${info.counts[k]}`).join('，')
                : '';

            const text = (info && info.message ? info.message : '数据已被其他窗口或设备修改，本次保存已暂停。') +
                (counts ? '<br>服务器当前数据：' + counts : '') +
                '<br><br>点击「确定」→ 用当前窗口的内容覆盖服务器' +
                '<br>点击「取消」→ 放弃本次保存并重新载入服务器数据';

            if (typeof ui === 'undefined' || !ui || !ui.confirm) {
                finish();
                return;
            }
            ui.confirm(
                text,
                () => { finish(); this.save({ force: true }); },
                () => { finish(); this.reload(); }
            );
        },

        /** 数据改动后调用：防抖自动落库 */
        scheduleSave() {
            this.pending = true;
            // 不提示"待保存"：每改一次都闪一下胶囊反而更吵
            if (this.timer) clearTimeout(this.timer);
            this.timer = setTimeout(() => { this.timer = null; this.save(); }, AUTOSAVE_DELAY);
        },

        /** 关闭页面前兜底保存（同步发送） */
        flush() {
            if (!this.pending && !this.timer) return;
            if (this.timer) { clearTimeout(this.timer); this.timer = null; }
            try {
                const body = new Blob([JSON.stringify(dataManager.data)], { type: 'application/json' });
                navigator.sendBeacon(API_STATE, body);
                this.pending = false;
            } catch (e) { /* 忽略：下次启动仍是数据库里的旧数据 */ }
        },

        /**
         * 检查服务器是否有更新的数据（其他窗口/手机改过），
         * 只有本地没有未保存改动时才自动拉取，避免覆盖正在编辑的内容。
         */
        async checkRemote() {
            if (this.pending || this.timer || this.conflictOpen || !this.online) return false;
            try {
                const res = await fetch('/api/health', { cache: 'no-store' });
                if (!res.ok) return false;
                const info = await res.json();
                if (typeof info.rev !== 'number' || info.rev === this.rev) return false;
                await this.reload();
                // 静默同步：其他端的改动直接反映到界面上，不再弹提示
                return true;
            } catch (e) {
                return false;
            }
        },

        /** 给 dataManager 的所有写方法挂上"自动保存"钩子，无需改动 ui.js */
        wrapMutations() {
            const mutators = [
                'newData',
                'addRoom', 'updateRoom', 'deleteRoom',
                'addRack', 'updateRack', 'deleteRack',
                'addDevice', 'updateDevice', 'deleteDevice',
                'addPanel', 'updatePanel', 'deletePanel',
                'addConnection', 'updateConnection', 'deleteConnection'
            ];
            mutators.forEach((name) => {
                const original = dataManager[name];
                if (typeof original !== 'function') return;
                const bound = original.bind(dataManager);
                dataManager[name] = function () {
                    const result = bound.apply(dataManager, arguments);
                    Store.scheduleSave();
                    return result;
                };
            });
        }
    };

    window.store = Store;
    window.addEventListener('beforeunload', () => Store.flush());
    window.addEventListener('pagehide', () => Store.flush());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            Store.flush();
        } else {
            Store.checkRemote();
        }
    });
    // 周期性检查其他端是否改了数据（多设备同时开着时保持一致）
    setInterval(() => {
        if (document.visibilityState === 'visible') Store.checkRemote();
    }, 20000);
})();
