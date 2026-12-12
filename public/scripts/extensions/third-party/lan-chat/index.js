import { mountSync } from './sync.mjs';
import { disclosure, drawer, menuButton } from './native-ui.mjs';

jQuery(() => {
    const view = drawer(document.querySelector('#extensions_settings'), '同步');
    view.content.classList.add('st-chat-relay');

    const context = () => SillyTavern.getContext();
    async function api(op, args = {}) {
        const res = await fetch('/api/plugins/lan-chat/action', {
            method: 'POST', headers: context().getRequestHeaders(), body: JSON.stringify({ ...args, op }),
        });
        if (!res.headers.get('content-type')?.includes('json')) throw Error('服务端还没启动，重启酒馆试试');
        const result = await res.json();
        if (!res.ok) throw Error(result.error || '连接失败');
        return result;
    }

    const state = { devices: [], addresses: [] };
    let selected = localStorage.getItem('tp-peer') || null;
    let busy = false;

    // 设备备注存在本机浏览器里，改了立刻生效，不用碰服务端
    const loadNotes = () => {
        try { return JSON.parse(localStorage.getItem('tp-device-notes') || '{}'); } catch { return {}; }
    };
    let notes = loadNotes();
    const saveNotes = next => {
        notes = next;
        localStorage.setItem('tp-device-notes', JSON.stringify(next));
    };
    const nameOf = device => notes[device.id] || device.name || '';

    const peer = () => state.devices.find(d => d.id === selected) || null;
    const peerLabel = () => {
        const p = peer();
        if (!p) return '';
        const name = nameOf(p);
        return name ? `${name} · ${p.ip}:${p.port}` : `${p.ip}:${p.port}`;
    };

    /* ---------------- 设备 ---------------- */
    const deviceView = disclosure(view.content, '设备', true);
    const deviceStatus = document.createElement('p');
    deviceStatus.setAttribute('role', 'status');
    const deviceBody = document.createElement('div');
    deviceBody.className = 'flex-container flexFlowColumn';
    deviceView.content.append(deviceStatus, deviceBody);

    /* ---------------- 内容 ---------------- */
    mountSync(view, api, {
        getPeer: () => peer() ? { id: selected, label: peerLabel() } : null,
    });

    function action(parent, title, run) {
        const button = menuButton(title);
        parent.append(button);
        button.onclick = async () => {
            if (busy) return;
            busy = true; button.disabled = true;
            try {
                const result = await run();
                if (result?.message) deviceStatus.textContent = result.message;
            } catch (error) { deviceStatus.textContent = error.message; }
            finally { busy = false; button.disabled = false; }
        };
    }
    function field(parent, title, tag) {
        const row = document.createElement('label');
        const el = document.createElement(tag);
        row.className = 'flex-container flexFlowColumn';
        if (tag === 'input') el.className = 'text_pole';
        row.append(title, el);
        parent.append(row);
        return el;
    }

    function renderDevices() {
        deviceBody.replaceChildren();
        if (!state.devices.length) {
            deviceStatus.textContent = '还没有配对设备。两台都装好插件、都重启过一次之后，按下面任一方式配对。';
            pairing(deviceBody);
            return;
        }
        deviceStatus.textContent = '已配对 ' + state.devices.length + ' 台设备。';
        const row = document.createElement('label');
        row.className = 'flex-container flexFlowColumn';
        const select = document.createElement('select');
        select.className = 'text_pole';
        state.devices.forEach(d => {
            const name = nameOf(d);
            select.add(new Option(name ? `${name} · ${d.ip}:${d.port}` : `${d.ip}:${d.port}`, d.id));
        });
        if (!peer()) selected = state.devices[0].id;
        select.value = selected;
        select.onchange = () => {
            selected = select.value;
            localStorage.setItem('tp-peer', selected);
            document.dispatchEvent(new CustomEvent('tp-device-change'));
        };
        row.append('当前设备', select);
        deviceBody.append(row);

        const more = disclosure(deviceBody, '配对新的设备');
        pairing(more.content);

        action(deviceBody, '改备注', async () => {
            const current = peer();
            if (!current) throw Error('先选一台设备');
            const name = prompt('给这台设备起个名字（留空则清除）', nameOf(current));
            if (name === null) return;
            saveNotes({ ...notes, [current.id]: name.trim().slice(0, 40) });
            renderDevices();
            document.dispatchEvent(new CustomEvent('tp-device-change'));
            return { message: name.trim() ? '备注已改为「' + name.trim() + '」' : '已清除备注' };
        });
        action(deviceBody, '解除当前设备', async () => {
            if (!confirm('解除与当前设备的配对？')) return;
            await api('forget', { peer: selected });
            localStorage.removeItem('tp-peer');
            selected = null;
            await refresh();
        });
    }

    function pairing(parent) {
        const pinBox = document.createElement('div');
        parent.append(pinBox);
        action(parent, '这台允许配对（显示 6 位数字）', async () => {
            const result = await api('pin-start');
            pinBox.innerHTML = `<div class="tp-pin">${String(result.code).replace(/(\d{3})(\d{3})/, '$1 $2')}</div>`
                + '<div class="tp-hint">在另一台设备上点「发现设备」选中这台，输入这 6 个数字；两分钟内有效。</div>';
            return { message: '已开启配对，两分钟内有效。' };
        });

        const list = document.createElement('div');
        list.className = 'flex-container flexFlowColumn';
        parent.append(list);
        action(parent, '发现设备', async () => {
            list.replaceChildren();
            const rows = await api('discover');
            if (!rows.length) {
                list.append(Object.assign(document.createElement('p'), {
                    textContent: '附近没有发现开着配对的酒馆。确认两台在同一个 WiFi，且对方点了「允许配对」。',
                }));
                return;
            }
            for (const address of rows) {
                const btn = menuButton(address + '  配对');
                btn.onclick = async () => {
                    const code = prompt('输入对方屏幕上显示的 6 位数字');
                    if (!code) return;
                    const [ip, port = '47321'] = address.split(':');
                    try {
                        await api('pin-pair', { ip, port: Number(port), code: code.trim() });
                        await refresh();
                    } catch (error) { deviceStatus.textContent = error.message; }
                };
                list.append(btn);
            }
            return { message: '发现 ' + rows.length + ' 台设备' };
        });

        const manual = disclosure(parent, '发现不到？手动填地址');
        const addr = field(manual.content, '对方地址', 'input');
        addr.placeholder = '192.168.0.55:47321';
        action(manual.content, '配对', async () => {
            const code = prompt('输入对方屏幕上显示的 6 位数字');
            if (!code) return;
            const [ip, port = '47321'] = addr.value.trim().split(':');
            if (!ip) throw Error('先填对方地址，例如 192.168.0.55:47321');
            await api('pin-pair', { ip, port: Number(port), code: code.trim() });
            await refresh();
        });
    }

    async function refresh() {
        try {
            const info = await api('status');
            state.devices = info.devices || [];
            state.addresses = info.addresses || [];
            renderDevices();
            document.dispatchEvent(new CustomEvent('tp-device-change'));
        } catch (error) {
            deviceStatus.textContent = error.message;
        }
    }

    refresh();
    deviceView.header.addEventListener('click', () => setTimeout(refresh, 300));
});

// 酒馆更新完这个扩展会调用（manifest 里的 hooks.update），问一句要不要刷新。
let refreshPrompt = null;
export function promptAfterUpdate() {
    if (refreshPrompt) return;
    try {
        const { Popup, POPUP_RESULT } = SillyTavern.getContext();
        refreshPrompt = Popup.show.confirm('同步已更新', '刷新酒馆页面即可使用新版。', {
            okButton: '立即刷新',
            cancelButton: '稍后刷新',
            defaultResult: POPUP_RESULT.NEGATIVE,
        }).then(choice => {
            if (choice === POPUP_RESULT.AFFIRMATIVE) window.location.reload();
        }).catch(error => console.error('同步更新提示显示失败', error))
          .finally(() => { refreshPrompt = null; });
    } catch (error) {
        console.error('同步更新提示不可用', error);
    }
}
