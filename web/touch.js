/**
 * touch.js —— 移动端（触摸设备）适配层
 *
 * 只在触摸设备上生效，桌面端完全不受影响。
 *
 *  1. 3D 场景（#canvas-container）
 *       - 单指拖动 = 旋转视角（等价鼠标左键拖动）
 *       - 双指拖动 = 平移视角（等价鼠标右键拖动）
 *       - 双指捏合 = 推拉镜头（等价滚轮缩放）
 *       - 拖动结束后的那次 click 会被抑制，避免误触选中设备
 *
 *  2. 面板设计器 / 面板详情（SVG 区域）
 *       ui.js 的拖拽逻辑全部基于 mouse 事件，这里在手指真正移动后
 *       合成 mousedown / mousemove / mouseup，从而复用同一套代码，
 *       无需改动 ui.js。轻点不做任何合成，原生 click 照常工作。
 */
(function () {
    'use strict';

    const isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    if (!isTouch) return;

    document.documentElement.classList.add('touch-device');

    const DRAG_SLOP = 6;        // 超过这个位移才认定为"拖动"而不是"轻点"
    const ROTATE_SPEED = 0.01;  // 与 ui.js 鼠标拖动保持一致
    const PAN_SPEED = 0.1;      // 与 ui.js 右键拖动保持一致
    const CLICK_SUPPRESS_MS = 350;

    let suppressClickUntil = 0;

    // ------------------------------------------------------------ 3D 视角

    const g3d = { active: false, lastX: 0, lastY: 0, pinch: 0, moved: 0 };

    function inCanvas(target) {
        return !!(target && target.closest && target.closest('#canvas-container'));
    }

    function activeUI() {
        const u = window.ui;
        return (u && u.camera && u.cameraTarget) ? u : null;
    }

    function orbit(u, dx, dy) {
        const spherical = new THREE.Spherical();
        spherical.setFromVector3(u.camera.position.clone().sub(u.cameraTarget));
        spherical.theta -= dx * ROTATE_SPEED;
        spherical.phi -= dy * ROTATE_SPEED;
        spherical.phi = Math.max(0.1, Math.min(Math.PI - 0.1, spherical.phi));
        u.camera.position.copy(new THREE.Vector3().setFromSpherical(spherical).add(u.cameraTarget));
        u.camera.lookAt(u.cameraTarget);
    }

    function pan(u, dx, dy) {
        const right = new THREE.Vector3();
        u.camera.getWorldDirection(right);
        right.cross(new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(-dx * PAN_SPEED);
        const up = new THREE.Vector3(0, 1, 0).multiplyScalar(dy * PAN_SPEED);
        u.camera.position.add(right).add(up);
        u.cameraTarget.add(right).add(up);
    }

    function zoom(u, factor) {
        const dir = u.camera.position.clone().sub(u.cameraTarget);
        const dist = dir.length();
        const next = Math.max(1.5, Math.min(dist * factor, 500));
        u.camera.position.copy(u.cameraTarget.clone().add(dir.normalize().multiplyScalar(next)));
    }

    // ------------------------------------------------------------ SVG 拖拽合成

    const drag = { active: false, started: false, target: null, startX: 0, startY: 0, lastX: 0, lastY: 0 };

    function isSvgZone(target) {
        if (!target || typeof target.closest !== 'function') return false;
        if (target.ownerSVGElement) return true;                 // SVG 子元素
        if (target.tagName && target.tagName.toLowerCase() === 'svg') return true;
        return !!target.closest('.panel-canvas, .panel-editor, #panel-detail');
    }

    function dispatchMouse(target, type, x, y) {
        if (!target || typeof target.dispatchEvent !== 'function') return;
        target.dispatchEvent(new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            screenX: x,
            screenY: y,
            button: 0,
            buttons: type === 'mouseup' ? 0 : 1
        }));
    }

    function endSvgDrag(clientX, clientY) {
        if (!drag.active) return;
        if (drag.started) {
            dispatchMouse(drag.target, 'mouseup', clientX, clientY);
            suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
        }
        drag.active = false;
        drag.started = false;
        drag.target = null;
    }

    // ------------------------------------------------------------ 事件绑定

    document.addEventListener('touchstart', function (e) {
        if (e.touches.length >= 2 && (g3d.active || inCanvas(e.target))) {
            const a = e.touches[0], b = e.touches[1];
            g3d.active = true;
            g3d.moved = 999;
            g3d.lastX = (a.clientX + b.clientX) / 2;
            g3d.lastY = (a.clientY + b.clientY) / 2;
            g3d.pinch = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
            return;
        }
        if (e.touches.length === 1 && inCanvas(e.target)) {
            g3d.active = true;
            g3d.moved = 0;
            g3d.pinch = 0;
            g3d.lastX = e.touches[0].clientX;
            g3d.lastY = e.touches[0].clientY;
            return;
        }
        if (e.touches.length === 1 && isSvgZone(e.target)) {
            drag.active = true;
            drag.started = false;
            drag.target = e.target;
            drag.startX = drag.lastX = e.touches[0].clientX;
            drag.startY = drag.lastY = e.touches[0].clientY;
        }
    }, { passive: true, capture: true });

    document.addEventListener('touchmove', function (e) {
        if (g3d.active) {
            const u = activeUI();
            if (!u) return;
            e.preventDefault();
            if (e.touches.length >= 2) {
                const a = e.touches[0], b = e.touches[1];
                const mx = (a.clientX + b.clientX) / 2;
                const my = (a.clientY + b.clientY) / 2;
                const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
                pan(u, mx - g3d.lastX, my - g3d.lastY);
                if (g3d.pinch > 8 && d > 8) zoom(u, g3d.pinch / d);
                g3d.lastX = mx;
                g3d.lastY = my;
                g3d.pinch = d;
            } else {
                const t = e.touches[0];
                const dx = t.clientX - g3d.lastX;
                const dy = t.clientY - g3d.lastY;
                g3d.moved += Math.abs(dx) + Math.abs(dy);
                orbit(u, dx, dy);
                g3d.lastX = t.clientX;
                g3d.lastY = t.clientY;
            }
            if (g3d.moved > DRAG_SLOP * 2) suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
            return;
        }

        if (drag.active) {
            const t = e.touches[0];
            drag.lastX = t.clientX;
            drag.lastY = t.clientY;
            if (!drag.started) {
                if (Math.hypot(t.clientX - drag.startX, t.clientY - drag.startY) < DRAG_SLOP) return;
                drag.started = true;
                // 用起始点补发 mousedown，让 ui.js 里的 delta 计算保持正确
                dispatchMouse(drag.target, 'mousedown', drag.startX, drag.startY);
            }
            e.preventDefault();   // 拖动期间阻止页面滚动
            dispatchMouse(drag.target, 'mousemove', t.clientX, t.clientY);
        }
    }, { passive: false, capture: true });

    document.addEventListener('touchend', function (e) {
        if (g3d.active) {
            if (e.touches.length === 0) {
                g3d.active = false;
                g3d.pinch = 0;
            } else if (e.touches.length === 1) {
                // 双指松开一根：接着用剩下那根继续旋转
                g3d.pinch = 0;
                g3d.lastX = e.touches[0].clientX;
                g3d.lastY = e.touches[0].clientY;
            }
            return;
        }
        const t = (e.changedTouches && e.changedTouches[0]) || { clientX: drag.lastX, clientY: drag.lastY };
        endSvgDrag(t.clientX, t.clientY);
    }, { passive: true, capture: true });

    document.addEventListener('touchcancel', function () {
        g3d.active = false;
        g3d.pinch = 0;
        endSvgDrag(drag.lastX, drag.lastY);
    }, { passive: true, capture: true });

    // 拖动结束后抑制随之而来的 click（避免旋转视角时误选设备、拖完接口误弹命名框）
    document.addEventListener('click', function (e) {
        if (Date.now() < suppressClickUntil) {
            e.stopPropagation();
            e.preventDefault();
        }
    }, true);

    // 阻止在 3D 视图上双指缩放整个页面
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (name) {
        document.addEventListener(name, function (e) {
            if (inCanvas(e.target)) e.preventDefault();
        }, { passive: false });
    });
})();
