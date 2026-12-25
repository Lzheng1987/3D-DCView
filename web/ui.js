class UI {
    constructor() {
        this.currentMenu = 'visual';
        this.scene = null;
        this.camera = null;
        this.renderer = null;
        this.animationId = null;
        this.rackMeshes = [];
        this.deviceMeshes = [];
        this.highlightedMeshes = [];
        this.cameraTarget = new THREE.Vector3(0, 0, 0);
        this.isRightMouseDown = false;
        this.isLeftMouseDown = false;
        this.previousMousePosition = { x: 0, y: 0 };
        this.currentPanelId = null;
        this.draggingInterface = null;
        this.recentColors = this.loadRecentColors();
        this.currentOpacity = 100;
        this.blinkTime = 0;
        this.selectedRoomId = null;
        this.currentEditingConnectionId = null;
    }

    loadRecentColors() {
        try {
            const saved = localStorage.getItem('recentColors');
            return saved ? JSON.parse(saved) : ['#4a5568', '#3182ce', '#e53e3e', '#38a169', '#805ad5'];
        } catch {
            return ['#4a5568', '#3182ce', '#e53e3e', '#38a169', '#805ad5'];
        }
    }

    saveRecentColor(color) {
        const hex = color.toLowerCase();
        this.recentColors = [hex, ...this.recentColors.filter(c => c !== hex)].slice(0, 5);
        try {
            localStorage.setItem('recentColors', JSON.stringify(this.recentColors));
        } catch {}
    }

    getColorPickerHtml(id, defaultColor = '#4a5568', defaultOpacity = 100) {
        return `
            <div class="color-picker-container">
                <div class="color-picker-row">
                    <input type="color" id="${id}-color" value="${defaultColor}" onchange="ui.updateOpacity('${id}', this.value)">
                    <input type="range" id="${id}-opacity" min="0" max="100" value="${defaultOpacity}" onchange="ui.updateOpacityDisplay('${id}', this.value)">
                    <span id="${id}-opacity-display">${defaultOpacity}%</span>
                </div>
                <div class="recent-colors">
                    <div class="recent-colors-label">最近使用:</div>
                    ${this.recentColors.map(c => `
                        <div class="recent-color-item" style="background-color: ${c};" onclick="ui.selectRecentColor('${id}', '${c}')"></div>
                    `).join('')}
                </div>
            </div>
        `;
    }

    getRackOpacity(rackColor) {
        if (!rackColor || !rackColor.includes('rgba')) return 100;
        const match = rackColor.match(/rgba?\(\d+,\s*\d+,\s*\d+,\s*([\d.]+)/);
        return match ? Math.round(parseFloat(match[1]) * 100) : 100;
    }

    updateOpacity(id, color) {
        this.saveRecentColor(color);
        const opacity = document.getElementById(`${id}-opacity`).value;
        const rgba = this.hexToRgba(color, opacity / 100);
        document.getElementById(`${id}-color`).value = color;
    }

    updateOpacityDisplay(id, value) {
        document.getElementById(`${id}-opacity-display`).textContent = value + '%';
        const color = document.getElementById(`${id}-color`).value;
    }

    selectRecentColor(id, color) {
        const opacity = document.getElementById(`${id}-opacity`).value;
        document.getElementById(`${id}-color`).value = color;
    }

    hexToRgba(hex, alpha) {
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    rgbaToHex(rgba) {
        const match = rgba.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (match) {
            const r = parseInt(match[1]).toString(16).padStart(2, '0');
            const g = parseInt(match[2]).toString(16).padStart(2, '0');
            const b = parseInt(match[3]).toString(16).padStart(2, '0');
            return `#${r}${g}${b}`;
        }
        return '#4a5568';
    }

    extractOpacity(rgba) {
        const match = rgba.match(/rgba?\(\d+,\s*\d+,\s*\d+,\s*([\d.]+)/);
        return match ? parseFloat(match[1]) : 1;
    }

    getColorValue(id) {
        const color = document.getElementById(`${id}-color`).value;
        const opacity = parseInt(document.getElementById(`${id}-opacity`).value) / 100;
        return { color, opacity, rgba: this.hexToRgba(color, opacity) };
    }

    switchMenu(menu) {
        const previousMenu = this.currentMenu;
        this.currentMenu = menu;
        document.querySelectorAll('.menu-item').forEach(item => {
            item.classList.toggle('active', item.dataset.menu === menu);
        });
        
        if (menu !== 'visual' && previousMenu === 'visual') {
            this.pause3DScene();
        }
        
        if (menu === 'visual') {
            if (!this.scene || previousMenu !== 'visual') {
                this.renderVisualScene();
            }
            return;
        }

        const contentArea = document.getElementById('content-area');
        if (contentArea) contentArea.classList.remove('visual-mode');

        switch(menu) {
            case 'room':
                this.renderRoomManagement();
                break;
            case 'rack':
                this.renderRackManagement();
                break;
            case 'device':
                this.renderDeviceManagement();
                break;
            case 'panel':
                this.renderPanelManagement();
                break;
            case 'connection':
                this.renderConnectionManagement();
                break;
            case 'backup':
                backupManager.render();
                break;
            case 'mcp':
                mcpManager.render();
                break;
        }
        
        document.getElementById('right-panel').classList.add('hidden');
    }

    pause3DScene() {
        if (this.renderer && this.renderer.domElement && this.renderer.domElement.parentNode) {
            this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
        }
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
    }

    resume3DScene() {
        const container = document.getElementById('canvas-container');
        if (!container) {
            this.renderVisualScene();
            return;
        }
        
        if (!this.scene) {
            this.init3DScene();
            return;
        }
        
        if (this.renderer) {
            this.renderer.dispose();
        }
        
        this.renderer = new THREE.WebGLRenderer({ antialias: true });
        this.renderer.setSize(container.clientWidth, container.clientHeight);
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        container.appendChild(this.renderer.domElement);

        const animate = () => {
            this.animationId = requestAnimationFrame(animate);
            
            if (this.highlightedMeshes.length > 0) {
                this.blinkTime += 0.1;
                const intensity = (Math.sin(this.blinkTime * 5) + 1) / 2;
                this.highlightedMeshes.forEach(mesh => {
                    if (mesh.material.emissive) {
                        mesh.material.emissive.setRGB(intensity, intensity, 0);
                    }
                });
            }
            
            this.renderer.render(this.scene, this.camera);
        };
        animate();

        window.addEventListener('resize', () => {
            if (container && this.camera && this.renderer) {
                this.camera.aspect = container.clientWidth / container.clientHeight;
                this.camera.updateProjectionMatrix();
                this.renderer.setSize(container.clientWidth, container.clientHeight);
            }
        });
    }

    showModal(content) {
        const container = document.getElementById('modal-container');
        container.innerHTML = content;
        container.querySelector('.modal').classList.add('active');
    }

    closeModal() {
        const container = document.getElementById('modal-container');
        container.innerHTML = '';
        this.currentEditingConnectionId = null;
    }

    alert(message) {
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>提示</h3>
                        <span class="modal-close">&times;</span>
                    </div>
                    <div class="modal-body">
                        <p>${message}</p>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-primary modal-ok">确定</button>
                    </div>
                </div>
            </div>
        `);
        const modal = document.querySelector('.modal');
        modal.querySelector('.modal-close').onclick = () => this.closeModal();
        modal.querySelector('.modal-ok').onclick = () => this.closeModal();
    }

    confirm(message, onConfirm, onCancel) {
        this.confirmDialog({ message, onConfirm, onCancel });
    }

    /** 通用确认框：可自定义标题与按钮文案（供数据库冲突、备份恢复等场景使用） */
    confirmDialog(opts) {
        const o = opts || {};
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>${o.title || '确认'}</h3>
                        <span class="modal-close">&times;</span>
                    </div>
                    <div class="modal-body">
                        <p>${o.message || ''}</p>
                    </div>
                    <div class="modal-footer">
                        <button class="btn modal-cancel">${o.cancelText || '取消'}</button>
                        <button class="btn ${o.danger ? 'btn-danger' : 'btn-primary'} modal-confirm">${o.confirmText || '确定'}</button>
                    </div>
                </div>
            </div>
        `);
        const modal = document.querySelector('.modal');
        const close = () => this.closeModal();
        modal.querySelector('.modal-close').onclick = () => { close(); if (o.onCancel) o.onCancel(); };
        modal.querySelector('.modal-cancel').onclick = () => { close(); if (o.onCancel) o.onCancel(); };
        modal.querySelector('.modal-confirm').onclick = () => { close(); if (o.onConfirm) o.onConfirm(); };
    }

    /**
     * 同步「当前机房」到各管理模块的过滤范围。
     * 机柜 / 设备 / 面板 / 接线管理都按 selectedRoomId 过滤，必须在这里统一收口。
     * 头部不再显示机房名（选择结果只在「机房管理」操作列的「已选择」上体现）。
     */
    updateCurrentRoom() {
        this.selectedRoomId = dataManager.currentRoomId || null;
    }

    /** 在「机房管理」里把某个机房设为当前机房 */
    selectRoom(id) {
        if (!dataManager.getRoom(id)) return;
        if (dataManager.currentRoomId === id) return;   // 已经是当前机房，不必重复操作
        dataManager.setCurrentRoom(id);
        this.updateCurrentRoom();
        this.renderRoomManagement();
    }

    renderVisualScene() {
        const content = document.getElementById('content-area');
        content.classList.add('visual-mode');
        content.innerHTML = `
            <div id="canvas-container"></div>
        `;
        this.init3DScene();
    }

    disposeScene() {
        if (this.renderer) {
            this.renderer.dispose();
            this.renderer.forceContextLoss();
            if (this.renderer.domElement && this.renderer.domElement.parentNode) {
                this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
            }
            this.renderer = null;
        }
        if (this.scene) {
            this.scene.traverse((object) => {
                if (object.geometry) {
                    object.geometry.dispose();
                }
                if (object.material) {
                    if (Array.isArray(object.material)) {
                        object.material.forEach(m => m.dispose());
                    } else {
                        object.material.dispose();
                    }
                }
            });
            this.scene = null;
        }
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
    }

    init3DScene() {
        const container = document.getElementById('canvas-container');
        if (!container) return;

        this.disposeScene();

        const currentRoom = dataManager.currentRoomId ? dataManager.getRoom(dataManager.currentRoomId) : null;
        const roomWidth = currentRoom ? currentRoom.width : 30;
        const roomHeight = currentRoom ? currentRoom.height : 30;
        const cellSize = 0.6;
        const gridSizeX = roomWidth * cellSize;
        const gridSizeZ = roomHeight * cellSize;
        
        this.scene = new THREE.Scene();
        // 浅色场景：白底 + 极浅的地面网格（网格只做尺度参考，不抢机柜的视觉重心）
        this.scene.background = new THREE.Color(0xffffff);

        this.camera = new THREE.PerspectiveCamera(60, container.clientWidth / container.clientHeight, 0.1, 1000);
        const viewDistance = Math.max(gridSizeX, gridSizeZ) * 1.2;
        this.camera.position.set(gridSizeX / 2, viewDistance, -viewDistance * 0.5);
        this.cameraTarget = new THREE.Vector3(gridSizeX / 2, 0, gridSizeZ / 2);
        this.camera.lookAt(this.cameraTarget);

        this.renderer = new THREE.WebGLRenderer({ antialias: true });
        this.renderer.setSize(container.clientWidth, container.clientHeight);
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        container.appendChild(this.renderer.domElement);

        const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
        this.scene.add(ambientLight);
        const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
        directionalLight.position.set(gridSizeX / 2, viewDistance * 2, gridSizeZ / 2);
        this.scene.add(directionalLight);

        const gridGeometryX = new THREE.BufferGeometry();
        const positionsX = [];
        for (let i = 0; i <= roomWidth; i++) {
            positionsX.push(i * cellSize, 0.01, gridSizeZ);
            positionsX.push(i * cellSize, 0.01, 0);
        }
        gridGeometryX.setAttribute('position', new THREE.Float32BufferAttribute(positionsX, 3));
        const gridLinesX = new THREE.LineSegments(gridGeometryX, new THREE.LineBasicMaterial({ color: 0xe8e8e8 }));
        this.scene.add(gridLinesX);

        const gridGeometryZ = new THREE.BufferGeometry();
        const positionsZ = [];
        for (let i = 0; i <= roomHeight; i++) {
            positionsZ.push(gridSizeX, 0.01, i * cellSize);
            positionsZ.push(0, 0.01, i * cellSize);
        }
        gridGeometryZ.setAttribute('position', new THREE.Float32BufferAttribute(positionsZ, 3));
        const gridLinesZ = new THREE.LineSegments(gridGeometryZ, new THREE.LineBasicMaterial({ color: 0xf0f0f0 }));
        this.scene.add(gridLinesZ);

        this.rackMeshes = [];
        this.deviceMeshes = [];

        if (currentRoom) {
            this.renderRoom3D(currentRoom);
        }

        const raycaster = new THREE.Raycaster();
        const mouse = new THREE.Vector2();

        container.addEventListener('mousedown', (e) => {
            if (e.button === 0) {
                this.isLeftMouseDown = true;
            } else if (e.button === 2) {
                this.isRightMouseDown = true;
            }
            this.previousMousePosition = { x: e.clientX, y: e.clientY };
        });

        container.addEventListener('mousemove', (e) => {
            const deltaX = e.clientX - this.previousMousePosition.x;
            const deltaY = e.clientY - this.previousMousePosition.y;

            if (this.isLeftMouseDown) {
                const spherical = new THREE.Spherical();
                spherical.setFromVector3(this.camera.position.clone().sub(this.cameraTarget));
                spherical.theta -= deltaX * 0.01;
                spherical.phi -= deltaY * 0.01;
                spherical.phi = Math.max(0.1, Math.min(Math.PI - 0.1, spherical.phi));
                const newPosition = new THREE.Vector3();
                newPosition.setFromSpherical(spherical);
                newPosition.add(this.cameraTarget);
                this.camera.position.copy(newPosition);
                this.camera.lookAt(this.cameraTarget);
            } else if (this.isRightMouseDown) {
                const right = new THREE.Vector3();
                const up = new THREE.Vector3(0, 1, 0);
                this.camera.getWorldDirection(right);
                right.cross(up).normalize();
                const moveRight = right.clone().multiplyScalar(-deltaX * 0.1);
                const moveUp = up.clone().multiplyScalar(deltaY * 0.1);
                this.camera.position.add(moveRight).add(moveUp);
                this.cameraTarget.add(moveRight).add(moveUp);
            }
            this.previousMousePosition = { x: e.clientX, y: e.clientY };
        });

        container.addEventListener('mouseup', (e) => {
            if (e.button === 0) this.isLeftMouseDown = false;
            if (e.button === 2) this.isRightMouseDown = false;
        });

        container.addEventListener('mouseleave', () => {
            this.isLeftMouseDown = false;
            this.isRightMouseDown = false;
        });

        container.addEventListener('wheel', (e) => {
            e.preventDefault();
            const direction = this.camera.position.clone().sub(this.cameraTarget).normalize();
            const distance = this.camera.position.distanceTo(this.cameraTarget);
            const newDistance = distance * (e.deltaY > 0 ? 1.1 : 0.9);
            this.camera.position.copy(this.cameraTarget.clone().add(direction.multiplyScalar(newDistance)));
        });

        container.addEventListener('contextmenu', (e) => {
            e.preventDefault();
        });

        let lastRightClickTime = 0;
        container.addEventListener('mouseup', (e) => {
            if (e.button === 2) {
                const now = Date.now();
                if (now - lastRightClickTime < 300) {
                    if (this.highlightedMeshes.length > 0) {
                        this.clearSelection();
                    }
                }
                lastRightClickTime = now;
            }
        });

        container.addEventListener('click', (e) => {
            if (this.isLeftMouseDown || this.isRightMouseDown) return;
            const rect = container.getBoundingClientRect();
            mouse.x = ((e.clientX - rect.left) / container.clientWidth) * 2 - 1;
            mouse.y = -((e.clientY - rect.top) / container.clientHeight) * 2 + 1;
            raycaster.setFromCamera(mouse, this.camera);
            const intersects = raycaster.intersectObjects([...this.rackMeshes, ...this.deviceMeshes]);
            if (intersects.length > 0) {
                const mesh = intersects[0].object;
                if (mesh.userData.type === 'device') {
                    this.highlightDevice(mesh.userData.id);
                } else if (mesh.userData.type === 'rack') {
                    this.highlightRack(mesh.userData.id);
                }
            }
        });

        const animate = () => {
            this.animationId = requestAnimationFrame(animate);
            
            if (this.highlightedMeshes.length > 0) {
                this.blinkTime += 0.1;
                const intensity = (Math.sin(this.blinkTime * 5) + 1) / 2;
                this.highlightedMeshes.forEach(mesh => {
                    if (mesh.material.emissive) {
                        mesh.material.emissive.setRGB(intensity, intensity, 0);
                    }
                });
            }
            
            this.renderer.render(this.scene, this.camera);
        };
        animate();

        window.addEventListener('resize', () => {
            if (container && this.camera && this.renderer) {
                this.camera.aspect = container.clientWidth / container.clientHeight;
                this.camera.updateProjectionMatrix();
                this.renderer.setSize(container.clientWidth, container.clientHeight);
            }
        });
    }

    renderRoom3D(room) {
        const racks = dataManager.getRacks(room.id);
        racks.forEach(rack => {
            this.addRack3D(rack);
        });
    }

    addRack3D(rack) {
        const unitHeight = 50;
        const extraU = 2;
        const height = ((rack.uCount || 42) + extraU) * unitHeight / 1000;
        const width = 0.6;
        const minDepth = 0.6;
        const depth = Math.max((rack.length || 1000) / 1000, minDepth);
        
        const cellSize = 0.6;
        const roomWidth = dataManager.currentRoomId ? (dataManager.getRoom(dataManager.currentRoomId)?.width || 10) : 10;
        const roomHeight = dataManager.currentRoomId ? (dataManager.getRoom(dataManager.currentRoomId)?.height || 10) : 10;
        
        const gridCenterX = (roomWidth - rack.coordX) * cellSize + cellSize / 2;
        const gridCenterZ = (rack.coordY - 1) * cellSize + cellSize / 2;

        const offsetN = (rack.offsetN || 0) / 1000;
        const offsetS = (rack.offsetS || 0) / 1000;
        const offsetW = (rack.offsetW || 0) / 1000;
        const offsetE = (rack.offsetE || 0) / 1000;

        let rotationY = 0;
        
        if (rack.direction === '南') {
            rotationY = Math.PI;
        } else if (rack.direction === '北') {
            rotationY = 0;
        } else if (rack.direction === '西') {
            rotationY = -Math.PI / 2;
        } else if (rack.direction === '东') {
            rotationY = Math.PI / 2;
        }

        const x = gridCenterX + offsetW - offsetE;
        const z = gridCenterZ + offsetN - offsetS;

        const geometry = new THREE.BoxGeometry(width, height, depth);
        const color = rack.color || '#4a5568';
        const material = new THREE.MeshPhongMaterial({ 
            color, 
            transparent: rack.color && rack.color.includes('rgba'), 
            opacity: rack.color && rack.color.includes('rgba') ? this.extractOpacity(rack.color) : 1 
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(x, height / 2, z);
        mesh.rotation.y = rotationY;
        
        mesh.userData = { type: 'rack', id: rack.id, coordX: rack.coordX, coordY: rack.coordY };
        this.scene.add(mesh);
        this.rackMeshes.push(mesh);

        this.addRackLabel(rack, x, height, z, rotationY, depth);

        const devices = dataManager.getDevices(rack.roomId, rack.id);
        devices.forEach(device => {
            this.addDevice3D(device, rack);
        });
    }

    addRackLabel(rack, x, y, z, rotationY, depth) {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.width = 256;
        canvas.height = 64;
        
        context.fillStyle = 'rgba(0, 0, 0, 0.7)';
        context.fillRect(0, 0, canvas.width, canvas.height);
        
        context.font = 'bold 28px Arial';
        context.fillStyle = '#ffffff';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(rack.code, canvas.width / 2, canvas.height / 2);
        
        const texture = new THREE.CanvasTexture(canvas);
        const material = new THREE.MeshBasicMaterial({ 
            map: texture, 
            transparent: true,
            side: THREE.DoubleSide
        });
        
        const labelWidth = 0.35;
        const labelHeight = 0.1;
        const geometry = new THREE.PlaneGeometry(labelWidth, labelHeight);
        const mesh = new THREE.Mesh(geometry, material);
        
        const labelOffset = depth / 2 + 0.01;
        let posX = x, posZ = z;
        
        if (rotationY === 0 || !rotationY) {
            posZ = z + labelOffset;
        } else if (rotationY === Math.PI) {
            posZ = z - labelOffset;
        } else if (rotationY === -Math.PI / 2) {
            posX = x + labelOffset;
        } else if (rotationY === Math.PI / 2) {
            posX = x - labelOffset;
        }
        
        mesh.position.set(posX, y - 0.05, posZ);
        mesh.rotation.y = rotationY;
        
        this.scene.add(mesh);
    }

    addDevice3D(device, rack) {
        const unitHeight = 50;
        const deviceHeight = (device.uEnd - device.uStart + 1) * unitHeight / 1000;
        const minDepth = 0.6;
        const depth = Math.max((rack.length || 1000) / 1000, minDepth);
        
        const cellSize = 0.6;
        const roomWidth = dataManager.currentRoomId ? (dataManager.getRoom(dataManager.currentRoomId)?.width || 10) : 10;
        const roomHeight = dataManager.currentRoomId ? (dataManager.getRoom(dataManager.currentRoomId)?.height || 10) : 10;
        
        const gridCenterX = (roomWidth - rack.coordX) * cellSize + cellSize / 2;
        const gridCenterZ = (rack.coordY - 1) * cellSize + cellSize / 2;

        const offsetN = (rack.offsetN || 0) / 1000;
        const offsetS = (rack.offsetS || 0) / 1000;
        const offsetW = (rack.offsetW || 0) / 1000;
        const offsetE = (rack.offsetE || 0) / 1000;
        
        const x = gridCenterX + offsetW - offsetE;
        const z = gridCenterZ + offsetN - offsetS;
        
        const extraU = 2;
        const rackHeight = ((rack.uCount || 42) + extraU) * unitHeight / 1000;
        const yOffset = (device.uStart - 1) * unitHeight / 1000;

        let rotationY = 0;
        let frontOffset = 0.005;
        let offsetX = 0, offsetZ = 0;
        
        if (rack.direction === '南') {
            rotationY = Math.PI;
            offsetZ = -frontOffset;
        } else if (rack.direction === '北') {
            rotationY = 0;
            offsetZ = frontOffset;
        } else if (rack.direction === '西') {
            rotationY = -Math.PI / 2;
            offsetX = -frontOffset;
        } else if (rack.direction === '东') {
            rotationY = Math.PI / 2;
            offsetX = frontOffset;
        }

        const geometry = new THREE.BoxGeometry(0.54, deviceHeight, depth);
        const color = device.color || '#ff6b6b';
        const material = new THREE.MeshPhongMaterial({ 
            color, 
            transparent: device.color && device.color.includes('rgba'), 
            opacity: device.color && device.color.includes('rgba') ? this.extractOpacity(device.color) : 1 
        });
        const mesh = new THREE.Mesh(geometry, material);
        
        mesh.position.set(x + offsetX, yOffset + deviceHeight / 2, z + offsetZ);
        mesh.rotation.y = rotationY;
        mesh.userData = { type: 'device', id: device.id };
        this.scene.add(mesh);
        this.deviceMeshes.push(mesh);

        this.addDeviceLabel(device, x + offsetX, yOffset, deviceHeight, z + offsetZ, rotationY, depth);
    }

    addDeviceLabel(device, x, yBottom, deviceHeight, z, rotationY, depth) {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.width = 256;
        canvas.height = 64;
        
        context.fillStyle = 'rgba(0, 0, 0, 0)';
        context.fillRect(0, 0, canvas.width, canvas.height);
        
        context.font = 'bold 28px Arial';
        context.fillStyle = '#ffffff';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        
        context.shadowColor = 'rgba(0, 0, 0, 0.8)';
        context.shadowBlur = 3;
        context.shadowOffsetX = 1;
        context.shadowOffsetY = 1;
        
        const deviceName = device.name || device.code || '设备';
        context.fillText(deviceName.substring(0, 10), canvas.width / 2, canvas.height / 2);
        
        const texture = new THREE.CanvasTexture(canvas);
        const material = new THREE.MeshBasicMaterial({ 
            map: texture, 
            transparent: true,
            side: THREE.DoubleSide
        });
        
        const labelWidth = 0.35;
        const labelHeight = 0.09;
        const geometry = new THREE.PlaneGeometry(labelWidth, labelHeight);
        const mesh = new THREE.Mesh(geometry, material);
        
        const yCenter = yBottom + deviceHeight / 2;
        const frontOffset = depth / 2 + 0.005;
        
        if (rotationY === 0 || !rotationY) {
            mesh.position.set(x, yCenter, z + frontOffset);
        } else if (rotationY === Math.PI) {
            mesh.position.set(x, yCenter, z - frontOffset);
            mesh.rotation.y = Math.PI;
        } else if (rotationY === -Math.PI / 2) {
            mesh.position.set(x + frontOffset, yCenter, z);
            mesh.rotation.y = -Math.PI / 2;
        } else if (rotationY === Math.PI / 2) {
            mesh.position.set(x - frontOffset, yCenter, z);
            mesh.rotation.y = Math.PI / 2;
        }
        
        this.scene.add(mesh);
    }

    highlightDevice(deviceId, showDetail = true) {
        this.highlightedMeshes.forEach(mesh => {
            mesh.material.emissive.setHex(0x000000);
        });
        this.highlightedMeshes = [];

        const deviceMesh = this.deviceMeshes.find(m => m.userData.id === deviceId);
        if (deviceMesh) {
            deviceMesh.material.emissive.setHex(0xffff00);
            this.highlightedMeshes.push(deviceMesh);
            this.focusOnTarget(deviceMesh.position);
        }

        if (showDetail) {
            this.showDeviceDetail(deviceId);
        }
    }

    clearSelection() {
        this.highlightedMeshes.forEach(mesh => {
            mesh.material.emissive.setHex(0x000000);
        });
        this.highlightedMeshes = [];
        this.hideDeviceDetail();
    }

    highlightDevicesWithConnection(deviceId, remoteDeviceId) {
        this.highlightedMeshes.forEach(mesh => {
            mesh.material.emissive.setHex(0x000000);
        });
        this.highlightedMeshes = [];

        const deviceMesh = this.deviceMeshes.find(m => m.userData.id === deviceId);
        const remoteDeviceMesh = this.deviceMeshes.find(m => m.userData.id === remoteDeviceId);
        
        if (deviceMesh) {
            deviceMesh.material.emissive.setHex(0xffff00);
            this.highlightedMeshes.push(deviceMesh);
        }
        
        if (remoteDeviceMesh) {
            remoteDeviceMesh.material.emissive.setHex(0xffff00);
            this.highlightedMeshes.push(remoteDeviceMesh);
            
            const centerX = (deviceMesh.position.x + remoteDeviceMesh.position.x) / 2;
            const centerY = (deviceMesh.position.y + remoteDeviceMesh.position.y) / 2;
            const centerZ = (deviceMesh.position.z + remoteDeviceMesh.position.z) / 2;
            this.cameraTarget.set(centerX, centerY, centerZ);
            this.camera.lookAt(this.cameraTarget);
        }
    }

    highlightRack(rackId) {
        this.highlightedMeshes.forEach(mesh => {
            mesh.material.emissive.setHex(0x000000);
        });
        this.highlightedMeshes = [];

        const rackMesh = this.rackMeshes.find(m => m.userData.id === rackId);
        if (rackMesh) {
            rackMesh.material.emissive.setHex(0xffff00);
            this.highlightedMeshes.push(rackMesh);
            this.focusOnTarget(rackMesh.position);
        }
        
        this.hideDeviceDetail();
    }

    focusOnTarget(targetPosition) {
        this.cameraTarget.copy(targetPosition);
        this.camera.lookAt(this.cameraTarget);
    }

    showDeviceDetail(deviceId, connectionInfo = null) {
        const device = dataManager.getDevice(deviceId);
        if (!device) return;
        const panel = dataManager.getPanel(device.panelId);
        const rack = device.rackId ? dataManager.getRack(device.rackId) : null;
        const rightPanel = document.getElementById('right-panel');
        rightPanel.classList.remove('hidden');

        const uEnd = device.uEnd || (device.uStart ? device.uStart + (device.uSize || 1) - 1 : 1);
        const rackCodeInfo = rack ? rack.code : '-';
        const deviceUInfo = rack && device.uStart ? `U${device.uStart} - U${uEnd}` : '-';
        const uSize = device.uSize || 1;

        let panelSvg = '';
        if (panel && panel.svg) {
            let svgContent = panel.svg;
            if (panel.interfaces && panel.interfaces.length > 0) {
                const targetInterface = connectionInfo ? connectionInfo.interfaceName : null;
                const connections = dataManager.getConnections();
                
                let interfacesHtml = '';
                panel.interfaces.forEach((iface, idx) => {
                    const transform = `translate(${iface.x - 12}, ${iface.y - 12})`;
                    const nameAttr = iface.name ? `data-name="${iface.name}"` : '';
                    const titleTag = iface.name ? `<title>${iface.name}</title>` : '';
                    const conn = connections.find(c => 
                        (c.localDeviceId === device.id && c.localInterface === (iface.name || iface.type)) ||
                        (c.remoteDeviceId === device.id && c.remoteInterface === (iface.name || iface.type))
                    );
                    const connType = conn ? conn.type : null;
                    const isTarget = targetInterface && (iface.name || iface.type) === targetInterface;
                    const isConnected = !!conn;
                    let interfaceSvg = this.getInterfaceSVGWithName(iface.type, iface.name, connType, isTarget ? targetInterface : null, isTarget && connectionInfo ? connectionInfo.connectionType : null);
                    if (isTarget) {
                        interfaceSvg = interfaceSvg.replace(/stroke="[^"]*"/g, 'stroke="#ff0000"').replace('stroke-width="2"', 'stroke-width="4"');
                    } else if (isConnected) {
                        interfaceSvg = interfaceSvg.replace(/stroke="[^"]*"/g, 'stroke="#00aa00"');
                    }
                    const interfaceClass = isTarget ? 'selected-interface' : (isConnected ? 'connected-interface' : '');
                    interfaceSvg = interfaceSvg.replace('<svg', `<svg ${nameAttr} class="${interfaceClass}" style="cursor:pointer;">${titleTag}<`);
                    interfacesHtml += `<g class="panel-interface" data-device-id="${device.id}" data-interface-name="${iface.name || iface.type}" data-interface-type="${iface.type}" transform="${transform}" ${nameAttr}>${interfaceSvg}</g>`;
                });
                
                svgContent = svgContent.replace('</svg>', `${interfacesHtml}</svg>`);
            }
            svgContent = svgContent.replace('width="400"', 'width="100%"');
            svgContent = svgContent.replace(/height="(\d+)"/, 'height="auto"');
            panelSvg = `
                <div class="panel-svg" id="device-panel-svg">
                    ${svgContent}
                </div>
            `;
        }

        let connectionHtml = '';
        if (connectionInfo) {
            const remoteDevice = connectionInfo.remoteDevice;
            const remotePanel = connectionInfo.remotePanel;
            const isLocal = connectionInfo.isLocal;
            const remoteRack = remoteDevice?.rackId ? dataManager.getRack(remoteDevice.rackId) : null;
            const remoteRackCodeInfo = remoteRack ? remoteRack.code : '-';
            const remoteUEnd = remoteDevice.uEnd || (remoteDevice.uStart ? remoteDevice.uStart + (remoteDevice.uSize || 1) - 1 : 1);
            const remoteUInfo = remoteRack && remoteDevice.uStart ? `U${remoteDevice.uStart} - U${remoteUEnd}` : '-';
            
            let remotePanelSvg = '';
            if (remotePanel && remotePanel.svg) {
                let svgContent = remotePanel.svg;
                if (remotePanel.interfaces && remotePanel.interfaces.length > 0) {
                    const remoteInterfaceName = isLocal ? connectionInfo.conn.remoteInterface : connectionInfo.conn.localInterface;
                    const connections = dataManager.getConnections();
                    
                    let remoteInterfacesHtml = '';
                    remotePanel.interfaces.forEach(iface => {
                        const isTargetInterface = (iface.name || iface.type) === remoteInterfaceName;
                        const transform = `translate(${iface.x - 12}, ${iface.y - 12})`;
                        const nameAttr = iface.name ? `data-name="${iface.name}"` : '';
                        const titleTag = iface.name ? `<title>${iface.name}</title>` : '';
                        const conn = connections.find(c => 
                            (c.localDeviceId === remoteDevice.id && c.localInterface === (iface.name || iface.type)) ||
                            (c.remoteDeviceId === remoteDevice.id && c.remoteInterface === (iface.name || iface.type))
                        );
                        const connType = conn ? conn.type : null;
                        const isConnected = !!conn;
                        let interfaceSvg = this.getInterfaceSVGWithName(iface.type, iface.name, connType, isTargetInterface ? remoteInterfaceName : null, isTargetInterface ? connectionInfo.connectionType : null);
                        if (isTargetInterface) {
                            interfaceSvg = interfaceSvg.replace(/stroke="[^"]*"/g, 'stroke="#ff0000"').replace('stroke-width="2"', 'stroke-width="4"');
                        } else if (isConnected) {
                            interfaceSvg = interfaceSvg.replace(/stroke="[^"]*"/g, 'stroke="#00aa00"');
                        }
                        const interfaceClass = isTargetInterface ? 'selected-interface' : (isConnected ? 'connected-interface' : '');
                        interfaceSvg = interfaceSvg.replace('<svg', `<svg ${nameAttr} class="${interfaceClass}" style="cursor:pointer;">${titleTag}<`);
                        remoteInterfacesHtml += `<g class="panel-interface" data-device-id="${remoteDevice.id}" data-interface-name="${iface.name || iface.type}" data-interface-type="${iface.type}" transform="${transform}" ${nameAttr}>${interfaceSvg}</g>`;
                    });
                    
                    svgContent = svgContent.replace('</svg>', `${remoteInterfacesHtml}</svg>`);
                }
                svgContent = svgContent.replace('width="400"', 'width="100%"');
                svgContent = svgContent.replace(/height="(\d+)"/, 'height="auto"');
                remotePanelSvg = `
                    <div class="panel-svg" id="remote-panel-svg">
                        ${svgContent}
                    </div>
                `;
            }

            connectionHtml = `
                <div style="margin-top: 15px; border-top: 1px solid var(--c-border); padding-top: 15px;">
                    <h4 style="margin: 0 0 10px; color: var(--c-primary);">← 对端设备</h4>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px;">
                        <div class="detail-item"><label>名称:</label><span>${remoteDevice?.name || '-'}</span></div>
                        <div class="detail-item"><label>分类:</label><span>${remoteDevice?.category || '-'}</span></div>
                        <div class="detail-item"><label>品牌:</label><span>${remoteDevice?.brand || '-'}</span></div>
                        <div class="detail-item"><label>型号:</label><span>${remoteDevice?.model || '-'}</span></div>
                        <div class="detail-item"><label>机柜:</label><span>${remoteRackCodeInfo}</span></div>
                        <div class="detail-item"><label>U位:</label><span>${remoteUInfo}</span></div>
                    </div>
                    <h4 style="margin: 15px 0 10px;">面板接口 - ${isLocal ? connectionInfo.conn.remoteInterface : connectionInfo.conn.localInterface} (${connectionInfo.connectionType})</h4>
                    ${remotePanelSvg || '<p style="color: var(--c-text-disabled);">暂无面板</p>'}
                </div>
            `;
        }

        rightPanel.innerHTML = `
            <div id="panel-detail" style="position: relative; padding: 20px;">
                <button onclick="ui.hideDeviceDetail()" style="position: absolute; top: 10px; right: 10px; border: none; background: none; font-size: 24px; cursor: pointer; color: var(--c-text-muted);">&times;</button>
                <h3 style="margin-top: 0; margin-bottom: 10px;">设备详情</h3>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px;">
                    <div class="detail-item">
                        <label>名称:</label>
                        <span>${device.name}</span>
                    </div>
                    <div class="detail-item">
                        <label>分类:</label>
                        <span>${device.category || '-'}</span>
                    </div>
                    <div class="detail-item">
                        <label>品牌:</label>
                        <span>${device.brand || '-'}</span>
                    </div>
                    <div class="detail-item">
                        <label>型号:</label>
                        <span>${device.model || '-'}</span>
                    </div>
                    <div class="detail-item">
                        <label>机柜:</label>
                        <span>${rackCodeInfo}</span>
                    </div>
                    <div class="detail-item">
                        <label>U位:</label>
                        <span>${deviceUInfo}</span>
                    </div>
                </div>
                <h4 style="margin: 15px 0 10px;">面板接口 ${connectionInfo ? '- ' + connectionInfo.interfaceName + ' (' + connectionInfo.connectionType + ')' : ''}</h4>
                ${panelSvg}
                ${connectionHtml}
            </div>
        `;
        
        document.querySelectorAll('#device-panel-svg .panel-interface, #remote-panel-svg .panel-interface').forEach(el => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const ifaceName = el.dataset.interfaceName;
                const devId = el.dataset.deviceId;
                ui.showInterfaceConnection(devId, ifaceName);
            });
        });
    }

    hideDeviceDetail() {
        const rightPanel = document.getElementById('right-panel');
        rightPanel.classList.add('hidden');
    }

    showInterfaceConnection(deviceId, interfaceName) {
        const connections = dataManager.getConnections();
        const conn = connections.find(c => 
            (c.localDeviceId === deviceId && c.localInterface === interfaceName) ||
            (c.remoteDeviceId === deviceId && c.remoteInterface === interfaceName)
        );

        if (!conn) {
            this.alert('该接口暂无连接');
            return;
        }

        const isLocal = conn.localDeviceId === deviceId;
        const remoteDeviceId = isLocal ? conn.remoteDeviceId : conn.localDeviceId;
        const remoteDevice = dataManager.getDevice(remoteDeviceId);
        const remotePanel = remoteDevice ? dataManager.getPanel(remoteDevice.panelId) : null;

        const connectionInfo = {
            conn: conn,
            remoteDevice: remoteDevice,
            remotePanel: remotePanel,
            isLocal: isLocal,
            interfaceName: interfaceName,
            connectionType: conn.type
        };

        this.showDeviceDetail(deviceId, connectionInfo);
        this.highlightDevicesWithConnection(deviceId, remoteDeviceId);
    }

    renderRoomManagement() {
        const rooms = dataManager.getRooms();
        const content = document.getElementById('content-area');
        content.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>机房管理</h3>
                    <button class="btn btn-primary" onclick="ui.showAddRoomModal()">添加机房</button>
                </div>
                ${rooms.length === 0 ? `
                    <div class="empty-state">
                        <h4>暂无机房数据</h4>
                        <p>点击"添加机房"按钮创建第一个机房</p>
                    </div>
                ` : `
                    <table>
                        <thead>
                            <tr>
                                <th>机房名称</th>
                                <th>位置</th>
                                <th>规格</th>
                                <th>备注</th>
                                <th>操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rooms.map(room => `
                                <tr>
                                    <td>${room.name}</td>
                                    <td>${room.location || '-'}</td>
                                    <td>${room.width} x ${room.height}</td>
                                    <td>${room.remark || '-'}</td>
                                    <td>
                                        <div class="action-buttons">
                                            ${room.id === dataManager.currentRoomId
                                                ? `<button class="btn btn-sm btn-selected" type="button" disabled>已选择</button>`
                                                : `<button class="btn btn-sm btn-success" type="button" onclick="ui.selectRoom('${room.id}')">选择</button>`}
                                            <button class="btn btn-sm btn-primary" onclick="ui.showEditRoomModal('${room.id}')">编辑</button>
                                            <button class="btn btn-sm btn-danger" onclick="ui.deleteRoom('${room.id}')">删除</button>
                                        </div>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `}
            </div>
        `;
    }

    showAddRoomModal() {
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>添加机房</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <div class="form-group">
                            <label>机房名称 *</label>
                            <input type="text" id="room-name" placeholder="请输入机房名称">
                        </div>
                        <div class="form-group">
                            <label>机房位置</label>
                            <input type="text" id="room-location" placeholder="请输入机房位置">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>长 (格子数)</label>
                                <input type="number" id="room-width" value="30" min="1" max="100">
                            </div>
                            <div class="form-group">
                                <label>宽 (格子数)</label>
                                <input type="number" id="room-height" value="30" min="1" max="100">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>备注</label>
                            <textarea id="room-remark" rows="3" placeholder="请输入备注"></textarea>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.addRoom()">保存</button>
                    </div>
                </div>
            </div>
        `);
    }

    showEditRoomModal(id) {
        const room = dataManager.getRoom(id);
        if (!room) return;
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>编辑机房</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <input type="hidden" id="room-id" value="${room.id}">
                        <div class="form-group">
                            <label>机房名称 *</label>
                            <input type="text" id="room-name" value="${room.name}" placeholder="请输入机房名称">
                        </div>
                        <div class="form-group">
                            <label>机房位置</label>
                            <input type="text" id="room-location" value="${room.location || ''}" placeholder="请输入机房位置">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>长 (格子数)</label>
                                <input type="number" id="room-width" value="${room.width}" min="1" max="100">
                            </div>
                            <div class="form-group">
                                <label>宽 (格子数)</label>
                                <input type="number" id="room-height" value="${room.height}" min="1" max="100">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>备注</label>
                            <textarea id="room-remark" rows="3" placeholder="请输入备注">${room.remark || ''}</textarea>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.updateRoom()">保存</button>
                    </div>
                </div>
            </div>
        `);
    }

    addRoom() {
        const name = document.getElementById('room-name').value.trim();
        const location = document.getElementById('room-location').value.trim();
        const width = parseInt(document.getElementById('room-width').value) || 30;
        const height = parseInt(document.getElementById('room-height').value) || 30;
        const remark = document.getElementById('room-remark').value.trim();
        if (!name) {
            this.alert('请输入机房名称');
            return;
        }
        dataManager.addRoom({ name, location, width, height, remark });
        this.closeModal();
        this.updateCurrentRoom();
        this.renderRoomManagement();
    }

    updateRoom() {
        const id = document.getElementById('room-id').value;
        const name = document.getElementById('room-name').value.trim();
        const location = document.getElementById('room-location').value.trim();
        const width = parseInt(document.getElementById('room-width').value) || 30;
        const height = parseInt(document.getElementById('room-height').value) || 30;
        const remark = document.getElementById('room-remark').value.trim();
        if (!name) {
            this.alert('请输入机房名称');
            return;
        }
        dataManager.updateRoom(id, { name, location, width, height, remark });
        this.closeModal();
        this.updateCurrentRoom();
        this.renderRoomManagement();
    }

    deleteRoom(id) {
        this.confirm('确定要删除此机房吗？关联的机柜、设备和连线也将被删除。', () => {
            dataManager.deleteRoom(id);
            this.updateCurrentRoom();
            this.renderRoomManagement();
        });
    }

    renderRackManagement() {
        const rooms = dataManager.getRooms();
        const racks = this.selectedRoomId ? dataManager.getRacks(this.selectedRoomId) : dataManager.getRacks();
        const content = document.getElementById('content-area');
        content.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>机柜管理</h3>
                    <button class="btn btn-primary" onclick="ui.showAddRackModal()">添加机柜</button>
                </div>
                ${racks.length === 0 ? `
                    <div class="empty-state">
                        <h4>暂无机柜数据</h4>
                        <p>${this.selectedRoomId ? '该机房暂无机柜' : '点击"添加机柜"按钮创建第一个机柜'}</p>
                    </div>
                ` : `
                    <table>
                        <thead>
                            <tr>
                                <th>机柜名称</th>
                                <th>所属机房</th>
                                <th>坐标</th>
                                <th>U位数</th>
                                <th>方向</th>
                                <th>操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${racks.map(rack => {
                                const room = dataManager.getRoom(rack.roomId);
                                return `
                                    <tr>
                                        <td>${rack.code}</td>
                                        <td>${room ? room.name : '-'}</td>
                                        <td>(${rack.coordX}, ${rack.coordY})</td>
                                        <td>${rack.uCount}U</td>
                                        <td>${rack.direction}</td>
                                        <td>
                                            <div class="action-buttons">
                                                <button class="btn btn-sm btn-primary" onclick="ui.showEditRackModal('${rack.id}')">编辑</button>
                                                <button class="btn btn-sm btn-danger" onclick="ui.deleteRack('${rack.id}')">删除</button>
                                            </div>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `}
            </div>
        `;
    }

    showAddRackModal() {
        console.log('showAddRackModal called');
        const rooms = dataManager.getRooms();
        if (rooms.length === 0) {
            this.alert('请先添加机房');
            return;
        }
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>添加机柜</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <div class="form-group">
                            <label>所属机房 *</label>
                            <select id="rack-room">
                                <option value="">请选择机房</option>
                                ${rooms.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>机柜名称 *</label>
                            <input type="text" id="rack-code" placeholder="请输入机柜名称">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>X坐标</label>
                                <input type="number" id="rack-x" value="1" min="1">
                            </div>
                            <div class="form-group">
                                <label>Y坐标</label>
                                <input type="number" id="rack-y" value="1" min="1">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>方向</label>
                            <select id="rack-direction">
                                <option value="东">东</option>
                                <option value="南">南</option>
                                <option value="西">西</option>
                                <option value="北">北</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>U位数</label>
                            <input type="number" id="rack-u" value="42" min="1" max="60">
                        </div>
                        <div class="form-group">
                            <label>长度 (mm)</label>
                            <input type="number" id="rack-length" value="1000" min="600" max="2000">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>偏移(北) mm</label>
                                <input type="number" id="rack-offset-n" value="0">
                            </div>
                            <div class="form-group">
                                <label>偏移(南) mm</label>
                                <input type="number" id="rack-offset-s" value="0">
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>偏移(西) mm</label>
                                <input type="number" id="rack-offset-w" value="0">
                            </div>
                            <div class="form-group">
                                <label>偏移(东) mm</label>
                                <input type="number" id="rack-offset-e" value="0">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>颜色</label>
                            ${this.getColorPickerHtml('rack', '#4a5568', 50)}
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.addRack()">保存</button>
                    </div>
                </div>
            </div>
        `);
    }

    showEditRackModal(id) {
        const rack = dataManager.getRack(id);
        const rooms = dataManager.getRooms();
        if (!rack) return;
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>编辑机柜</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <input type="hidden" id="rack-id" value="${rack.id}">
                        <div class="form-group">
                            <label>所属机房 *</label>
                            <select id="rack-room">
                                <option value="">请选择机房</option>
                                ${rooms.map(r => `<option value="${r.id}" ${r.id === rack.roomId ? 'selected' : ''}>${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>机柜名称 *</label>
                            <input type="text" id="rack-code" value="${rack.code}" placeholder="请输入机柜名称">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>X坐标</label>
                                <input type="number" id="rack-x" value="${rack.coordX || 1}" min="1">
                            </div>
                            <div class="form-group">
                                <label>Y坐标</label>
                                <input type="number" id="rack-y" value="${rack.coordY || 1}" min="1">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>方向</label>
                            <select id="rack-direction">
                                <option value="东" ${rack.direction === '东' ? 'selected' : ''}>东</option>
                                <option value="南" ${rack.direction === '南' ? 'selected' : ''}>南</option>
                                <option value="西" ${rack.direction === '西' ? 'selected' : ''}>西</option>
                                <option value="北" ${rack.direction === '北' ? 'selected' : ''}>北</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>U位数</label>
                            <input type="number" id="rack-u" value="${rack.uCount}" min="1" max="60">
                        </div>
                        <div class="form-group">
                            <label>长度 (mm)</label>
                            <input type="number" id="rack-length" value="${rack.length}" min="600" max="2000">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>偏移(北) mm</label>
                                <input type="number" id="rack-offset-n" value="${rack.offsetN || 0}">
                            </div>
                            <div class="form-group">
                                <label>偏移(南) mm</label>
                                <input type="number" id="rack-offset-s" value="${rack.offsetS || 0}">
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>偏移(西) mm</label>
                                <input type="number" id="rack-offset-w" value="${rack.offsetW || 0}">
                            </div>
                            <div class="form-group">
                                <label>偏移(东) mm</label>
                                <input type="number" id="rack-offset-e" value="${rack.offsetE || 0}">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>颜色</label>
                            ${this.getColorPickerHtml('rack-edit', rack.color ? this.rgbaToHex(rack.color) : '#4a5568', this.getRackOpacity(rack.color))}
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.updateRack()">保存</button>
                    </div>
                </div>
            </div>
        `);
    }

    addRack() {
        const roomId = document.getElementById('rack-room').value;
        const code = document.getElementById('rack-code').value.trim();
        const coordX = parseInt(document.getElementById('rack-x').value) || 1;
        const coordY = parseInt(document.getElementById('rack-y').value) || 1;
        const uCount = parseInt(document.getElementById('rack-u').value) || 42;
        const length = parseInt(document.getElementById('rack-length').value) || 1000;
        const direction = document.getElementById('rack-direction').value;
        const offsetN = parseInt(document.getElementById('rack-offset-n').value) || 0;
        const offsetS = parseInt(document.getElementById('rack-offset-s').value) || 0;
        const offsetW = parseInt(document.getElementById('rack-offset-w').value) || 0;
        const offsetE = parseInt(document.getElementById('rack-offset-e').value) || 0;
        const colorObj = this.getColorValue('rack');
        const color = colorObj.rgba;
        if (!roomId) {
            this.alert('请选择所属机房');
            return;
        }
        if (!code) {
            this.alert('请输入机柜名称');
            return;
        }
        dataManager.addRack({ roomId, code, coordX, coordY, uCount, length, direction, offsetN, offsetS, offsetW, offsetE, color });
        this.closeModal();
        this.renderRackManagement();
    }

    updateRack() {
        const id = document.getElementById('rack-id').value;
        const roomId = document.getElementById('rack-room').value;
        const code = document.getElementById('rack-code').value.trim();
        const coordX = parseInt(document.getElementById('rack-x').value) || 1;
        const coordY = parseInt(document.getElementById('rack-y').value) || 1;
        const uCount = parseInt(document.getElementById('rack-u').value) || 42;
        const length = parseInt(document.getElementById('rack-length').value) || 1000;
        const direction = document.getElementById('rack-direction').value;
        const offsetN = parseInt(document.getElementById('rack-offset-n').value) || 0;
        const offsetS = parseInt(document.getElementById('rack-offset-s').value) || 0;
        const offsetW = parseInt(document.getElementById('rack-offset-w').value) || 0;
        const offsetE = parseInt(document.getElementById('rack-offset-e').value) || 0;
        const colorObj = this.getColorValue('rack-edit');
        const color = colorObj.rgba;
        if (!roomId) {
            this.alert('请选择所属机房');
            return;
        }
        if (!code) {
            this.alert('请输入机柜名称');
            return;
        }
        dataManager.updateRack(id, { roomId, code, coordX, coordY, uCount, length, direction, offsetN, offsetS, offsetW, offsetE, color });
        this.closeModal();
        this.renderRackManagement();
    }

    deleteRack(id) {
        this.confirm('确定要删除此机柜吗？关联的设备和连线也将被删除。', () => {
            dataManager.deleteRack(id);
            this.renderRackManagement();
        });
    }

    renderDeviceManagement() {
        const devices = this.selectedRoomId ? dataManager.getDevices(this.selectedRoomId) : dataManager.getDevices();
        const content = document.getElementById('content-area');
        content.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>设备管理</h3>
                    <div style="display: flex; gap: 10px;">
                        <button class="btn" onclick="ui.exportDevices()">导出CSV</button>
                        <button class="btn btn-primary" onclick="ui.showAddDeviceModal()">添加设备</button>
                    </div>
                </div>
                ${devices.length === 0 ? `
                    <div class="empty-state">
                        <h4>暂无设备数据</h4>
                        <p>${this.selectedRoomId ? '该机房暂无设备' : '点击"添加设备"按钮创建第一个设备'}</p>
                    </div>
                ` : `
                    <table>
                        <thead>
                            <tr>
                                <th>设备名称</th>
                                <th>类别</th>
                                <th>品牌</th>
                                <th>型号</th>
                                <th>所属机房</th>
                                <th>所属机柜</th>
                                <th>起止U位</th>
                                <th>操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${devices.map(device => {
                                const room = dataManager.getRoom(device.roomId);
                                const rack = dataManager.getRack(device.rackId);
                                const uRange = device.uStart && device.uEnd ? `U${device.uStart}-U${device.uEnd}` : '-';
                                return `
                                    <tr>
                                        <td>${device.name}</td>
                                        <td>${device.category}</td>
                                        <td>${device.brand || '-'}</td>
                                        <td>${device.model || '-'}</td>
                                        <td>${room ? room.name : '-'}</td>
                                        <td>${rack ? rack.code : '-'}</td>
                                        <td>${uRange}</td>
                                        <td>
                                            <div class="action-buttons">
                                                <button class="btn btn-sm btn-primary" onclick="ui.showEditDeviceModal('${device.id}')">编辑</button>
                                                <button class="btn btn-sm btn-danger" onclick="ui.deleteDevice('${device.id}')">删除</button>
                                            </div>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `}
            </div>
        `;
    }

    showAddDeviceModal() {
        const rooms = dataManager.getRooms();
        const panels = dataManager.getPanels();
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>添加设备</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <div class="form-group">
                            <label>所属机房 *</label>
                            <select id="device-room" onchange="ui.updateRackSelect()">
                                <option value="">请选择机房</option>
                                ${rooms.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>所属机柜 *</label>
                            <select id="device-rack">
                                <option value="">请先选择机房</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>设备名称 *</label>
                            <input type="text" id="device-name" placeholder="请输入设备名称">
                        </div>
                        <div class="form-group">
                            <label>设备类别</label>
                            <select id="device-category">
                                <option value="网络设备">网络设备</option>
                                <option value="安全设备">安全设备</option>
                                <option value="计算设备">计算设备</option>
                                <option value="存储设备">存储设备</option>
                                <option value="密码设备">密码设备</option>
                                <option value="其它">其它</option>
                            </select>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>品牌</label>
                                <input type="text" id="device-brand" placeholder="请输入品牌">
                            </div>
                            <div class="form-group">
                                <label>型号</label>
                                <input type="text" id="device-model" placeholder="请输入型号">
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>起始U位</label>
                                <input type="number" id="device-u-start" value="1" min="1">
                            </div>
                            <div class="form-group">
                                <label>结束U位</label>
                                <input type="number" id="device-u-end" value="2" min="1">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>设备面板</label>
                            <select id="device-panel">
                                <option value="">无</option>
                                ${panels.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>颜色</label>
                            ${this.getColorPickerHtml('device', '#3182ce', 50)}
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.addDevice()">保存</button>
                    </div>
                </div>
            </div>
        `);
    }

    updateRackSelect(rackId = null) {
        const roomId = document.getElementById('device-room').value;
        const select = document.getElementById('device-rack');
        if (!roomId) {
            select.innerHTML = '<option value="">请先选择机房</option>';
            return;
        }
        const racks = dataManager.getRacks(roomId);
        select.innerHTML = '<option value="">请选择机柜</option>';
        racks.forEach(r => {
            select.innerHTML += `<option value="${r.id}" ${r.id === rackId ? 'selected' : ''}>${r.code}</option>`;
        });
    }

    showEditDeviceModal(id) {
        const device = dataManager.getDevice(id);
        const rooms = dataManager.getRooms();
        const panels = dataManager.getPanels();
        if (!device) return;
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>编辑设备</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <input type="hidden" id="device-id" value="${device.id}">
                        <div class="form-group">
                            <label>所属机房 *</label>
                            <select id="device-room" onchange="ui.updateRackSelect('${device.rackId}')">
                                <option value="">请选择机房</option>
                                ${rooms.map(r => `<option value="${r.id}" ${r.id === device.roomId ? 'selected' : ''}>${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>所属机柜 *</label>
                            <select id="device-rack">
                                <option value="">请先选择机房</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>设备名称 *</label>
                            <input type="text" id="device-name" value="${device.name}" placeholder="请输入设备名称">
                        </div>
                        <div class="form-group">
                            <label>设备类别</label>
                            <select id="device-category">
                                <option value="网络设备" ${device.category === '网络设备' ? 'selected' : ''}>网络设备</option>
                                <option value="安全设备" ${device.category === '安全设备' ? 'selected' : ''}>安全设备</option>
                                <option value="计算设备" ${device.category === '计算设备' ? 'selected' : ''}>计算设备</option>
                                <option value="存储设备" ${device.category === '存储设备' ? 'selected' : ''}>存储设备</option>
                                <option value="密码设备" ${device.category === '密码设备' ? 'selected' : ''}>密码设备</option>
                                <option value="其它" ${device.category === '其它' ? 'selected' : ''}>其它</option>
                            </select>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>品牌</label>
                                <input type="text" id="device-brand" value="${device.brand || ''}" placeholder="请输入品牌">
                            </div>
                            <div class="form-group">
                                <label>型号</label>
                                <input type="text" id="device-model" value="${device.model || ''}" placeholder="请输入型号">
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>起始U位</label>
                                <input type="number" id="device-u-start" value="${device.uStart || 1}" min="1">
                            </div>
                            <div class="form-group">
                                <label>结束U位</label>
                                <input type="number" id="device-u-end" value="${device.uEnd || 2}" min="1">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>设备面板</label>
                            <select id="device-panel">
                                <option value="">无</option>
                                ${panels.map(p => `<option value="${p.id}" ${p.id === device.panelId ? 'selected' : ''}>${p.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>颜色</label>
                            ${this.getColorPickerHtml('device-edit', device.color ? this.rgbaToHex(device.color) : '#3182ce', this.getRackOpacity(device.color))}
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.updateDevice()">保存</button>
                    </div>
                </div>
            </div>
        `);
        setTimeout(() => this.updateRackSelect(device.rackId), 100);
    }

    addDevice() {
        const roomId = document.getElementById('device-room').value;
        const rackId = document.getElementById('device-rack').value;
        const name = document.getElementById('device-name').value.trim();
        const category = document.getElementById('device-category').value;
        const brand = document.getElementById('device-brand').value.trim();
        const model = document.getElementById('device-model').value.trim();
        const uStart = parseInt(document.getElementById('device-u-start').value) || 1;
        const uEnd = parseInt(document.getElementById('device-u-end').value) || 2;
        const panelId = document.getElementById('device-panel').value;
        const colorObj = this.getColorValue('device');
        const color = colorObj.rgba;
        if (!roomId || !rackId) {
            this.alert('请选择机房和机柜');
            return;
        }
        if (!name) {
            this.alert('请输入设备名称');
            return;
        }
        dataManager.addDevice({ roomId, rackId, name, category, brand, model, uStart, uEnd, panelId, color });
        this.closeModal();
        this.renderDeviceManagement();
    }

    updateDevice() {
        const id = document.getElementById('device-id').value;
        const roomId = document.getElementById('device-room').value;
        const rackId = document.getElementById('device-rack').value;
        const name = document.getElementById('device-name').value.trim();
        const category = document.getElementById('device-category').value;
        const brand = document.getElementById('device-brand').value.trim();
        const model = document.getElementById('device-model').value.trim();
        const uStart = parseInt(document.getElementById('device-u-start').value) || 1;
        const uEnd = parseInt(document.getElementById('device-u-end').value) || 2;
        const panelId = document.getElementById('device-panel').value;
        const colorObj = this.getColorValue('device-edit');
        const color = colorObj.rgba;
        if (!roomId || !rackId) {
            this.alert('请选择机房和机柜');
            return;
        }
        if (!name) {
            this.alert('请输入设备名称');
            return;
        }
        dataManager.updateDevice(id, { roomId, rackId, name, category, brand, model, uStart, uEnd, panelId, color });
        this.closeModal();
        this.renderDeviceManagement();
    }

    deleteDevice(id) {
        this.confirm('确定要删除此设备吗？关联的连线也将被删除。', () => {
            dataManager.deleteDevice(id);
            this.renderDeviceManagement();
        });
    }

    exportDevices() {
        const devices = this.selectedRoomId ? dataManager.getDevices(this.selectedRoomId) : dataManager.getDevices();
        
        let csvContent = '\uFEFF设备名称,类别,品牌,型号,所属机房,所属机柜,起止U位\n';
        
        devices.forEach(device => {
            const room = dataManager.getRoom(device.roomId);
            const rack = dataManager.getRack(device.rackId);
            const uRange = device.uStart && device.uEnd ? `U${device.uStart}-U${device.uEnd}` : '';
            
            const row = [
                device.name,
                device.category,
                device.brand || '',
                device.model || '',
                room ? room.name : '',
                rack ? rack.code : '',
                uRange
            ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
            
            csvContent += row + '\n';
        });
        
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `设备管理_${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
    }

    getInterfaceSVG(type) {
        const interfaces = {
            '光口': '<svg width="18" height="18" viewBox="0 0 18 18"><rect x="3" y="5" width="12" height="8" rx="0" stroke="#222" stroke-width="1" fill="none"/><circle cx="9" cy="9" r="2" fill="#222"/></svg>',
            '网口': '<svg width="18" height="18" viewBox="0 0 18 18"><rect x="3" y="5" width="12" height="8" rx="0" stroke="#222" stroke-width="1" fill="none"/><rect x="5" y="7.5" width="8" height="1.5" fill="#222"/><rect x="5" y="9.5" width="8" height="1.5" fill="#222"/></svg>',
            'USB': '<svg width="18" height="18" viewBox="0 0 18 18"><rect x="3" y="5" width="12" height="8" rx="0.5" stroke="#222" stroke-width="1" fill="none"/><path d="M5 7 L13 7 L12 11 L6 11 Z" stroke="#222" stroke-width="1" fill="none"/><rect x="8" y="5" width="2" height="1" fill="#222"/></svg>',
            '串口': '<svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="5" width="12" height="8" rx="0.5" stroke="#222" stroke-width="1" fill="none"/><circle cx="7" cy="8" r="0.6" fill="#222"/><circle cx="9" cy="8" r="0.6" fill="#222"/><circle cx="11" cy="8" r="0.6" fill="#222"/><circle cx="7" cy="10" r="0.6" fill="#222"/><circle cx="9" cy="10" r="0.6" fill="#222"/><circle cx="11" cy="10" r="0.6" fill="#222"/></svg>',
            '电源': '<svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="3" width="18" height="18" rx="1" stroke="#222" stroke-width="1" fill="none"/><circle cx="12" cy="12" r="4" stroke="#222" stroke-width="1" fill="none"/><circle cx="12" cy="12" r="2" stroke="#222" stroke-width="1" fill="none"/><line x1="12" y1="6" x2="12" y2="8" stroke="#222" stroke-width="1"/></svg>',
            '风扇': '<svg width="36" height="36" viewBox="0 0 36 36"><circle cx="18" cy="18" r="14" stroke="#222" stroke-width="1.2" fill="none"/><circle cx="18" cy="18" r="2" fill="#222"/><path d="M18 6 L18 12" stroke="#222" stroke-width="1.2" stroke-linecap="round"/><path d="M30 18 L24 18" stroke="#222" stroke-width="1.2" stroke-linecap="round"/><path d="M18 30 L18 24" stroke="#222" stroke-width="1.2" stroke-linecap="round"/><path d="M6 18 L12 18" stroke="#222" stroke-width="1.2" stroke-linecap="round"/></svg>'
        };
        return interfaces[type] || interfaces['网口'];
    }

    getInterfaceSVGWithName(type, name, connectionType = null, selectedName = null, selectedConnectionType = null) {
        const svgContent = this.getInterfaceSVG(type);
        if (name) {
            return `<svg width="24" height="24" viewBox="0 0 24 24">
                ${svgContent.replace('width="24" height="24"', 'width="24" height="24"')}
                <title>${name}${connectionType ? ' (' + connectionType + ')' : ''}</title>
            </svg>`;
        } else if (selectedName) {
            const labelText = selectedConnectionType ? `${selectedName} (${selectedConnectionType})` : selectedName;
            return `<svg width="70" height="24" viewBox="0 0 70 24">
                ${svgContent.replace('width="24" height="24"', 'width="24" height="24"')}
                <text x="28" y="15" font-size="9" fill="#333">${labelText}</text>
            </svg>`;
        }
        return svgContent;
    }

    renderPanelManagement() {
        const panels = dataManager.getPanels();
        const content = document.getElementById('content-area');
        content.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>面板管理</h3>
                    <div style="display: flex; gap: 10px;">
                        <button class="btn" onclick="ui.importPanels()">恢复</button>
                        <button class="btn" onclick="ui.exportPanels()">备份</button>
                        <button class="btn btn-primary" onclick="ui.showAddPanelModal()">添加面板</button>
                    </div>
                </div>
                ${panels.length === 0 ? `
                    <div class="empty-state">
                        <h4>暂无面板数据</h4>
                        <p>点击"添加面板"按钮创建第一个面板</p>
                    </div>
                ` : `
                    <table>
                        <thead>
                            <tr>
                                <th>面板名称</th>
                                <th>规格</th>
                                <th>操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${panels.map(panel => `
                                <tr>
                                    <td>${panel.name}</td>
                                    <td>${panel.uSize}U</td>
                                    <td>
                                        <div class="action-buttons">
                                            <button class="btn btn-sm btn-primary" onclick="ui.showEditPanelModal('${panel.id}')">编辑</button>
                                            <button class="btn btn-sm btn-danger" onclick="ui.deletePanel('${panel.id}')">删除</button>
                                        </div>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `}
            </div>
        `;
    }

    showAddPanelModal() {
        const tempId = 'temp_' + Date.now();
        this.currentPanelId = tempId;
        
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>添加面板</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <div class="form-group">
                            <label>面板名称 *</label>
                            <input type="text" id="panel-name" placeholder="请输入面板名称">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>规格 (U)</label>
                                <select id="panel-usize" onchange="ui.updatePanelCanvasSize()">
                                    ${[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20].map(u => `<option value="${u}" ${u === 1 ? 'selected' : ''}>${u}U</option>`).join('')}
                                </select>
                            </div>
                            <div class="form-group" style="flex: 1;">
                                <label>备注</label>
                                <input type="text" id="panel-remark" placeholder="请输入备注">
                            </div>
                        </div>

                        <div class="form-group">
                            <label>接口库</label>
                            <div class="interface-library" style="display: flex; gap: 10px; flex-wrap: wrap;">
                                <div class="interface-item" data-type="网口" onclick="ui.addInterfaceByClick('网口')">
                                    ${this.getInterfaceSVG('网口')}
                                    <div>网口</div>
                                </div>
                                <div class="interface-item" data-type="光口" onclick="ui.addInterfaceByClick('光口')">
                                    ${this.getInterfaceSVG('光口')}
                                    <div>光口</div>
                                </div>
                                <div class="interface-item" data-type="USB" onclick="ui.addInterfaceByClick('USB')">
                                    ${this.getInterfaceSVG('USB')}
                                    <div>USB</div>
                                </div>
                                <div class="interface-item" data-type="串口" onclick="ui.addInterfaceByClick('串口')">
                                    ${this.getInterfaceSVG('串口')}
                                    <div>串口</div>
                                </div>
                                <div class="interface-item" data-type="电源" onclick="ui.addInterfaceByClick('电源')">
                                    ${this.getInterfaceSVG('电源')}
                                    <div>电源</div>
                                </div>
                                <div class="interface-item" data-type="风扇" onclick="ui.addInterfaceByClick('风扇')">
                                    ${this.getInterfaceSVG('风扇')}
                                    <div>风扇</div>
                                </div>
                            </div>
                            <small style="color: var(--c-text-muted);">提示：点击接口添加到画布，单击画布上的接口编辑命名或删除，支持键盘方向键平移</small>
                        </div>

                        <div class="form-group">
                            <label>面板画布</label>
                            <div style="display: flex; gap: 10px; margin-bottom: 10px;">
                                <button type="button" class="btn btn-sm" id="draw-rect-btn" onclick="ui.setDrawMode('rect')">矩形</button>
                                <button type="button" class="btn btn-sm" id="draw-circle-btn" onclick="ui.setDrawMode('circle')">圆形</button>
                                <button type="button" class="btn btn-sm" id="draw-line-btn" onclick="ui.setDrawMode('line')">直线</button>
                                <button type="button" class="btn btn-sm btn-danger" onclick="ui.clearDrawings()">清空</button>
                            </div>
                            <div id="panel-canvas" class="panel-canvas" data-panel-id="${tempId}" style="width: 100%; overflow-x: auto;">
                                <svg id="panel-svg" width="100%" height="44.5" viewBox="0 0 400 44.5" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
                                    <rect x="0" y="0" width="400" height="44.5" fill="#e2e8f0" stroke="#94a3b8" rx="4"/>
                                </svg>
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.addPanel()">保存</button>
                    </div>
                </div>
            </div>
        `);
        
        setTimeout(() => this.initPanelDragDrop(tempId, []), 100);
    }

    addInterfaceByClick(type) {
        const svg = document.getElementById('panel-svg');
        if (!svg) return;
        
        const uSize = parseInt(document.getElementById('panel-usize')?.value || 1);
        const svgHeight = uSize * 44.5;
        
        const svgX = 200;
        const svgY = 22;
        
        this.addInterfaceDirectly(type, svgX, svgY);
    }

    showInterfaceNameDialog(g, type) {
        const currentName = g.getAttribute('data-name') || '';
        const dialogHtml = `
            <div class="modal" style="display: block; position: fixed; z-index: 10000; left: 0; top: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.5);">
                <div class="modal-content" style="margin: 15% auto; padding: 20px; width: 300px; background: white; border-radius: 8px;">
                    <h4 style="margin-bottom: 15px;">接口设置</h4>
                    <div class="form-group">
                        <label>接口名称</label>
                        <input type="text" id="interface-name-input" value="${currentName}" placeholder="请输入接口名称">
                    </div>
                    <div style="display: flex; gap: 10px; margin-top: 15px;">
                        <button class="btn btn-danger" id="delete-interface-btn" style="flex: 1;">删除</button>
                        <button class="btn" id="cancel-interface-btn" style="flex: 1;">取消</button>
                        <button class="btn btn-primary" id="save-interface-btn" style="flex: 1;">保存</button>
                    </div>
                </div>
            </div>
        `;
        
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = dialogHtml;
        document.body.appendChild(tempDiv);
        
        document.getElementById('save-interface-btn').onclick = () => {
            const newName = document.getElementById('interface-name-input').value;
            g.setAttribute('data-name', newName);
            g.innerHTML = newName ? this.getInterfaceSVGWithName(type, newName) : this.getInterfaceSVG(type);
            document.body.removeChild(tempDiv);
        };
        
        document.getElementById('cancel-interface-btn').onclick = () => {
            document.body.removeChild(tempDiv);
        };
        
        document.getElementById('delete-interface-btn').onclick = () => {
            g.remove();
            document.body.removeChild(tempDiv);
        };
    }

    addInterfaceDirectly(type, svgX, svgY, name = '') {
        const svg = document.getElementById('panel-svg');
        if (!svg) return;

        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'panel-interface');
        g.setAttribute('data-type', type);
        g.setAttribute('data-name', name);
        g.setAttribute('transform', `translate(${svgX - 12}, ${svgY - 12})`);
        g.setAttribute('style', 'cursor: move;');

        g.innerHTML = name ? this.getInterfaceSVGWithName(type, name) : this.getInterfaceSVG(type);

        let isDragging = false;
        let startX, startY;
        let hasMoved = false;

        g.addEventListener('mousedown', (e) => {
            isDragging = true;
            hasMoved = false;
            startX = e.clientX;
            startY = e.clientY;
            this.selectedElement = g;
            e.preventDefault();
            e.stopPropagation();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;

            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                hasMoved = true;
            }

            if (hasMoved) {
                const svgRect = svg.getBoundingClientRect();
                const scaleX = 400 / svgRect.width;
                const scaleY = (parseFloat(svg.getAttribute('viewBox').split(' ')[3]) || 44.5) / svgRect.height;
                
                const scaledDx = dx * scaleX;
                const scaledDy = dy * scaleY;

                const currentTransform = g.getAttribute('transform');
                const match = currentTransform.match(/translate\(([^,]+),\s*([^)]+)\)/);

                if (match) {
                    let cx = parseFloat(match[1]);
                    let cy = parseFloat(match[2]);
                    g.setAttribute('transform', `translate(${cx + scaledDx}, ${cy + scaledDy})`);
                }

                startX = e.clientX;
                startY = e.clientY;
            }
        });

        document.addEventListener('mouseup', () => {
            if (isDragging && !hasMoved) {
                const ifaceType = g.getAttribute('data-type');
                this.showInterfaceNameDialog(g, ifaceType);
            }
            isDragging = false;
        });

        svg.appendChild(g);
    }

    handleDragStart(e) {
        const item = e.target.closest('.interface-item');
        if (item) {
            e.dataTransfer.setData('interfaceType', item.dataset.type);
            e.dataTransfer.effectAllowed = 'copy';
        }
    }

    handleDragEnd(e) {
    }

    initPanelDragDrop(panelId, interfaces, drawings = []) {
        const canvas = document.getElementById('panel-canvas');
        if (!canvas) return;

        canvas.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
        });

        canvas.addEventListener('drop', (e) => {
            e.preventDefault();
            const type = e.dataTransfer.getData('interfaceType');
            if (!type) return;

            const rect = canvas.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;

            const svgRect = canvas.querySelector('svg').getBoundingClientRect();
            const svgX = ((x - svgRect.left) / svgRect.width) * 400;
            const svgY = ((y - svgRect.top) / svgRect.height) * (parseInt(document.getElementById('panel-usize')?.value || 1) * 44.5);
            this.addInterfaceDirectly(type, svgX, svgY);
        });

        interfaces.forEach(iface => {
            this.addInterfaceDirectly(iface.type, iface.x, iface.y, iface.name);
        });
        
        drawings.forEach(d => {
            this.addDrawingDirectly(d);
        });

        this.initDrawingMode();
    }
    
    addDrawingDirectly(d) {
        const svg = document.getElementById('panel-svg');
        if (!svg) return;
        
        let el;
        if (d.type === 'rect') {
            el = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            el.setAttribute('x', d.x);
            el.setAttribute('y', d.y);
            el.setAttribute('width', d.width);
            el.setAttribute('height', d.height);
        } else if (d.type === 'circle') {
            el = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
            el.setAttribute('cx', d.cx);
            el.setAttribute('cy', d.cy);
            el.setAttribute('rx', d.rx);
            el.setAttribute('ry', d.ry);
        } else if (d.type === 'line') {
            el = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            el.setAttribute('x1', d.x1);
            el.setAttribute('y1', d.y1);
            el.setAttribute('x2', d.x2);
            el.setAttribute('y2', d.y2);
        }
        
        if (el) {
            el.setAttribute('stroke', d.stroke || '#000000');
            el.setAttribute('stroke-width', d.strokeWidth || '2');
            el.setAttribute('fill', 'none');
            el.setAttribute('class', 'panel-drawing');
            el.setAttribute('style', 'cursor: move;');
            svg.appendChild(el);
        }
    }

    addInterfaceToCanvas(panelId, type, x, y) {
        const svg = document.getElementById('panel-svg');
        if (!svg) return;

        const svgRect = svg.getBoundingClientRect();
        const svgX = ((x - svgRect.left) / svgRect.width) * 400;
        const svgY = ((y - svgRect.top) / svgRect.height) * (parseInt(document.getElementById('panel-usize')?.value || 1) * 44.5);

        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'panel-interface');
        g.setAttribute('data-type', type);
        g.setAttribute('transform', `translate(${svgX - 12}, ${svgY - 12})`);
        g.setAttribute('style', 'cursor: move;');

        g.innerHTML = this.getInterfaceSVG(type);

        g.addEventListener('click', (e) => {
            if (this.wasDragging) return;
            this.showInterfaceNameDialog(g, type);
        });

        let isDragging = false;
        let startX, startY;

        g.addEventListener('mousedown', (e) => {
            isDragging = true;
            this.wasDragging = false;
            startX = e.clientX;
            startY = e.clientY;
            e.preventDefault();
            e.stopPropagation();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;

            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            const currentTransform = g.getAttribute('transform');
            const match = currentTransform.match(/translate\(([^,]+),\s*([^)]+)\)/);

            if (match) {
                let cx = parseFloat(match[1]);
                let cy = parseFloat(match[2]);
                g.setAttribute('transform', `translate(${cx + dx}, ${cy + dy})`);
                startX = e.clientX;
                startY = e.clientY;
            }
        });

        document.addEventListener('mouseup', () => {
            if (isDragging) {
                this.wasDragging = true;
                setTimeout(() => { this.wasDragging = false; }, 100);
            }
            isDragging = false;
        });

        svg.appendChild(g);
    }

    showEditPanelModal(id) {
        const panel = dataManager.getPanel(id);
        if (!panel) return;
        this.currentPanelId = panel.id;
        const interfaces = panel.interfaces || [];
        const drawings = panel.drawings || [];

        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>编辑面板 - ${panel.name}</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <div class="form-group">
                            <label>面板名称 *</label>
                            <input type="text" id="panel-name" value="${panel.name}" placeholder="请输入面板名称">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>规格 (U)</label>
                                <select id="panel-usize" onchange="ui.updatePanelCanvasSize()">
                                    ${[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20].map(u => `<option value="${u}" ${u === panel.uSize ? 'selected' : ''}>${u}U</option>`).join('')}
                                </select>
                            </div>
                            <div class="form-group" style="flex: 1;">
                                <label>备注</label>
                                <input type="text" id="panel-remark" value="${panel.remark || ''}" placeholder="请输入备注">
                            </div>
                        </div>

                        <div class="form-group">
                            <label>接口库</label>
                            <div class="interface-library" style="display: flex; gap: 10px; flex-wrap: wrap;">
                                <div class="interface-item" data-type="网口" onclick="ui.addInterfaceByClick('网口')">
                                    ${this.getInterfaceSVG('网口')}
                                    <div>网口</div>
                                </div>
                                <div class="interface-item" data-type="光口" onclick="ui.addInterfaceByClick('光口')">
                                    ${this.getInterfaceSVG('光口')}
                                    <div>光口</div>
                                </div>
                                <div class="interface-item" data-type="USB" onclick="ui.addInterfaceByClick('USB')">
                                    ${this.getInterfaceSVG('USB')}
                                    <div>USB</div>
                                </div>
                                <div class="interface-item" data-type="串口" onclick="ui.addInterfaceByClick('串口')">
                                    ${this.getInterfaceSVG('串口')}
                                    <div>串口</div>
                                </div>
                                <div class="interface-item" data-type="电源" onclick="ui.addInterfaceByClick('电源')">
                                    ${this.getInterfaceSVG('电源')}
                                    <div>电源</div>
                                </div>
                                <div class="interface-item" data-type="风扇" onclick="ui.addInterfaceByClick('风扇')">
                                    ${this.getInterfaceSVG('风扇')}
                                    <div>风扇</div>
                                </div>
                            </div>
                            <small style="color: var(--c-text-muted);">提示：点击接口添加到画布，单击画布上的接口编辑命名或删除，支持键盘方向键平移</small>
                        </div>

                        <div class="form-group">
                            <label>面板画布</label>
                            <div style="display: flex; gap: 10px; margin-bottom: 10px;">
                                <button type="button" class="btn btn-sm" id="draw-rect-btn" onclick="ui.setDrawMode('rect')">矩形</button>
                                <button type="button" class="btn btn-sm" id="draw-circle-btn" onclick="ui.setDrawMode('circle')">圆形</button>
                                <button type="button" class="btn btn-sm" id="draw-line-btn" onclick="ui.setDrawMode('line')">直线</button>
                                <button type="button" class="btn btn-sm btn-danger" onclick="ui.clearDrawings()">清空</button>
                            </div>
                            <div id="panel-canvas" class="panel-canvas" data-panel-id="${panel.id}" style="width: 100%; overflow-x: auto;">
                                <svg id="panel-svg" width="100%" height="${panel.uSize * 44.5}" viewBox="0 0 400 ${panel.uSize * 44.5}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
                                    <rect x="0" y="0" width="400" height="${panel.uSize * 44.5}" fill="#e2e8f0" stroke="#94a3b8" rx="4"/>
                                </svg>
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.savePanelEditor()">保存</button>
                    </div>
                </div>
            </div>
        `);

        setTimeout(() => this.initPanelDragDrop(panel.id, interfaces, drawings), 100);
        setTimeout(() => this.initDrawingMode(), 100);
    }

    updatePanelCanvasSize() {
        const uSize = parseInt(document.getElementById('panel-usize').value);
        const svg = document.getElementById('panel-svg');
        if (svg) {
            svg.setAttribute('height', uSize * 44.5);
            svg.setAttribute('viewBox', `0 0 400 ${uSize * 44.5}`);
            const rect = svg.querySelector('rect');
            if (rect) {
                rect.setAttribute('height', uSize * 44.5);
                rect.setAttribute('width', 400);
                rect.setAttribute('x', 0);
            }
        }
        this.initDrawingMode();
    }

    initDrawingMode() {
        const svg = document.getElementById('panel-svg');
        if (!svg) return;

        this.drawMode = null;
        this.isDrawing = false;
        this.startX = 0;
        this.startY = 0;
        this.currentShape = null;
        this.selectedElement = null;

        svg.removeEventListener('mousedown', this.svgMouseDown);
        svg.removeEventListener('mousemove', this.svgMouseMove);
        svg.removeEventListener('mouseup', this.svgMouseUp);
        svg.removeEventListener('click', this.svgInterfaceClick);
        document.removeEventListener('keydown', this.handleKeyDown);

        this.svgMouseDown = (e) => this.onMouseDown(e);
        this.svgMouseMove = (e) => this.onMouseMove(e);
        this.svgMouseUp = (e) => this.onMouseUp(e);
        this.svgInterfaceClick = (e) => {
        };
        this.handleKeyDown = (e) => this.onKeyDown(e);

        svg.addEventListener('mousedown', this.svgMouseDown);
        svg.addEventListener('mousemove', this.svgMouseMove);
        svg.addEventListener('mouseup', this.svgMouseUp);
        svg.addEventListener('click', this.svgInterfaceClick);
        document.addEventListener('keydown', this.handleKeyDown);
    }

    setDrawMode(mode) {
        this.drawMode = mode;
        this.selectedElement = null;
        
        document.querySelectorAll('#draw-rect-btn, #draw-circle-btn, #draw-line-btn').forEach(btn => {
            btn.classList.remove('btn-primary');
        });
        
        if (mode === 'rect') {
            document.getElementById('draw-rect-btn')?.classList.add('btn-primary');
        } else if (mode === 'circle') {
            document.getElementById('draw-circle-btn')?.classList.add('btn-primary');
        } else if (mode === 'line') {
            document.getElementById('draw-line-btn')?.classList.add('btn-primary');
        }
    }

    onMouseDown(e) {
        if (!this.drawMode) {
            const target = e.target.closest('.panel-drawing');
            if (target) {
                this.selectedElement = target;
                this.isDraggingDrawing = true;
                this.dragStartX = e.clientX;
                this.dragStartY = e.clientY;
                const transform = target.getAttribute('transform') || 'translate(0, 0)';
                const match = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                if (match) {
                    this.dragStartTransformX = parseFloat(match[1]);
                    this.dragStartTransformY = parseFloat(match[2]);
                }
                e.preventDefault();
                return;
            }
            
            const iface = e.target.closest('.panel-interface');
            if (iface) {
                this.selectedElement = iface;
                this.isDraggingInterface = true;
                this.dragStartX = e.clientX;
                this.dragStartY = e.clientY;
                const transform = iface.getAttribute('transform') || 'translate(0, 0)';
                const match = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                if (match) {
                    this.dragStartTransformX = parseFloat(match[1]);
                    this.dragStartTransformY = parseFloat(match[2]);
                }
                this.dragStarted = false;
                e.preventDefault();
                return;
            }
            return;
        }

        const svg = document.getElementById('panel-svg');
        const rect = svg.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 400;
        const y = ((e.clientY - rect.top) / rect.height) * (parseInt(document.getElementById('panel-usize')?.value || 1) * 44.5);

        this.isDrawing = true;
        this.startX = x;
        this.startY = y;

        if (this.drawMode === 'rect') {
            this.currentShape = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            this.currentShape.setAttribute('x', x);
            this.currentShape.setAttribute('y', y);
            this.currentShape.setAttribute('width', 0);
            this.currentShape.setAttribute('height', 0);
            this.currentShape.setAttribute('stroke', '#000000');
            this.currentShape.setAttribute('stroke-width', '2');
            this.currentShape.setAttribute('fill', 'none');
            this.currentShape.setAttribute('class', 'panel-drawing');
            this.currentShape.setAttribute('style', 'cursor: move;');
        } else if (this.drawMode === 'circle') {
            this.currentShape = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
            this.currentShape.setAttribute('cx', x);
            this.currentShape.setAttribute('cy', y);
            this.currentShape.setAttribute('rx', 0);
            this.currentShape.setAttribute('ry', 0);
            this.currentShape.setAttribute('stroke', '#000000');
            this.currentShape.setAttribute('stroke-width', '2');
            this.currentShape.setAttribute('fill', 'none');
            this.currentShape.setAttribute('class', 'panel-drawing');
            this.currentShape.setAttribute('style', 'cursor: move;');
        } else if (this.drawMode === 'line') {
            this.currentShape = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            this.currentShape.setAttribute('x1', x);
            this.currentShape.setAttribute('y1', y);
            this.currentShape.setAttribute('x2', x);
            this.currentShape.setAttribute('y2', y);
            this.currentShape.setAttribute('stroke', '#000000');
            this.currentShape.setAttribute('stroke-width', '2');
            this.currentShape.setAttribute('class', 'panel-drawing');
            this.currentShape.setAttribute('style', 'cursor: move;');
        }

        svg.appendChild(this.currentShape);
    }

    onMouseMove(e) {
        if (this.isDraggingInterface && this.selectedElement) {
            const dx = e.clientX - this.dragStartX;
            const dy = e.clientY - this.dragStartY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                this.dragStarted = true;
            }
            if (this.dragStarted) {
                const svg = document.getElementById('panel-svg');
                const rect = svg.getBoundingClientRect();
                const scaleX = 400 / rect.width;
                const scaleY = (parseInt(document.getElementById('panel-usize')?.value || 1) * 44.5) / rect.height;
                
                this.selectedElement.setAttribute('transform', `translate(${this.dragStartTransformX + dx * scaleX}, ${this.dragStartTransformY + dy * scaleY})`);
            }
            return;
        }

        if (this.isDraggingDrawing && this.selectedElement) {
            const dx = e.clientX - this.dragStartX;
            const dy = e.clientY - this.dragStartY;
            const svg = document.getElementById('panel-svg');
            const rect = svg.getBoundingClientRect();
            const scaleX = 400 / rect.width;
            const scaleY = (parseInt(document.getElementById('panel-usize')?.value || 1) * 44.5) / rect.height;
            
            this.selectedElement.setAttribute('transform', `translate(${this.dragStartTransformX + dx * scaleX}, ${this.dragStartTransformY + dy * scaleY})`);
            return;
        }

        if (!this.isDrawing || !this.currentShape) return;

        const svg = document.getElementById('panel-svg');
        const rect = svg.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 400;
        const y = ((e.clientY - rect.top) / rect.height) * (parseInt(document.getElementById('panel-usize')?.value || 1) * 44.5);

        if (this.drawMode === 'rect') {
            const width = x - this.startX;
            const height = y - this.startY;
            this.currentShape.setAttribute('x', width > 0 ? this.startX : x);
            this.currentShape.setAttribute('y', height > 0 ? this.startY : y);
            this.currentShape.setAttribute('width', Math.abs(width));
            this.currentShape.setAttribute('height', Math.abs(height));
        } else if (this.drawMode === 'circle') {
            const rx = Math.abs(x - this.startX);
            const ry = Math.abs(y - this.startY);
            this.currentShape.setAttribute('cx', this.startX);
            this.currentShape.setAttribute('cy', this.startY);
            this.currentShape.setAttribute('rx', rx);
            this.currentShape.setAttribute('ry', ry);
        } else if (this.drawMode === 'line') {
            this.currentShape.setAttribute('x2', x);
            this.currentShape.setAttribute('y2', y);
        }
    }

    onMouseUp(e) {
        if (this.isDraggingInterface) {
            this.isDraggingInterface = false;
            if (!this.dragStarted) {
                const iface = this.selectedElement;
                if (iface) {
                    const type = iface.getAttribute('data-type');
                    this.showInterfaceNameDialog(iface, type);
                }
            }
            this.dragStarted = false;
            return;
        }
        
        this.isDraggingDrawing = false;
        this.selectedElement = null;

        if (!this.isDrawing) return;

        this.isDrawing = false;

        if (this.currentShape) {
            const svg = document.getElementById('panel-svg');
            const drawings = svg.querySelectorAll('.panel-drawing');
            
            if (this.drawMode === 'rect') {
                const width = parseFloat(this.currentShape.getAttribute('width'));
                const height = parseFloat(this.currentShape.getAttribute('height'));
                if (width < 5 || height < 5) {
                    this.currentShape.remove();
                }
            } else if (this.drawMode === 'circle') {
                const rx = parseFloat(this.currentShape.getAttribute('rx'));
                const ry = parseFloat(this.currentShape.getAttribute('ry'));
                if (rx < 5 || ry < 5) {
                    this.currentShape.remove();
                }
            } else if (this.drawMode === 'line') {
                const x1 = parseFloat(this.currentShape.getAttribute('x1'));
                const y1 = parseFloat(this.currentShape.getAttribute('y1'));
                const x2 = parseFloat(this.currentShape.getAttribute('x2'));
                const y2 = parseFloat(this.currentShape.getAttribute('y2'));
                const distance = Math.sqrt((x2-x1)**2 + (y2-y1)**2);
                if (distance < 5) {
                    this.currentShape.remove();
                }
            }

            this.currentShape = null;
        }

        this.drawMode = null;
        document.querySelectorAll('#draw-rect-btn, #draw-circle-btn, #draw-line-btn').forEach(btn => {
            btn.classList.remove('btn-primary');
        });
    }

    onKeyDown(e) {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
            return;
        }
        
        const svg = document.getElementById('panel-svg');
        if (!svg) return;
        
        const elements = svg.querySelectorAll('.panel-interface, .panel-drawing');
        
        if (elements.length === 0) return;

        let selected = this.selectedElement;
        
        if (!selected || !svg.contains(selected)) {
            selected = elements[elements.length - 1];
            this.selectedElement = selected;
        }

        if (!selected) return;

        const step = 2;
        const transform = selected.getAttribute('transform') || 'translate(0, 0)';
        const match = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
        
        if (!match) {
            selected.setAttribute('transform', 'translate(0, 0)');
            return;
        }

        let cx = parseFloat(match[1]);
        let cy = parseFloat(match[2]);

        switch(e.key) {
            case 'ArrowUp':
                cy -= step;
                e.preventDefault();
                break;
            case 'ArrowDown':
                cy += step;
                e.preventDefault();
                break;
            case 'ArrowLeft':
                cx -= step;
                e.preventDefault();
                break;
            case 'ArrowRight':
                cx += step;
                e.preventDefault();
                break;
            case 'Delete':
            case 'Backspace':
                selected.remove();
                e.preventDefault();
                return;
        }

        selected.setAttribute('transform', `translate(${cx}, ${cy})`);
    }

    clearDrawings() {
        const svg = document.getElementById('panel-svg');
        if (!svg) return;
        
        const drawings = svg.querySelectorAll('.panel-drawing');
        drawings.forEach(d => d.remove());
    }

    addInterfaceToCanvas(panelId, type, x, y) {
        const svg = document.getElementById('panel-svg');
        if (!svg) return;

        const svgRect = svg.getBoundingClientRect();
        const svgX = ((x - svgRect.left) / svgRect.width) * 400;
        const svgY = ((y - svgRect.top) / svgRect.height) * (parseInt(document.getElementById('panel-usize')?.value || 1) * 44.5);

        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'panel-interface');
        g.setAttribute('data-type', type);
        g.setAttribute('transform', `translate(${svgX - 12}, ${svgY - 12})`);
        g.setAttribute('style', 'cursor: move;');

        g.innerHTML = this.getInterfaceSVG(type);

        g.addEventListener('click', (e) => {
            if (this.wasDragging) return;
            this.showInterfaceNameDialog(g, type);
        });

        let isDragging = false;
        let startX, startY;

        g.addEventListener('mousedown', (e) => {
            isDragging = true;
            this.wasDragging = false;
            startX = e.clientX;
            startY = e.clientY;
            e.preventDefault();
            e.stopPropagation();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;

            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            const currentTransform = g.getAttribute('transform');
            const match = currentTransform.match(/translate\(([^,]+),\s*([^)]+)\)/);

            if (match) {
                let cx = parseFloat(match[1]);
                let cy = parseFloat(match[2]);
                g.setAttribute('transform', `translate(${cx + dx}, ${cy + dy})`);
                startX = e.clientX;
                startY = e.clientY;
            }
        });

        document.addEventListener('mouseup', () => {
            if (isDragging) {
                this.wasDragging = true;
                setTimeout(() => { this.wasDragging = false; }, 100);
            }
            isDragging = false;
        });

        svg.appendChild(g);
    }

    savePanelEditor() {
        const id = this.currentPanelId;
        const name = document.getElementById('panel-name').value.trim();
        const uSize = parseInt(document.getElementById('panel-usize').value);
        const remark = document.getElementById('panel-remark').value.trim();

        if (!name) {
            this.alert('请输入面板名称');
            return;
        }

        const svg = document.getElementById('panel-svg');
        const interfaces = [];
        const drawings = [];

        if (svg) {
            const interfaceElements = svg.querySelectorAll('.panel-interface');
            interfaceElements.forEach(el => {
                const transform = el.getAttribute('transform');
                const match = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                if (match) {
                    interfaces.push({
                        type: el.getAttribute('data-type'),
                        name: el.getAttribute('data-name') || '',
                        x: parseFloat(match[1]) + 12,
                        y: parseFloat(match[2]) + 12
                    });
                }
            });
            
            const drawingElements = svg.querySelectorAll('.panel-drawing');
            drawingElements.forEach(el => {
                const transform = el.getAttribute('transform') || 'translate(0, 0)';
                const transformMatch = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                let x = 0, y = 0;
                if (transformMatch) {
                    x = parseFloat(transformMatch[1]);
                    y = parseFloat(transformMatch[2]);
                }
                
                if (el.tagName === 'rect') {
                    drawings.push({
                        type: 'rect',
                        x: parseFloat(el.getAttribute('x')) + x,
                        y: parseFloat(el.getAttribute('y')) + y,
                        width: parseFloat(el.getAttribute('width')),
                        height: parseFloat(el.getAttribute('height')),
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                } else if (el.tagName === 'ellipse') {
                    drawings.push({
                        type: 'circle',
                        cx: parseFloat(el.getAttribute('cx')) + x,
                        cy: parseFloat(el.getAttribute('cy')) + y,
                        rx: parseFloat(el.getAttribute('rx')),
                        ry: parseFloat(el.getAttribute('ry')),
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                } else if (el.tagName === 'line') {
                    drawings.push({
                        type: 'line',
                        x1: parseFloat(el.getAttribute('x1')) + x,
                        y1: parseFloat(el.getAttribute('y1')) + y,
                        x2: parseFloat(el.getAttribute('x2')) + x,
                        y2: parseFloat(el.getAttribute('y2')) + y,
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                }
            });
        }

        const newSvg = this.createDefaultPanelSvg(uSize, drawings);
        dataManager.updatePanel(id, { name, uSize, remark, svg: newSvg, interfaces, drawings });
        this.closeModal();
        this.renderPanelManagement();
    }

    addPanel() {
        const name = document.getElementById('panel-name').value.trim();
        const uSize = parseInt(document.getElementById('panel-usize').value);
        const remark = document.getElementById('panel-remark').value.trim();
        if (!name) {
            window.alert('请输入面板名称');
            return;
        }
        
        const svg = document.getElementById('panel-svg');
        const interfaces = [];
        const drawings = [];
        
        if (svg) {
            const interfaceElements = svg.querySelectorAll('.panel-interface');
            interfaceElements.forEach(el => {
                const transform = el.getAttribute('transform');
                const match = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                if (match) {
                    interfaces.push({
                        type: el.getAttribute('data-type'),
                        name: el.getAttribute('data-name') || '',
                        x: parseFloat(match[1]) + 12,
                        y: parseFloat(match[2]) + 12
                    });
                }
            });
            
            const drawingElements = svg.querySelectorAll('.panel-drawing');
            drawingElements.forEach(el => {
                const transform = el.getAttribute('transform') || 'translate(0, 0)';
                const transformMatch = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                let x = 0, y = 0;
                if (transformMatch) {
                    x = parseFloat(transformMatch[1]);
                    y = parseFloat(transformMatch[2]);
                }
                
                if (el.tagName === 'rect') {
                    drawings.push({
                        type: 'rect',
                        x: parseFloat(el.getAttribute('x')) + x,
                        y: parseFloat(el.getAttribute('y')) + y,
                        width: parseFloat(el.getAttribute('width')),
                        height: parseFloat(el.getAttribute('height')),
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                } else if (el.tagName === 'ellipse') {
                    drawings.push({
                        type: 'circle',
                        cx: parseFloat(el.getAttribute('cx')) + x,
                        cy: parseFloat(el.getAttribute('cy')) + y,
                        rx: parseFloat(el.getAttribute('rx')),
                        ry: parseFloat(el.getAttribute('ry')),
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                } else if (el.tagName === 'line') {
                    drawings.push({
                        type: 'line',
                        x1: parseFloat(el.getAttribute('x1')) + x,
                        y1: parseFloat(el.getAttribute('y1')) + y,
                        x2: parseFloat(el.getAttribute('x2')) + x,
                        y2: parseFloat(el.getAttribute('y2')) + y,
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                }
            });
        }
        
        const defaultSvg = this.createDefaultPanelSvg(uSize, drawings);
        dataManager.addPanel({ name, uSize, remark, svg: defaultSvg, interfaces, drawings });
        this.closeModal();
        this.renderPanelManagement();
    }

    createDefaultPanelSvg(uSize, drawings = []) {
        const height = uSize * 44.5;
        let drawingsSvg = '';
        drawings.forEach(d => {
            if (d.type === 'rect') {
                drawingsSvg += `<rect x="${d.x}" y="${d.y}" width="${d.width}" height="${d.height}" stroke="${d.stroke}" stroke-width="${d.strokeWidth}" fill="none"/>`;
            } else if (d.type === 'circle') {
                drawingsSvg += `<ellipse cx="${d.cx}" cy="${d.cy}" rx="${d.rx}" ry="${d.ry}" stroke="${d.stroke}" stroke-width="${d.strokeWidth}" fill="none"/>`;
            } else if (d.type === 'line') {
                drawingsSvg += `<line x1="${d.x1}" y1="${d.y1}" x2="${d.x2}" y2="${d.y2}" stroke="${d.stroke}" stroke-width="${d.strokeWidth}"/>`;
            }
        });
        return `<svg width="400" height="${height}" xmlns="http://www.w3.org/2000/svg">
            <rect x="0" y="0" width="400" height="${height}" fill="#e2e8f0" stroke="#94a3b8" rx="4"/>
            ${drawingsSvg}
        </svg>`;
    }

    updatePanel() {
        const id = document.getElementById('panel-id').value;
        const name = document.getElementById('panel-name').value.trim();
        const uSize = parseInt(document.getElementById('panel-usize').value);
        const remark = document.getElementById('panel-remark').value.trim();
        if (!name) {
            window.alert('请输入面板名称');
            return;
        }
        
        const svg = document.getElementById('panel-svg');
        const interfaces = [];
        const drawings = [];
        
        if (svg) {
            const interfaceElements = svg.querySelectorAll('.panel-interface');
            interfaceElements.forEach(el => {
                const transform = el.getAttribute('transform');
                const match = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                if (match) {
                    interfaces.push({
                        type: el.getAttribute('data-type'),
                        name: el.getAttribute('data-name') || '',
                        x: parseFloat(match[1]) + 12,
                        y: parseFloat(match[2]) + 12
                    });
                }
            });
            
            const drawingElements = svg.querySelectorAll('.panel-drawing');
            drawingElements.forEach(el => {
                const transform = el.getAttribute('transform') || 'translate(0, 0)';
                const transformMatch = transform.match(/translate\(([^,]+),\s*([^)]+)\)/);
                let x = 0, y = 0;
                if (transformMatch) {
                    x = parseFloat(transformMatch[1]);
                    y = parseFloat(transformMatch[2]);
                }
                
                if (el.tagName === 'rect') {
                    drawings.push({
                        type: 'rect',
                        x: parseFloat(el.getAttribute('x')) + x,
                        y: parseFloat(el.getAttribute('y')) + y,
                        width: parseFloat(el.getAttribute('width')),
                        height: parseFloat(el.getAttribute('height')),
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                } else if (el.tagName === 'ellipse') {
                    drawings.push({
                        type: 'circle',
                        cx: parseFloat(el.getAttribute('cx')) + x,
                        cy: parseFloat(el.getAttribute('cy')) + y,
                        rx: parseFloat(el.getAttribute('rx')),
                        ry: parseFloat(el.getAttribute('ry')),
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                } else if (el.tagName === 'line') {
                    drawings.push({
                        type: 'line',
                        x1: parseFloat(el.getAttribute('x1')) + x,
                        y1: parseFloat(el.getAttribute('y1')) + y,
                        x2: parseFloat(el.getAttribute('x2')) + x,
                        y2: parseFloat(el.getAttribute('y2')) + y,
                        stroke: el.getAttribute('stroke'),
                        strokeWidth: el.getAttribute('stroke-width')
                    });
                }
            });
        }
        
        dataManager.updatePanel(id, { name, uSize, remark, interfaces, drawings });
        this.closeModal();
        this.renderPanelManagement();
    }

    deletePanel(id) {
        this.confirm('确定要删除此面板吗？', () => {
            dataManager.deletePanel(id);
            this.renderPanelManagement();
        });
    }

    exportPanels() {
        const panels = dataManager.getPanels();
        if (panels.length === 0) {
            this.alert('没有可备份的面板数据');
            return;
        }
        
        const exportData = {
            version: '1.0',
            exportTime: new Date().toISOString(),
            panels: panels
        };
        
        try {
            const jsonStr = JSON.stringify(exportData);
            const encrypted = this.encryptData(jsonStr);
            const blob = new Blob([encrypted], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `面板备份_${new Date().toISOString().slice(0, 10)}.modb`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(url);
        } catch (e) {
            console.error('导出失败:', e);
            this.alert('导出失败，请重试');
        }
    }

    importPanels() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.modb';
        input.onchange = (e) => {
            const file = e.target.files[0];
            if (!file) return;
            
            const reader = new FileReader();
            reader.onload = (event) => {
                try {
                    const encrypted = event.target.result;
                    const jsonStr = this.decryptData(encrypted);
                    const data = JSON.parse(jsonStr);
                    
                    if (!data.version || !data.panels || !Array.isArray(data.panels)) {
                        this.alert('文件格式无效');
                        return;
                    }
                    
                    let importCount = 0;
                    data.panels.forEach(panel => {
                        if (panel.name && panel.uSize) {
                            dataManager.addPanel({
                                name: panel.name,
                                uSize: panel.uSize,
                                remark: panel.remark || '',
                                svg: panel.svg || '',
                                interfaces: panel.interfaces || [],
                                drawings: panel.drawings || []
                            });
                            importCount++;
                        }
                    });
                    
                    this.alert(`成功导入 ${importCount} 个面板`);
                    this.renderPanelManagement();
                } catch (err) {
                    this.alert('文件解密失败，请确认是有效的备份文件');
                }
            };
            reader.readAsText(file);
        };
        input.click();
    }

    encryptData(data) {
        const key = 'room rack device panel connection v1';
        let result = '';
        for (let i = 0; i < data.length; i++) {
            const charCode = data.charCodeAt(i) ^ key.charCodeAt(i % key.length);
            if (charCode > 255) {
                result += String.fromCodePoint(charCode);
            } else {
                result += String.fromCharCode(charCode);
            }
        }
        return btoa(encodeURIComponent(result));
    }

    decryptData(data) {
        try {
            const key = 'room rack device panel connection v1';
            const decoded = decodeURIComponent(atob(data));
            let result = '';
            for (let i = 0; i < decoded.length; i++) {
                const charCode = decoded.charCodeAt(i) ^ key.charCodeAt(i % key.length);
                result += String.fromCharCode(charCode);
            }
            return result;
        } catch (e) {
            throw new Error('Decryption failed');
        }
    }

    renderConnectionManagement() {
        const connections = this.selectedRoomId ? dataManager.getConnections(this.selectedRoomId) : dataManager.getConnections();
        const content = document.getElementById('content-area');
        content.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>接线管理</h3>
                    <div style="display: flex; gap: 10px;">
                        <button class="btn" onclick="ui.exportConnections()">导出CSV</button>
                        <button class="btn btn-primary" onclick="ui.showAddConnectionModal()">添加连线</button>
                    </div>
                </div>
                ${connections.length === 0 ? `
                    <div class="empty-state">
                        <h4>暂无连线数据</h4>
                        <p>${this.selectedRoomId ? '该机房暂无连线' : '点击"添加连线"按钮创建第一条连线'}</p>
                    </div>
                ` : `
                    <table>
                        <thead>
                            <tr>
                                <th>本端</th>
                                <th>对端</th>
                                <th>类型</th>
                                <th>操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${connections.map(conn => {
                                const localRoom = dataManager.getRoom(conn.localRoomId);
                                const localRack = dataManager.getRack(conn.localRackId);
                                const localDevice = dataManager.getDevice(conn.localDeviceId);
                                const remoteRoom = dataManager.getRoom(conn.remoteRoomId);
                                const remoteRack = dataManager.getRack(conn.remoteRackId);
                                const remoteDevice = dataManager.getDevice(conn.remoteDeviceId);
                                const localURange = localDevice && localDevice.uStart ? `(U${localDevice.uStart}${localDevice.uEnd ? '-U'+localDevice.uEnd : ''})` : '';
                                const remoteURange = remoteDevice && remoteDevice.uStart ? `(U${remoteDevice.uStart}${remoteDevice.uEnd ? '-U'+remoteDevice.uEnd : ''})` : '';
                                return `
                                    <tr>
                                        <td>
                                            ${localRoom ? localRoom.name : ''}-${localRack ? localRack.code : ''}-${localDevice ? localDevice.name : ''}${localURange}-${conn.localInterface}
                                        </td>
                                        <td>
                                            ${remoteRoom ? remoteRoom.name : ''}-${remoteRack ? remoteRack.code : ''}-${remoteDevice ? remoteDevice.name : ''}${remoteURange}-${conn.remoteInterface}
                                        </td>
                                        <td>${conn.type}</td>
                                        <td>
                                            <div class="action-buttons">
                                                <button class="btn btn-sm btn-primary" onclick="ui.showEditConnectionModal('${conn.id}')">编辑</button>
                                                <button class="btn btn-sm btn-danger" onclick="ui.deleteConnection('${conn.id}')">删除</button>
                                            </div>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                `}
            </div>
        `;
    }

    showAddConnectionModal() {
        const rooms = dataManager.getRooms();
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>添加连线</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <h4 style="margin-bottom: 10px; color: var(--c-text);">本端</h4>
                        <div class="form-group">
                            <label>机房</label>
                            <select id="conn-local-room" onchange="ui.updateConnRackSelect('local')">
                                <option value="">请选择</option>
                                ${rooms.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>机柜</label>
                            <select id="conn-local-rack" onchange="ui.updateConnDeviceSelect('local')">
                                <option value="">请先选择机房</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>设备</label>
                            <select id="conn-local-device" onchange="ui.updateConnInterfaceSelect('local')">
                                <option value="">请先选择机柜</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>接口</label>
                            <select id="conn-local-interface">
                                <option value="">请先选择设备</option>
                            </select>
                        </div>

                        <h4 style="margin: 20px 0 10px; color: var(--c-text);">对端</h4>
                        <div class="form-group">
                            <label>机房</label>
                            <select id="conn-remote-room" onchange="ui.updateConnRackSelect('remote')">
                                <option value="">请选择</option>
                                ${rooms.map(r => `<option value="${r.id}">${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>机柜</label>
                            <select id="conn-remote-rack" onchange="ui.updateConnDeviceSelect('remote')">
                                <option value="">请先选择机房</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>设备</label>
                            <select id="conn-remote-device" onchange="ui.updateConnInterfaceSelect('remote')">
                                <option value="">请先选择机柜</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>接口</label>
                            <select id="conn-remote-interface">
                                <option value="">请先选择设备</option>
                            </select>
                        </div>

                        <div class="form-group">
                            <label>连线类型</label>
                            <select id="conn-type">
                                <option value="网线">网线</option>
                                <option value="光纤">光纤</option>
                            </select>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.addConnection()">保存</button>
                    </div>
                </div>
            </div>
        `);
    }

    updateConnRackSelect(side) {
        const roomId = document.getElementById(`conn-${side}-room`).value;
        const select = document.getElementById(`conn-${side}-rack`);
        if (!roomId) {
            select.innerHTML = '<option value="">请先选择机房</option>';
            return;
        }
        const racks = dataManager.getRacks(roomId);
        select.innerHTML = '<option value="">请选择机柜</option>';
        racks.forEach(r => {
            select.innerHTML += `<option value="${r.id}">${r.code}</option>`;
        });
    }

    updateConnDeviceSelect(side) {
        const rackId = document.getElementById(`conn-${side}-rack`).value;
        const select = document.getElementById(`conn-${side}-device`);
        const interfaceSelect = document.getElementById(`conn-${side}-interface`);
        if (!rackId) {
            select.innerHTML = '<option value="">请先选择机柜</option>';
            if (interfaceSelect) {
                interfaceSelect.innerHTML = '<option value="">请先选择设备</option>';
            }
            return;
        }
        const rack = dataManager.getRack(rackId);
        const devices = dataManager.getDevices(rack ? rack.roomId : null, rackId);
        select.innerHTML = '<option value="">请选择设备</option>';
        devices.forEach(d => {
            const uRange = d.uStart && d.uEnd ? `(U${d.uStart}-U${d.uEnd})` : '';
            select.innerHTML += `<option value="${d.id}">${d.name} ${uRange}</option>`;
        });
        
        if (interfaceSelect) {
            interfaceSelect.innerHTML = '<option value="">请先选择设备</option>';
        }
    }

    updateConnInterfaceSelect(side) {
        const deviceId = document.getElementById(`conn-${side}-device`).value;
        const select = document.getElementById(`conn-${side}-interface`);
        if (!deviceId) {
            select.innerHTML = '<option value="">请选择接口</option>';
            return;
        }
        
        const panels = dataManager.getPanels();
        const device = dataManager.getDevice(deviceId);
        const allConnections = dataManager.getConnections();
        
        const usedInterfaces = new Map();
        const excludeId = this.currentEditingConnectionId;
        allConnections.forEach(conn => {
            if (excludeId && String(conn.id) === String(excludeId)) return;
            if (conn.localDeviceId === deviceId) {
                usedInterfaces.set(conn.localInterface, true);
            }
            if (conn.remoteDeviceId === deviceId) {
                usedInterfaces.set(conn.remoteInterface, true);
            }
        });
        
        select.innerHTML = '<option value="">请选择接口</option>';
        
        if (device && device.panelId) {
            const panel = panels.find(p => p.id === device.panelId);
            if (panel && panel.interfaces) {
                const sortedInterfaces = [...panel.interfaces]
                    .filter(iface => iface.name)
                    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
                
                sortedInterfaces.forEach(iface => {
                    const isUsed = usedInterfaces.has(iface.name);
                    select.innerHTML += `<option value="${iface.name}">${iface.name}${isUsed ? ' (已使用)' : ''}</option>`;
                });
            }
        }
    }

    showEditConnectionModal(id) {
        const conn = dataManager.getConnection(id);
        const rooms = dataManager.getRooms();
        if (!conn) return;
        this.currentEditingConnectionId = id;
        this.showModal(`
            <div class="modal">
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>编辑连线</h3>
                        <span class="modal-close" onclick="ui.closeModal()">&times;</span>
                    </div>
                    <div class="modal-body">
                        <input type="hidden" id="conn-id" value="${conn.id}">
                        <h4 style="margin-bottom: 10px; color: var(--c-text);">本端</h4>
                        <div class="form-group">
                            <label>机房</label>
                            <select id="conn-local-room" onchange="ui.updateConnRackSelect('local')">
                                <option value="">请选择</option>
                                ${rooms.map(r => `<option value="${r.id}" ${r.id === conn.localRoomId ? 'selected' : ''}>${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>机柜</label>
                            <select id="conn-local-rack" onchange="ui.updateConnDeviceSelect('local')">
                                <option value="">请先选择机房</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>设备</label>
                            <select id="conn-local-device" onchange="ui.updateConnInterfaceSelect('local')">
                                <option value="">请先选择机柜</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>接口</label>
                            <select id="conn-local-interface">
                                <option value="">请先选择设备</option>
                            </select>
                        </div>

                        <h4 style="margin: 20px 0 10px; color: var(--c-text);">对端</h4>
                        <div class="form-group">
                            <label>机房</label>
                            <select id="conn-remote-room" onchange="ui.updateConnRackSelect('remote')">
                                <option value="">请选择</option>
                                ${rooms.map(r => `<option value="${r.id}" ${r.id === conn.remoteRoomId ? 'selected' : ''}>${r.name}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group">
                            <label>机柜</label>
                            <select id="conn-remote-rack" onchange="ui.updateConnDeviceSelect('remote')">
                                <option value="">请先选择机房</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>设备</label>
                            <select id="conn-remote-device" onchange="ui.updateConnInterfaceSelect('remote')">
                                <option value="">请先选择机柜</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>接口</label>
                            <select id="conn-remote-interface">
                                <option value="">请先选择设备</option>
                            </select>
                        </div>

                        <div class="form-group">
                            <label>连线类型</label>
                            <select id="conn-type">
                                <option value="网线" ${conn.type === '网线' ? 'selected' : ''}>网线</option>
                                <option value="光纤" ${conn.type === '光纤' ? 'selected' : ''}>光纤</option>
                            </select>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn" onclick="ui.closeModal()">取消</button>
                        <button class="btn btn-primary" onclick="ui.updateConnection()">保存</button>
                    </div>
                </div>
            </div>
        `);
        setTimeout(() => {
            this.updateConnRackSelect('local');
            this.updateConnRackSelect('remote');
            setTimeout(() => {
                document.getElementById('conn-local-rack').value = conn.localRackId;
                document.getElementById('conn-remote-rack').value = conn.remoteRackId;
                this.updateConnDeviceSelect('local');
                this.updateConnDeviceSelect('remote');
                setTimeout(() => {
                    document.getElementById('conn-local-device').value = conn.localDeviceId;
                    document.getElementById('conn-remote-device').value = conn.remoteDeviceId;
                    this.updateConnInterfaceSelect('local');
                    this.updateConnInterfaceSelect('remote');
                    setTimeout(() => {
                        document.getElementById('conn-local-interface').value = conn.localInterface;
                        document.getElementById('conn-remote-interface').value = conn.remoteInterface;
                    }, 50);
                }, 50);
            }, 50);
        }, 50);
    }

    addConnection() {
        const localRoomId = document.getElementById('conn-local-room').value;
        const localRackId = document.getElementById('conn-local-rack').value;
        const localDeviceId = document.getElementById('conn-local-device').value;
        const localInterface = document.getElementById('conn-local-interface').value.trim();
        const remoteRoomId = document.getElementById('conn-remote-room').value;
        const remoteRackId = document.getElementById('conn-remote-rack').value;
        const remoteDeviceId = document.getElementById('conn-remote-device').value;
        const remoteInterface = document.getElementById('conn-remote-interface').value.trim();
        const type = document.getElementById('conn-type').value;
        if (!localRoomId || !localRackId || !localDeviceId || !localInterface ||
            !remoteRoomId || !remoteRackId || !remoteDeviceId || !remoteInterface) {
            this.alert('请填写完整信息');
            return;
        }
        if (!dataManager.checkConnectionUnique(localRoomId, localRackId, localDeviceId, localInterface, remoteRoomId, remoteRackId, remoteDeviceId, remoteInterface)) {
            this.alert('该接口已被占用，请检查');
            return;
        }
        dataManager.addConnection({ localRoomId, localRackId, localDeviceId, localInterface, remoteRoomId, remoteRackId, remoteDeviceId, remoteInterface, type });
        this.closeModal();
        this.renderConnectionManagement();
    }

    updateConnection() {
        const id = document.getElementById('conn-id').value;
        const localRoomId = document.getElementById('conn-local-room').value;
        const localRackId = document.getElementById('conn-local-rack').value;
        const localDeviceId = document.getElementById('conn-local-device').value;
        const localInterface = document.getElementById('conn-local-interface').value.trim();
        const remoteRoomId = document.getElementById('conn-remote-room').value;
        const remoteRackId = document.getElementById('conn-remote-rack').value;
        const remoteDeviceId = document.getElementById('conn-remote-device').value;
        const remoteInterface = document.getElementById('conn-remote-interface').value.trim();
        const type = document.getElementById('conn-type').value;
        if (!localRoomId || !localRackId || !localDeviceId || !localInterface ||
            !remoteRoomId || !remoteRackId || !remoteDeviceId || !remoteInterface) {
            this.alert('请填写完整信息');
            return;
        }
        dataManager.updateConnection(id, { localRoomId, localRackId, localDeviceId, localInterface, remoteRoomId, remoteRackId, remoteDeviceId, remoteInterface, type });
        this.closeModal();
        this.renderConnectionManagement();
    }

    deleteConnection(id) {
        this.confirm('确定要删除此连线吗？', () => {
            dataManager.deleteConnection(id);
            this.renderConnectionManagement();
        });
    }

    exportConnections() {
        const connections = this.selectedRoomId ? dataManager.getConnections(this.selectedRoomId) : dataManager.getConnections();
        
        let csvContent = '\uFEFF本端机房,本端机柜,本端设备,本端U位,本端接口,对端机房,对端机柜,对端设备,对端U位,对端接口,类型\n';
        
        connections.forEach(conn => {
            const localRoom = dataManager.getRoom(conn.localRoomId);
            const localRack = dataManager.getRack(conn.localRackId);
            const localDevice = dataManager.getDevice(conn.localDeviceId);
            const remoteRoom = dataManager.getRoom(conn.remoteRoomId);
            const remoteRack = dataManager.getRack(conn.remoteRackId);
            const remoteDevice = dataManager.getDevice(conn.remoteDeviceId);
            
            const localU = localDevice && localDevice.uStart ? `U${localDevice.uStart}${localDevice.uEnd ? '-U'+localDevice.uEnd : ''}` : '';
            const remoteU = remoteDevice && remoteDevice.uStart ? `U${remoteDevice.uStart}${remoteDevice.uEnd ? '-U'+remoteDevice.uEnd : ''}` : '';
            
            const row = [
                localRoom ? localRoom.name : '',
                localRack ? localRack.code : '',
                localDevice ? localDevice.name : '',
                localU,
                conn.localInterface,
                remoteRoom ? remoteRoom.name : '',
                remoteRack ? remoteRack.code : '',
                remoteDevice ? remoteDevice.name : '',
                remoteU,
                conn.remoteInterface,
                conn.type
            ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
            
            csvContent += row + '\n';
        });
        
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `接线管理_${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
    }

    renderReport() {
        const rooms = dataManager.getRooms();
        const racks = dataManager.getRacks();
        const devices = dataManager.getDevices();
        const connections = dataManager.getConnections();
        const panels = dataManager.getPanels();

        const content = document.getElementById('content-area');
        content.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>专题报告</h3>
                </div>
                <div class="report-grid">
                    <div class="report-item">
                        <div class="report-icon" style="background: var(--c-primary);">🏢</div>
                        <div class="report-info">
                            <div class="report-value">${rooms.length}</div>
                            <div class="report-label">机房数量</div>
                        </div>
                    </div>
                    <div class="report-item">
                        <div class="report-icon" style="background: var(--c-success);">🗄️</div>
                        <div class="report-info">
                            <div class="report-value">${racks.length}</div>
                            <div class="report-label">机柜数量</div>
                        </div>
                    </div>
                    <div class="report-item">
                        <div class="report-icon" style="background: var(--c-danger);">💻</div>
                        <div class="report-info">
                            <div class="report-value">${devices.length}</div>
                            <div class="report-label">设备数量</div>
                        </div>
                    </div>
                    <div class="report-item">
                        <div class="report-icon" style="background: #722ed1;">🔗</div>
                        <div class="report-info">
                            <div class="report-value">${connections.length}</div>
                            <div class="report-label">连线数量</div>
                        </div>
                    </div>
                    <div class="report-item">
                        <div class="report-icon" style="background: var(--c-warning);">📋</div>
                        <div class="report-info">
                            <div class="report-value">${panels.length}</div>
                            <div class="report-label">面板数量</div>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }
}

const ui = new UI();

// 必须挂到 window：touch.js 用 window.ui 取当前相机，
// 顶层 const 不会成为 window 属性，否则移动端 3D 手势全部失效
window.ui = ui;
