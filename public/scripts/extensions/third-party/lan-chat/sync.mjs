/*
 * 内容同步面板：从另一台酒馆读清单，按类别显示差异，勾选后拉取。
 * 设备由外层「设备」区统一选择，这里只负责内容。
 */

export function mountSync(view, api, options = {}) {
    const getPeer = options.getPeer || (() => null);

    const wrap = document.createElement('div');
    wrap.id = 'tp-panel';
    view.content.append(wrap);

    const state = { categories: [], picked: new Set() };

    wrap.innerHTML = `
      <div class="tp-head">
        <button class="tp-btn tp-btn-ghost tp-all" hidden>全选</button>
        <button class="tp-btn tp-btn-ghost tp-refresh"><i class="fa-solid fa-rotate"></i> 检查更新</button>
        <span class="tp-peer-name"></span>
      </div>
      <div class="tp-progress" hidden><i></i></div>
      <div class="tp-body"><div class="tp-empty">配对设备后点「检查更新」，读取对方的内容清单。</div></div>
      <div class="tp-foot">
        <div class="tp-sum">未选择任何内容</div>
        <button class="tp-btn tp-btn-primary" disabled>导入到本机</button>
      </div>`;

    const $ = sel => wrap.querySelector(sel);
    const body = $('.tp-body');
    const sumEl = $('.tp-sum');
    const pullBtn = $('.tp-btn-primary');
    const refreshBtn = $('.tp-refresh');
    const allBtn = $('.tp-all');
    const prog = $('.tp-progress');
    const peerLabel = $('.tp-peer-name');

    const fmt = bytes => bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB'
        : bytes > 1024 ? (bytes / 1024).toFixed(0) + ' KB' : (bytes || 0) + ' B';

    const fmtTime = ms => {
        const d = new Date(ms || 0);
        const pad = n => String(n).padStart(2, '0');
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    /** 分类头上的「全选这一类」勾选框。 */
    function addCategoryCheck(head, card, items) {
        if (!items || !items.length) return;
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.className = 'tp-cat-check';
        box.checked = items.every(item => state.picked.has(item.path));
        box.addEventListener('click', event => event.stopPropagation());
        box.addEventListener('change', () => {
            for (const item of items) {
                if (box.checked) state.picked.add(item.path);
                else state.picked.delete(item.path);
            }
            card.querySelectorAll('.tp-items input[type=checkbox]').forEach(el => { el.checked = box.checked; });
            updateFooter();
        });
        const chev = head.querySelector('.tp-chev');
        if (chev) chev.before(box); else head.append(box);
    }

    /** 聊天按角色卡分组：卡按最近一次聊天排序，卡内按时间倒序。 */
    function renderChatGroups(box, cat) {
        const groups = new Map();
        for (const item of cat.items) {
            const parts = item.path.split('/');
            const card = parts.length > 2 ? parts[1] : '未分组';
            if (!groups.has(card)) groups.set(card, []);
            groups.get(card).push(item);
        }
        const list = [...groups.entries()].map(([card, items]) => ({
            card,
            items: items.sort((a, b) => (b.mtime || 0) - (a.mtime || 0)),
            latest: Math.max(...items.map(i => i.mtime || 0)),
            add: items.filter(i => i.status === 'add').length,
            mod: items.filter(i => i.status === 'mod').length,
        })).sort((a, b) => b.latest - a.latest);

        list.forEach((group, index) => {
            const block = document.createElement('div');
            block.className = 'tp-chat-card' + (index === 0 ? ' is-open' : '');
            const head = document.createElement('button');
            head.className = 'tp-chat-card-head';
            head.type = 'button';
            head.innerHTML = `<span class="tp-chat-card-name">${group.card}</span>`
                + `<span class="tp-chat-card-time">${fmtTime(group.latest)}</span>`
                + (group.add ? `<span class="tp-pill tp-add">+${group.add}</span>` : '')
                + (group.mod ? `<span class="tp-pill tp-mod">~${group.mod}</span>` : '');
            head.addEventListener('click', () => block.classList.toggle('is-open'));
            block.append(head);

            const rows = document.createElement('div');
            rows.className = 'tp-chat-rows';
            for (const item of group.items) {
                const label = document.createElement('label');
                label.className = 'tp-item';
                const box2 = document.createElement('input');
                box2.type = 'checkbox';
                box2.checked = state.picked.has(item.path);
                box2.addEventListener('change', () => {
                    if (box2.checked) state.picked.add(item.path); else state.picked.delete(item.path);
                    updateFooter();
                });
                label.append(box2);
                label.append(Object.assign(document.createElement('span'), {
                    className: 'tp-item-name', textContent: fmtTime(item.mtime),
                }));
                label.append(Object.assign(document.createElement('span'), {
                    className: 'tp-item-meta',
                    textContent: `${fmt(item.size)} · ${item.status === 'add' ? '新增' : '修改'}`,
                }));
                rows.append(label);
            }
            block.append(rows);
            box.append(block);
        });

        if (cat.deleted.length) {
            box.append(Object.assign(document.createElement('div'), {
                className: 'tp-chat-note',
                textContent: `另有 ${cat.deleted.length} 项仅本机，未列出`,
            }));
        }
    }

    function updateFooter() {
        let count = 0, bytes = 0;
        for (const cat of state.categories) {
            for (const item of cat.items) {
                if (!state.picked.has(item.path)) continue;
                count += 1; bytes += item.size || 0;
            }
        }
        sumEl.innerHTML = count ? `已选 <b>${count}</b> 项 · <b>${fmt(bytes)}</b>` : '未选择任何内容';
        pullBtn.disabled = count === 0;
    }

    // 这三类平时不动，合并到最底部，默认不勾
    const FIXED_IDS = new Set(['prompts', 'presets-other', 'groups']);
    const FIXED_LABEL = '固定项';

    function render() {
        body.replaceChildren();
        if (!state.categories.length) {
            const empty = document.createElement('div');
            empty.className = 'tp-empty';
            empty.textContent = '对方没有比本机新的内容。';
            body.append(empty);
            updateFooter();
            return;
        }
        const normal = state.categories.filter(c => !FIXED_IDS.has(c.id));
        const fixed = state.categories.filter(c => FIXED_IDS.has(c.id));

        for (const cat of normal) {
            const card = document.createElement('article');
            card.className = 'tp-cat' + (cat.add ? ' is-dirty' : '');
            const head = document.createElement('button');
            head.className = 'tp-cat-head';
            head.type = 'button';
            head.innerHTML = `<i class="tp-ico fa-solid fa-folder"></i><span class="tp-cat-name">${cat.label}</span>`
                + (cat.add ? `<span class="tp-pill tp-add">+${cat.add}</span>` : '')
                + (cat.mod ? `<span class="tp-pill tp-mod">~${cat.mod}</span>` : '')
                + (cat.del ? `<span class="tp-pill tp-del">仅本机 ${cat.del}</span>` : '')
                + '<i class="tp-chev fa-solid fa-chevron-down"></i>';
            head.addEventListener('click', () => card.classList.toggle('is-open'));
            card.append(head);

            const list = document.createElement('div');
            list.className = 'tp-items';
            addCategoryCheck(head, card, cat.items);
            if (cat.id === 'chats') {
                renderChatGroups(list, cat);
                card.append(list);
                body.append(card);
                continue;
            }
            for (const item of cat.items) {
                const label = document.createElement('label');
                label.className = 'tp-item';
                const box = document.createElement('input');
                box.type = 'checkbox';
                box.checked = state.picked.has(item.path);
                box.addEventListener('change', () => {
                    if (box.checked) state.picked.add(item.path); else state.picked.delete(item.path);
                    updateFooter();
                });
                label.append(box);
                label.append(Object.assign(document.createElement('span'), { className: 'tp-item-name', textContent: item.name }));
                label.append(Object.assign(document.createElement('span'), {
                    className: 'tp-item-meta',
                    textContent: `${fmt(item.size)} · ${item.status === 'add' ? '新增' : '修改'}`,
                }));
                list.append(label);
            }
            for (const gone of cat.deleted) {
                const label = document.createElement('label');
                label.className = 'tp-item is-del';
                label.append(Object.assign(document.createElement('span'), { className: 'tp-item-name', textContent: gone.name }));
                label.append(Object.assign(document.createElement('span'), { className: 'tp-item-meta', textContent: '仅本机 · 不处理' }));
                list.append(label);
            }
            card.append(list);
            body.append(card);
        }

        if (fixed.length) {
            const add = fixed.reduce((n, c) => n + c.add, 0);
            const mod = fixed.reduce((n, c) => n + c.mod, 0);
            const del = fixed.reduce((n, c) => n + c.del, 0);
            const card = document.createElement('article');
            card.className = 'tp-cat';
            const head = document.createElement('button');
            head.className = 'tp-cat-head';
            head.type = 'button';
            head.innerHTML = `<i class="tp-ico fa-solid fa-lock"></i><span class="tp-cat-name">${FIXED_LABEL}</span>`
                + (add ? `<span class="tp-pill tp-add">+${add}</span>` : '')
                + (mod ? `<span class="tp-pill tp-mod">~${mod}</span>` : '')
                + (del ? `<span class="tp-pill tp-del">仅本机 ${del}</span>` : '')
                + '<i class="tp-chev fa-solid fa-chevron-down"></i>';
            head.addEventListener('click', () => card.classList.toggle('is-open'));
            card.append(head);

            const list = document.createElement('div');
            list.className = 'tp-items';
            addCategoryCheck(head, card, fixed.flatMap(c => c.items));
            for (const cat of fixed) {
                const divider = document.createElement('div');
                divider.className = 'tp-group-title';
                divider.textContent = cat.label;
                list.append(divider);
                for (const item of cat.items) {
                    const label = document.createElement('label');
                    label.className = 'tp-item';
                    const box = document.createElement('input');
                    box.type = 'checkbox';
                    box.checked = state.picked.has(item.path);
                    box.addEventListener('change', () => {
                        if (box.checked) state.picked.add(item.path); else state.picked.delete(item.path);
                        updateFooter();
                    });
                    label.append(box);
                    label.append(Object.assign(document.createElement('span'), { className: 'tp-item-name', textContent: item.name }));
                    label.append(Object.assign(document.createElement('span'), {
                        className: 'tp-item-meta',
                        textContent: `${fmt(item.size)} · ${item.status === 'add' ? '新增' : '修改'}`,
                    }));
                    list.append(label);
                }
                for (const gone of cat.deleted) {
                    const label = document.createElement('label');
                    label.className = 'tp-item is-del';
                    label.append(Object.assign(document.createElement('span'), { className: 'tp-item-name', textContent: gone.name }));
                    label.append(Object.assign(document.createElement('span'), { className: 'tp-item-meta', textContent: '仅本机 · 不处理' }));
                    list.append(label);
                }
            }
            card.append(list);
            body.append(card);
        }
        updateFooter();
    }

    async function check() {
        const peer = getPeer();
        if (!peer) {
            peerLabel.textContent = '';
            body.replaceChildren(Object.assign(document.createElement('div'), {
                className: 'tp-empty', textContent: '还没有配对设备，先在下面「设备」里配一台。',
            }));
            return;
        }
        peerLabel.textContent = peer.label || '';
        refreshBtn.disabled = true;
        prog.hidden = false;
        prog.firstElementChild.style.width = '40%';
        try {
            const result = await api('compare', { peer: peer.id });
            state.categories = (result.categories || []).filter(c=>c.id!=='regex');
            // 默认一个都不勾，自己挑；避免误点「拉取」把整台电脑抄过来
            state.picked = new Set();
            allBtn.hidden = false;
            allBtn.textContent = '全选';
            prog.firstElementChild.style.width = '100%';
            render();
            if (peerLabel) {
                const total = state.categories.reduce((n, c) => n + c.add + c.mod, 0);
                peerLabel.textContent = total ? `${peer.label || ''} · ${total} 项更新` : `${peer.label || ''} · 已是最新`;
            }
        } catch (error) {
            body.replaceChildren(Object.assign(document.createElement('div'), {
                className: 'tp-hint', textContent: '检查失败：' + error.message,
            }));
        } finally {
            prog.hidden = true;
            prog.firstElementChild.style.width = '0';
            refreshBtn.disabled = false;
        }
    }

    pullBtn.addEventListener('click', async () => {
        const peer = getPeer();
        const paths = [...state.picked];
        if (!peer || !paths.length) return;
        pullBtn.disabled = true;
        pullBtn.textContent = '传输中…';
        try {
            if (!confirm('旧版手动导入可能覆盖同名文件，请先核对进度。继续吗？')) return;
 const result = await api('pull', { peer: peer.id, paths });
            const ok = result.done?.length || 0;
            const bad = result.failed?.length || 0;
            if (bad && window.toastr) toastr.warning(`已导入 ${ok} 项，${bad} 项失败`);
            else if (window.toastr) toastr.success(`已导入 ${ok} 项`);
            await check();
        } catch (error) {
            if (window.toastr) toastr.error('导入失败：' + error.message);
        } finally {
            pullBtn.textContent = '导入到本机';
            pullBtn.disabled = false;
        }
    });

    refreshBtn.addEventListener('click', check);

    allBtn.addEventListener('click', () => {
        const selectable = state.categories
            .filter(c => !FIXED_IDS.has(c.id))
            .flatMap(c => c.items.map(i => i.path));
        const allOn = selectable.length > 0 && selectable.every(path => state.picked.has(path));
        state.picked = allOn ? new Set() : new Set(selectable);
        allBtn.textContent = allOn ? '全选' : '清空';
        render();
    });
    check();
}
