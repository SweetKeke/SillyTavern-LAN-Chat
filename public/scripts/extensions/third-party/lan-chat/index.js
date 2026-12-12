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

    const state = { devices: [], chats: [], inbox: [], cards: [], addresses: [] };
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
    const deviceBox = deviceView.content;
    const deviceStatus = document.createElement('p');
    deviceStatus.setAttribute('role', 'status');
    deviceBox.append(deviceStatus);
    const deviceBody = document.createElement('div');
    deviceBody.className = 'flex-container flexFlowColumn';
    deviceBox.append(deviceBody);

    /* ---------------- 内容 ---------------- */
    mountSync(view, api, {
        getPeer: () => peer() ? { id: selected, label: peerLabel() } : null,
    });

    /* ---------------- 聊天 ---------------- */
    const chatView = disclosure(view.content, '聊天');
    const chatBox = chatView.content;
    const chatStatus = document.createElement('p');
    chatStatus.setAttribute('role', 'status');
    const chatBody = document.createElement('div');
    chatBody.className = 'flex-container flexFlowColumn';
    chatBox.append(chatStatus, chatBody);

    function action(parent, title, run) {
        const button = menuButton(title);
        parent.append(button);
        button.onclick = async () => {
            if (busy) return;
            busy = true; button.disabled = true;
            try {
                const result = await run();
                if (result?.message) { chatStatus.textContent = result.message; deviceStatus.textContent = result.message; }
            } catch (error) { chatStatus.textContent = error.message; }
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
    function choose(parent, title, items, name) {
        const el = field(parent, title, 'select');
        items.forEach((item, i) => el.add(new Option(name(item), String(i))));
        return { el, value: () => items[el.selectedIndex] };
    }

    function renderDevices() {
        deviceBody.replaceChildren();
        if (!state.devices.length) {
            deviceStatus.textContent = '还没有配对设备。两台都装好插件、都重启过一次之后，按下面任意一种方式配对。';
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
            renderChat();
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
            renderChat();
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
        // 像连 WiFi：一台开启配对显示 6 位数字，另一台发现设备后输这 6 个数。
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

    function renderChat() {
        chatBody.replaceChildren();
        chatStatus.textContent = peer() ? '当前设备：' + peerLabel() : '先在上面的「设备」里配对一台设备。';
        if (!peer()) return;
        action(chatBody, '发送当前聊天', () => {
            const c = context();
            if (c.groupId || !c.characters[c.characterId]?.avatar) throw Error('请先打开一个单角色聊天。');
            return api('send', { peer: selected, card: c.characters[c.characterId].avatar.replace(/\.png$/, ''), file: c.chatId + '.jsonl' });
        });
        if (state.inbox.length) inbox();
        const more = disclosure(chatBody, '其他聊天');
        if (state.chats.length) {
            const local = choose(more.content, '本机聊天', state.chats, x => x.card + ' / ' + x.file);
            action(more.content, '发送所选聊天', () => api('send', { peer: selected, ...local.value() }));
        }
        action(more.content, '浏览对方聊天', async () => {
            const rows = await api('remote', { peer: selected });
            const box = document.createElement('div');
            more.content.append(box);
            if (!rows.length) { box.textContent = '对方没有可拉取的聊天。'; return; }
            const pick = choose(box, '对方聊天', rows, x => x.card + ' / ' + x.file);
            action(box, '拉取到收件箱', async () => { await api('pull', { peer: selected, ...pick.value() }); await refresh(); });
        });
    }

    function inbox() {
        const box = disclosure(chatBody, '待接收聊天（' + state.inbox.length + '）', true);
        const item = choose(box.content, '聊天', state.inbox, x => x.card + ' / ' + x.file);
        const card = choose(box.content, '保存到角色', state.cards, x => x);
        box.content.append(Object.assign(document.createElement('p'), {
            textContent: '会新建一份存档，不会覆盖现有聊天。',
            style: 'font-size:12px;opacity:.7;margin:2px 0;',
        }));
        action(box.content, '保存到酒馆', async () => {
            if (!card.value()) throw Error('请选择本机角色。');
            return api('commit', { id: item.value().id, card: card.value(), replace: '', confirm: false });
        });
        action(box.content, '丢弃这份', async () => {
            if (!confirm('丢弃这份待接收聊天？')) return;
            await api('discard', { id: item.value().id });
            await refresh();
        });
    }

    async function refresh() {
        try {
            const info = await api('status');
            Object.assign(state, {
                devices: info.devices || [], chats: info.chats || [],
                inbox: info.inbox || [], cards: info.cards || [], addresses: info.addresses || [],
            });
            renderDevices();
            renderChat();
            document.dispatchEvent(new CustomEvent('tp-device-change'));
        } catch (error) {
            deviceStatus.textContent = error.message;
            chatStatus.textContent = '';
        }
    }

    refresh();
    const header = deviceView.header;
    header.addEventListener('click', () => setTimeout(refresh, 300));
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
