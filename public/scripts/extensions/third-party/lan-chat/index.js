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

    const peer = () => state.devices.find(d => d.id === selected) || null;
    const peerLabel = () => peer() ? peer().ip + ':' + peer().port : '';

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
        state.devices.forEach(d => select.add(new Option(d.ip + ':' + d.port, d.id)));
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
        action(deviceBody, '解除当前设备', async () => {
            if (!confirm('解除与当前设备的配对？')) return;
            await api('forget', { peer: selected });
            localStorage.removeItem('tp-peer');
            selected = null;
            await refresh();
        });
    }

    function pairing(parent) {
        const host = disclosure(parent, '方法一：本机生成邀请码', true);
        const output = field(host.content, '复制给另一台设备（两分钟有效，另一台用「输入邀请码」）', 'input');
        output.readOnly = true;
        action(host.content, '生成邀请码', async () => {
            const code = await api('invite');
            output.value = [state.addresses[0], code].filter(Boolean).join(' ');
            output.focus(); output.select();
        });

        const join = disclosure(parent, '方法二：输入对方的邀请码');
        const invite = field(join.content, '粘贴邀请码（含地址时地址可留空）', 'input');
        const addr = field(join.content, '对方地址', 'input');
        addr.placeholder = '192.168.0.55:47321';
        action(join.content, '配对', async () => {
            const parts = invite.value.trim().split(/\s+/);
            const address = addr.value.trim() || (parts.length === 2 ? parts[0] : '');
            if (!address) throw Error('请填对方地址，或粘贴带地址的完整邀请码。');
            const [ip, port = '47321'] = address.split(':');
            await api('pair', { ip, port: Number(port), code: parts.at(-1) });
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
