const labels = {
    name: '角色名',
    description: '角色描述',
    personality: '性格',
    scenario: '场景',
    first_mes: '开场白',
    alternate_greetings: '备选开场白',
    mes_example: '示例对话',
    creator_notes: '作者注释',
    system_prompt: '系统提示词',
    post_history_instructions: '历史后指令',
    tags: '标签',
    creator: '作者',
    character_version: '角色版本',
    character_book: '内嵌世界书',
    group_only_greetings: '群聊开场白',
    nickname: '昵称',
    'ext.regex_scripts': '正则脚本',
    'ext.world': '关联世界书',
    'ext.depth_prompt': '深度提示词',
    comment: '标题',
    content: '正文',
    key: '关键词',
    keysecondary: '次要关键词',
    probability: '触发概率',
    position: '插入位置',
    disable: '禁用',
    order: '顺序',
    depth: '深度',
    constant: '常驻',
    selective: '选择性触发',
    useProbability: '使用概率',
    caseSensitive: '区分大小写',
    scanDepth: '扫描深度',
};
const label = (k) => (Object.hasOwn(labels, k) ? labels[k] : k);
const el = (tag, text = '', cls = '') =>
    Object.assign(document.createElement(tag), { textContent: text, className: cls });
const button = (text, onclick, cls) => Object.assign(el('button', text, cls), { type: 'button', onclick });
const format = (x) => (x === undefined ? '（无）' : typeof x === 'string' ? x : JSON.stringify(x, null, 2));
function same(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
        return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}
const differences = (x, y) =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !same(x[k], y[k]));
function pair(parent, x, y, other) {
    const grid = el('div', '', 'lc-pair');
    const sides = ['本机', other].map((title) => {
        const box = el('div');
        box.append(el('small', title));
        grid.append(box);
        return box;
    });
    const a = format(x),
        b = format(y);
    const Diff = globalThis.diff_match_patch;
    if (typeof Diff === 'function' && a.length + b.length < 60000 && x !== undefined && y !== undefined) {
        const d = new Diff();
        d.Diff_Timeout = 0.06;
        for (const [kind, text] of d.diff_main(a, b)) {
            if (kind <= 0) sides[0].append(el(kind ? 'mark' : 'span', text));
            if (kind >= 0) sides[1].append(el(kind ? 'mark' : 'span', text));
        }
    } else if (a !== b) {
        let start = 0,
            end = 0;
        const max = Math.min(a.length, b.length);
        while (start < max && a[start] === b[start]) start++;
        while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
        for (const [i, text] of [a, b].entries()) {
            sides[i].append(
                text.slice(0, start),
                el('mark', text.slice(start, text.length - end)),
                text.slice(text.length - end),
            );
        }
    } else {
        sides[0].append(a);
        sides[1].append(b);
    }
    if (!a) sides[0].append('（空）');
    if (!b) sides[1].append('（空）');
    parent.append(grid);
}
export function comparePanel({ canPicture, a, foot, other, request, api, valid, done, batch }) {
    const world = request.rel.startsWith('worlds/');
    const panel = el('div', '', 'lc-compare'),
        open = button('查看差异', load, 'primary'),
        note = el('small');
    a.append(open, note, panel);
    async function load() {
        open.disabled = true;
        note.textContent = '正在读取两端内容…';
        try {
            const { left, right } = await api('details43', request);
            if (!valid() || !panel.isConnected) return;
            const x = { ...left.fields },
                y = { ...right.fields },
                keys = differences(x, y);
            const differentArt = !world && left.art && right.art && left.art !== right.art;
            const selectable = differentArt && canPicture;
            if (selectable) {
                x['@art'] = left.art;
                y['@art'] = right.art;
                keys.unshift('@art');
            }
            const added = keys.filter((k) => !Object.hasOwn(x, k)).length,
                onlyLocal = keys.filter((k) => !Object.hasOwn(y, k)).length;
            const art = world
                ? ''
                : left.art === right.art
                  ? '卡面相同。'
                  : canPicture
                    ? '卡面不同。'
                    : '同步卡面需两端更新同步服务至 4.3.1。';
            note.textContent = art + (keys.length ? '' : '可比较的内容相同，文件可能还有其他元数据或格式差异。');
            if (!keys.length) {
                open.hidden = true;
                return;
            }
            const saved = [...foot.childNodes],
                selected = new Set();
            let mode = 'pull',
                busy = false;
            const pull = button(other + ' → 本机', () => choose('pull')),
                push = button('本机 → ' + other, () => choose('push'));
            const close = button('退出对比', () => {
                if (busy) return;
                panel.replaceChildren();
                note.textContent = '';
                open.hidden = false;
                foot.replaceChildren(...saved);
                batch();
            });
            const submit = button('', apply, 'primary lc-merge');
            const list = el('div', '', 'lc-fields');
            const controls = el('div', '', 'lc-direction');
            controls.append(pull, push);
            panel.append(
                el(
                    'b',
                    '仅本机 ' +
                        onlyLocal +
                        '　仅' +
                        other +
                        ' ' +
                        added +
                        '　内容不同 ' +
                        (keys.length - added - onlyLocal),
                ),
                controls,
                el(
                    'small',
                    world
                        ? '按编号匹配，勾选后同步整个条目。请核对同编号的标题。'
                        : selectable
                          ? '只勾选卡面即可换图，其他设定保持原样。'
                          : '按字段同步，保留接收端卡面。列表类字段会整组替换。',
                ),
                list,
            );
            foot.replaceChildren(close, submit);
            open.hidden = true;
            function update() {
                submit.disabled = busy || !selected.size;
                submit.textContent = '同步到' + (mode === 'pull' ? '本机' : other) + '（' + selected.size + '）';
            }
            const inputs = new Map();
            function choose(next) {
                if (busy) return;
                mode = next;
                selected.clear();
                pull.setAttribute('aria-pressed', String(mode === 'pull'));
                push.setAttribute('aria-pressed', String(mode === 'push'));
                for (const [key, c] of inputs) {
                    c.checked = false;
                    if (key === '@art')
                        c.nextElementSibling.textContent =
                            '卡面 · 使用' + (mode === 'pull' ? other : '本机') + '的图片';
                    c.disabled = !Object.hasOwn(mode === 'pull' ? y : x, key);
                }
                update();
            }
            let index = 0;
            const more = button('显示更多差异', page);
            function page() {
                for (const key of keys.slice(index, index + 40)) {
                    const l = x[key],
                        r = y[key],
                        both = l !== undefined && r !== undefined;
                    const name = world
                        ? '#' +
                          key +
                          ' ' +
                          ([...new Set([l?.comment, r?.comment].filter(Boolean))].join(' ↔ ') || '无标题')
                        : key === '@art'
                          ? '卡面'
                          : label(key);
                    const row = el('div', '', 'lc-field'),
                        cb = el('input'),
                        body = el('details'),
                        head = el('summary', name);
                    cb.type = 'checkbox';
                    cb.setAttribute('aria-label', '同步 ' + name);
                    inputs.set(key, cb);
                    cb.disabled = !Object.hasOwn(mode === 'pull' ? y : x, key);
                    cb.onchange = () => {
                        if (cb.checked) selected.add(key);
                        else selected.delete(key);
                        update();
                    };
                    if (key === '@art') {
                        const title = el('label', '卡面 · 使用' + (mode === 'pull' ? other : '本机') + '的图片');
                        cb.id = 'lc-picture431';
                        title.htmlFor = cb.id;
                        row.append(cb, title);
                        list.append(row);
                        continue;
                    }
                    head.append(el('small', both ? '内容不同' : l === undefined ? '仅' + other : '仅本机'));
                    body.append(head);
                    row.append(cb, body);
                    list.append(row);
                    body.ontoggle = () => {
                        if (!body.open || body.childElementCount > 1) return;
                        if (world) {
                            for (const prop of differences(l ?? {}, r ?? {})) {
                                body.append(el('b', label(prop)));
                                pair(body, l?.[prop], r?.[prop], other);
                            }
                        } else pair(body, l, r, other);
                    };
                }
                index += 40;
                more.hidden = index >= keys.length;
            }
            panel.append(more);
            page();
            choose('pull');
            const anchor = selectable ? a.querySelector('.card-stats') : panel;
            (anchor ?? panel).scrollIntoView?.({ block: 'start' });
            async function apply() {
                if (!valid() || busy || !selected.size) return;
                const picture = selected.has('@art');
                const keys = [...selected].filter((key) => key !== '@art'),
                    to = mode === 'pull' ? '本机' : other;
                if (
                    !confirm(
                        request.rel.split('/').pop() +
                            '\n' +
                            (mode === 'pull' ? other : '本机') +
                            ' → ' +
                            to +
                            '\n' +
                            (picture
                                ? '替换' +
                                  to +
                                  '的卡面' +
                                  (keys.length ? '，并同步 ' + keys.length + ' 个字段' : '，保留原有角色设定')
                                : '同步所选 ' + keys.length + (world ? ' 个完整条目' : ' 个字段')) +
                            '？接收端将自动备份，未选内容保留。',
                    )
                )
                    return;
                busy = true;
                update();
                close.disabled = true;
                try {
                    const result = await api(picture ? 'picture431' : 'merge43', {
                        ...request,
                        keys,
                        mode,
                        confirm: true,
                    });
                    if (valid()) await done(result);
                } catch (e) {
                    note.textContent = e.message;
                    note.scrollIntoView?.({ block: 'center' });
                    busy = false;
                    close.disabled = false;
                    update();
                }
            }
        } catch (e) {
            note.textContent = e.message;
        } finally {
            open.disabled = false;
        }
    }
}
