import { dashboard } from './dashboard.mjs?v=4.7.0';
import { disclosure, menuButton } from './native-ui.mjs';

jQuery(() => {
    if (document.querySelector('.lc-launch')) return;
    const context = () => SillyTavern.getContext();
    async function api(op, args = {}) {
        const res = await fetch('/api/plugins/lan-chat/action', {
            method: 'POST',
            headers: context().getRequestHeaders(),
            body: JSON.stringify({ ...args, op }),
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
        try {
            return JSON.parse(localStorage.getItem('tp-device-notes') || '{}');
        } catch {
            return {};
        }
    };
    let notes = loadNotes();
    const saveNotes = (next) => {
        notes = next;
        localStorage.setItem('tp-device-notes', JSON.stringify(next));
    };
    const nameOf = (device) => notes[device.id] || device.name || '';

    const peer = () => state.devices.find((d) => d.id === selected) || null;

    /* ---------------- 设备 ---------------- */

    const { deviceBody, deviceStatus, changed } = dashboard({ api, context, peer, refresh });
    function action(parent, title, run) {
        const button = menuButton(title);
        parent.append(button);
        button.onclick = async () => {
            if (busy) return;
            busy = true;
            button.disabled = true;
            try {
                const result = await run();
                if (result?.message) deviceStatus.textContent = result.message;
            } catch (error) {
                deviceStatus.textContent = error.message;
            } finally {
                busy = false;
                button.disabled = false;
            }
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
        state.devices.forEach((d) => {
            const name = nameOf(d);
            select.add(new Option(name ? `${name} · ${d.ip}:${d.port}` : `${d.ip}:${d.port}`, d.id));
        });
        if (!peer()) selected = state.devices[0].id;
        select.value = selected;
        select.onchange = () => {
            selected = select.value;
            localStorage.setItem('tp-peer', selected);
            renderDevices();
            changed();
        };
        row.append('当前设备', select);
        deviceBody.append(row);

        const more = disclosure(deviceBody, '配对新的设备');
        pairing(more.content);

        action(deviceBody, notes[peer()?.id] ? '修改备注' : '添加备注', async () => {
            const current = peer();
            if (!current) throw Error('先选一台设备');
            const name = prompt('给这台设备起个名字（留空则清除）', nameOf(current));
            if (name === null) return;
            saveNotes({ ...notes, [current.id]: name.trim().slice(0, 40) });
            renderDevices();
            changed();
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
            pinBox.innerHTML =
                `<div class="tp-pin">${String(result.code).replace(/(\d{3})(\d{3})/, '$1 $2')}</div>` +
                '<div class="tp-hint">在另一台设备上点「发现设备」选中这台，输入这 6 个数字；两分钟内有效。</div>';
            pinBox.append(document.createTextNode((result.addresses || []).join(' / ')));
            return { message: '已开启配对，两分钟内有效。' };
        });

        const list = document.createElement('div');
        list.className = 'flex-container flexFlowColumn';
        parent.append(list);
        action(parent, '发现设备', async () => {
            list.replaceChildren();
            const rows = await api('discover');
            if (!rows.length) {
                list.append(
                    Object.assign(document.createElement('p'), {
                        textContent: '附近没有发现开着配对的酒馆。确认两台在同一个 WiFi，且对方点了「允许配对」。',
                    }),
                );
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
                    } catch (error) {
                        deviceStatus.textContent = error.message;
                    }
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
            changed(info);
            return info;
        } catch (error) {
            deviceStatus.textContent = error.message;
            changed({ error: error.message });
        }
    }
    refresh().then(checkOnLoad);
    watchUpdates(context);
});
const bootstrap =
    '当前运行的同步服务还不支持自动更新。请在「扩展设置 → 同步 → 使用教程 → 部署」按步骤安装新版服务并重启酒馆。';
let checking;
async function ensureService() {
    if (checking) return checking;
    checking = (async () => {
        const res = await fetch('/api/plugins/lan-chat/action', {
            method: 'POST',
            headers: SillyTavern.getContext().getRequestHeaders(),
            body: JSON.stringify({ op: 'installService441' }),
        });
        if (!res.headers.get('content-type')?.includes('json')) throw Error('未连接到本机同步服务');
        const result = await res.json();
        if (!res.ok) throw Error(result.error || '本机同步服务检查失败');
        if (!['current', 'updated', 'restart'].includes(result.state)) throw Error('未收到有效更新结果');
        return result;
    })().finally(() => {
        checking = null;
    });
    return checking;
}
function updateMessage(result) {
    if (result.state === 'current') return '请刷新网页以应用更新。';
    if (['updated', 'restart'].includes(result.state))
        return '本次更新涉及服务端插件，服务端文件已更新，请重启酒馆。';
    if (result.reason === '未知操作') return bootstrap;
    return '未能确认同步服务已更新。请查看「扩展设置 → 同步 → 使用教程 → 部署」。' + result.reason;
}
async function checkOnLoad(info) {
    if (!info) return;
    if (!info.serviceBuild) {
        globalThis.toastr?.warning(bootstrap);
        return;
    }
    const result = await ensureService().catch((e) => ({ state: 'failed', reason: e.message }));
    if (result.state !== 'current')
        globalThis.toastr?.warning(updateMessage(result), '同步', { escapeHtml: true, timeOut: 14000 });
}
let refreshPrompt;
export function promptAfterUpdate() {
    clearBadge();
    if (refreshPrompt) return refreshPrompt;
    refreshPrompt = (async () => {
        const { Popup, POPUP_RESULT } = SillyTavern.getContext();
        const result = await ensureService().catch((e) => ({ state: 'failed', reason: e.message }));
        const choice = await Popup.show.confirm('同步已更新', updateMessage(result), {
            okButton: '立即刷新',
            cancelButton: '稍后刷新',
            defaultResult: POPUP_RESULT.NEGATIVE,
        });
        if (choice === POPUP_RESULT.AFFIRMATIVE) window.location.reload();
    })()
        .catch((e) => console.error('同步更新提示显示失败', e))
        .finally(() => (refreshPrompt = null));
    return refreshPrompt;
}
let clearBadge = () => {};
export function watchUpdates(context, url = import.meta.url, load = () => import('/scripts/extensions.js')) {
    const folder = new URL(url).pathname.split('/scripts/extensions/third-party/')[1]?.split('/')[0];
    if (!folder || new URL(url).protocol === 'file:') return;
    const name = decodeURIComponent(folder);
    const head = document.querySelector('.lc-extension-title'),
        toggle = document.querySelector('#extensions-settings-button > .drawer-toggle'),
        tip = document.querySelector('.lc-update-tip');
    if (!head) return;
    function show(available) {
        for (const parent of [head, toggle]) {
            if (!parent) continue;
            parent.querySelector(':scope > .lc-update-dot')?.remove();
            if (!available) continue;
            const dot = document.createElement('span');
            dot.className = 'lc-update-dot';
            dot.setAttribute('role', 'img');
            dot.setAttribute('aria-label', '同步扩展有新版本');
            parent.append(dot);
        }
        if (tip) tip.hidden = !available;
    }
    let pending = false,
        next = 0,
        updated = false;
    clearBadge = () => {
        updated = true;
        show(false);
    };
    async function check() {
        if (updated || pending || document.visibilityState === 'hidden' || Date.now() < next) return;
        pending = true;
        next = Date.now() + 300000;
        try {
            const { extensionTypes } = await load();
            const type = extensionTypes?.['third-party/' + name] ?? extensionTypes?.[name];
            if (!['local', 'global'].includes(type)) return;
            const response = await fetch('/api/extensions/version', {
                method: 'POST',
                headers: context().getRequestHeaders(),
                body: JSON.stringify({ extensionName: name, global: type === 'global' }),
                signal: AbortSignal.timeout(20000),
            });
            if (!response.ok) return;
            const data = await response.json();
            if (updated || typeof data.isUpToDate !== 'boolean') return;
            show(data.isUpToDate === false);
            next = Date.now() + 3600000;
        } catch {
            /* A failed version check does not establish update availability. */
        } finally {
            pending = false;
        }
    }
    toggle?.addEventListener('click', check);
    document.addEventListener('visibilitychange', check);
    setInterval(check, 3600000);
    return check();
}
