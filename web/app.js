document.addEventListener('DOMContentLoaded', function () {
    initApp();
});

async function initApp() {
    store.init();
    await store.load();             // 从内嵌数据库（SQLite）载入全量数据
    dataManager.restoreCurrentRoom(); // 默认选中上次访问过的机房（已删除则保持未选择）
    ui.updateCurrentRoom();
    bindEvents();
    ui.switchMenu('visual');
}

function bindEvents() {
    document.querySelectorAll('.menu-item').forEach(item => {
        item.addEventListener('click', function() {
            ui.switchMenu(this.dataset.menu);
        });
    });

    // 当前机房的选择入口在「机房管理 → 操作 → 选择」，头部只做只读指示

    // 导入入口在「备份管理」页面，这里只负责接收选中的文件
    document.getElementById('file-input').addEventListener('change', function() {
        const file = this.files[0];
        this.value = '';
        if (file) importRoomdb(file);
    });

    document.getElementById('modal-container').addEventListener('click', function(e) {
        if (e.target.classList.contains('modal')) {
            ui.closeModal();
        }
    });
}

/**
 * 导入 .roomdb 文件。
 * 会覆盖当前全部数据，所以先确认；导入属于明确操作，需要跳过服务端的批量删除拦截。
 */
function importRoomdb(file) {
    const name = String(file.name || '').replace(/[<>&"]/g,
        c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
    ui.confirmDialog({
        title: '导入数据',
        danger: true,
        message: `确定要用 <code>${name}</code> 覆盖当前全部数据吗？<br><br>` +
            `导入前会自动备份当前数据，可在「备份管理」里回退。`,
        confirmText: '覆盖导入',
        onConfirm: function() {
            dataManager.loadFromFile(file)
                .then(() => {
                    // 导入是整库替换，原当前机房可能已不存在 —— 按新数据重新认定
                    dataManager.restoreCurrentRoom();
                    ui.updateCurrentRoom();
                    ui.switchMenu(ui.currentMenu);
                    return store.save({
                        force: true,
                        onDone: (err) => ui.alert(err ? '导入成功，但写入数据库失败：' + err.message : '数据导入成功，已写入数据库')
                    });
                })
                .catch(err => ui.alert('导入失败: ' + err.message));
        }
    });
}
