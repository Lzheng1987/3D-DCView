/**
 * 「上次选中的机房」在 localStorage 里的键名。
 * 放在数据层：currentRoomId 由这里维护，持久化也一并在同一处收口，
 * 避免 ui.js / app.js 各自持有同一个键名而互相漂移。
 */
const LAST_ROOM_KEY = 'dcview.lastRoomId';

class DataManager {
    constructor() {
        this.data = {
            rooms: [],
            racks: [],
            devices: [],
            panels: [],
            connections: [],
            version: '1.0'
        };
        this.currentRoomId = null;
    }

    /**
     * 设为当前机房并持久化（传 null / '' 表示取消选择）。
     * 只改状态，不负责刷新界面 —— 界面刷新由调用方决定。
     */
    setCurrentRoom(id) {
        this.currentRoomId = id || null;
        try {
            if (this.currentRoomId) localStorage.setItem(LAST_ROOM_KEY, this.currentRoomId);
            else localStorage.removeItem(LAST_ROOM_KEY);
        } catch (e) { /* 隐私模式下 localStorage 不可用，忽略 */ }
        return this.currentRoomId;
    }

    /**
     * 从 localStorage 恢复上次选中的机房，返回恢复到的 id（没恢复则 null）。
     *
     * 机房找不到时**不清掉记忆**：数据可能只是还没载入（数据库暂时连不上时会
     * 拿到空数据），清掉会让用户在下次连上时白丢一次选择。真正删掉机房时由
     * deleteRoom / setCurrentRoom(null) 负责清理。
     */
    restoreCurrentRoom() {
        let id = null;
        try { id = localStorage.getItem(LAST_ROOM_KEY); } catch (e) { /* 隐私模式 */ }
        if (!id || !this.getRoom(id)) {
            this.currentRoomId = null;
            return null;
        }
        this.currentRoomId = id;
        return id;
    }

    simpleEncrypt(str) {
        const key = 'roomdb2024';
        let result = '';
        for (let i = 0; i < str.length; i++) {
            const charCode = str.charCodeAt(i) ^ key.charCodeAt(i % key.length);
            result += String.fromCharCode(charCode);
        }
        return btoa(encodeURIComponent(result));
    }

    simpleDecrypt(str) {
        const key = 'roomdb2024';
        try {
            const decoded = decodeURIComponent(atob(str));
            let result = '';
            for (let i = 0; i < decoded.length; i++) {
                const charCode = decoded.charCodeAt(i) ^ key.charCodeAt(i % key.length);
                result += String.fromCharCode(charCode);
            }
            return result;
        } catch (e) {
            return null;
        }
    }

    saveToFile() {
        const jsonStr = JSON.stringify(this.data);
        const encrypted = this.simpleEncrypt(jsonStr);
        const blob = new Blob([encrypted], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `room_${Date.now()}.roomdb`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    loadFromFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const content = e.target.result;
                const decrypted = this.simpleDecrypt(content);
                if (decrypted) {
                    try {
                        this.data = JSON.parse(decrypted);
                        resolve(true);
                    } catch (err) {
                        reject(new Error('数据格式错误'));
                    }
                } else {
                    reject(new Error('文件解密失败'));
                }
            };
            reader.onerror = () => reject(new Error('文件读取失败'));
            reader.readAsText(file);
        });
    }

    newData() {
        this.data = {
            rooms: [],
            racks: [],
            devices: [],
            panels: [],
            connections: [],
            version: '1.0'
        };
        this.setCurrentRoom(null);
    }

    generateId() {
        return 'id_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    }

    addRoom(room) {
        room.id = this.generateId();
        this.data.rooms.push(room);
        return room;
    }

    updateRoom(id, updates) {
        const index = this.data.rooms.findIndex(r => r.id === id);
        if (index !== -1) {
            this.data.rooms[index] = { ...this.data.rooms[index], ...updates };
            return this.data.rooms[index];
        }
        return null;
    }

    deleteRoom(id) {
        this.data.racks = this.data.racks.filter(r => r.roomId !== id);
        this.data.devices = this.data.devices.filter(d => d.roomId !== id);
        this.data.connections = this.data.connections.filter(c => 
            c.localRoomId !== id && c.remoteRoomId !== id
        );
        this.data.rooms = this.data.rooms.filter(r => r.id !== id);
        // 删掉的正是当前机房：连 localStorage 里的记忆一起清掉，
        // 否则下次启动会去恢复一个已经不存在的机房
        if (this.currentRoomId === id) {
            this.setCurrentRoom(null);
        }
    }

    getRooms() {
        return this.data.rooms;
    }

    getRoom(id) {
        return this.data.rooms.find(r => r.id === id);
    }

    addRack(rack) {
        rack.id = this.generateId();
        this.data.racks.push(rack);
        return rack;
    }

    updateRack(id, updates) {
        const index = this.data.racks.findIndex(r => r.id === id);
        if (index !== -1) {
            this.data.racks[index] = { ...this.data.racks[index], ...updates };
            return this.data.racks[index];
        }
        return null;
    }

    deleteRack(id) {
        this.data.devices = this.data.devices.filter(d => d.rackId !== id);
        this.data.connections = this.data.connections.filter(c => 
            c.localRackId !== id && c.remoteRackId !== id
        );
        this.data.racks = this.data.racks.filter(r => r.id !== id);
    }

    getRacks(roomId = null) {
        if (roomId) {
            return this.data.racks.filter(r => r.roomId === roomId);
        }
        return this.data.racks;
    }

    getRack(id) {
        return this.data.racks.find(r => r.id === id);
    }

    addDevice(device) {
        device.id = this.generateId();
        this.data.devices.push(device);
        return device;
    }

    updateDevice(id, updates) {
        const index = this.data.devices.findIndex(d => d.id === id);
        if (index !== -1) {
            this.data.devices[index] = { ...this.data.devices[index], ...updates };
            return this.data.devices[index];
        }
        return null;
    }

    deleteDevice(id) {
        this.data.connections = this.data.connections.filter(c => 
            c.localDeviceId !== id && c.remoteDeviceId !== id
        );
        this.data.devices = this.data.devices.filter(d => d.id !== id);
    }

    getDevices(roomId = null, rackId = null) {
        let devices = this.data.devices;
        if (roomId) {
            devices = devices.filter(d => d.roomId === roomId);
        }
        if (rackId) {
            devices = devices.filter(d => d.rackId === rackId);
        }
        return devices;
    }

    getDevice(id) {
        return this.data.devices.find(d => d.id === id);
    }

    addPanel(panel) {
        panel.id = this.generateId();
        this.data.panels.push(panel);
        return panel;
    }

    updatePanel(id, updates) {
        const index = this.data.panels.findIndex(p => p.id === id);
        if (index !== -1) {
            this.data.panels[index] = { ...this.data.panels[index], ...updates };
            return this.data.panels[index];
        }
        return null;
    }

    deletePanel(id) {
        this.data.panels = this.data.panels.filter(p => p.id !== id);
    }

    getPanels() {
        return this.data.panels;
    }

    getPanel(id) {
        return this.data.panels.find(p => p.id === id);
    }

    addConnection(connection) {
        connection.id = this.generateId();
        this.data.connections.push(connection);
        return connection;
    }

    updateConnection(id, updates) {
        const index = this.data.connections.findIndex(c => c.id === id);
        if (index !== -1) {
            this.data.connections[index] = { ...this.data.connections[index], ...updates };
            return this.data.connections[index];
        }
        return null;
    }

    deleteConnection(id) {
        this.data.connections = this.data.connections.filter(c => c.id !== id);
    }

    getConnections(roomId = null) {
        if (!roomId) {
            return this.data.connections;
        }
        return this.data.connections.filter(c => 
            c.localRoomId === roomId || c.remoteRoomId === roomId
        );
    }

    getConnection(id) {
        return this.data.connections.find(c => c.id === id);
    }

    checkConnectionUnique(localRoomId, localRackId, localDeviceId, localInterface, remoteRoomId, remoteRackId, remoteDeviceId, remoteInterface) {
        return !this.data.connections.some(c => 
            (c.localRoomId === localRoomId && c.localRackId === localRackId && 
             c.localDeviceId === localDeviceId && c.localInterface === localInterface) ||
            (c.remoteRoomId === remoteRoomId && c.remoteRackId === remoteRackId && 
             c.remoteDeviceId === remoteDeviceId && c.remoteInterface === remoteInterface) ||
            (c.localRoomId === remoteRoomId && c.localRackId === remoteRackId && 
             c.localDeviceId === remoteDeviceId && c.localInterface === remoteInterface) ||
            (c.remoteRoomId === localRoomId && c.remoteRackId === localRackId && 
             c.remoteDeviceId === localDeviceId && c.remoteInterface === localInterface)
        );
    }

    getDeviceConnections(deviceId) {
        return this.data.connections.filter(c => 
            c.localDeviceId === deviceId || c.remoteDeviceId === deviceId
        );
    }
}

const dataManager = new DataManager();

// 挂到 window 上：classic script 里的顶层 const 不会成为 window 属性，
// 而 touch.js 等模块需要通过 window 访问它
window.dataManager = dataManager;