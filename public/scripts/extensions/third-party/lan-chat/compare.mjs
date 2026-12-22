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
// Compare display values only. Requests always use the original field keys and hashes.
function readable(v, regex = false) {
    if (v == null || (typeof v === 'string' && !v.trim())) return undefined;
    if (typeof v !== 'object') return v;
    if (Array.isArray(v)) {
        const values = v.map((n) => readable(n, regex)).filter((n) => n !== undefined);
        return values.length ? values : undefined;
    }
    const parts = Object.entries(v)
        .filter(([k]) => !(regex && k === 'id'))
        .map(([k, n]) => [k, readable(n, regex || k === 'ext.regex_scripts' || k === 'regex_scripts')])
        .filter(([, n]) => n !== undefined);
    return parts.length ? Object.fromEntries(parts) : undefined;
}
function worldSummary(head, l, r, other) {
    function values(v) {
        const e = v.extensions || {},
            pos = e.position ?? v.position;
        return [
            v.constant ? '常驻' : v.vectorized || e.vectorized ? '向量' : '关键词',
            display('position', pos) ?? '—',
            Number(pos) === 4 ? (v.depth ?? e.depth ?? '—') : '—',
            v.order ?? v.insertion_order ?? '—',
            (v.useProbability ?? e.useProbability) === false
                ? '关闭'
                : (display('probability', v.probability ?? e.probability) ?? '—'),
        ];
    }
    const labels = ['触发策略', '插入位置', '深度', '顺序', '概率'];
    const a = values(l ?? r).map(String),
        b = values(r ?? l).map(String);
    const changed = a.map((v, i) => v !== b[i]);
    const table = changed.filter(Boolean).length >= 3;
    head.classList.add('lc-book-summary');
    const title = el('span', '', 'lc-book-name');
    title.append(...head.childNodes);
    const status = el('span', '', 'lc-book-status');
    for (const [device, value] of [
        ['本机', l],
        [other, r],
    ]) {
        if (!value) continue;
        const off = value.disable || value.enabled === false;
        const dot = el('span', device, off ? 'off' : 'on');
        dot.title = device + (off ? '已停用' : '已启用');
        dot.setAttribute('role', 'img');
        dot.setAttribute('aria-label', dot.title);
        status.append(dot);
    }
    const top = el('span', '', 'lc-book-top');
    top.append(title, status);
    head.append(top);
    const grid = el('span', '', table ? 'lc-book-table' : 'lc-book-line');
    head.append(grid);
    if (table) {
        const rows = [
            ['设备', ...labels],
            ['本机', ...a],
            [other, ...b],
        ];
        for (const [n, row] of rows.entries()) {
            for (const [i, text] of row.entries()) {
                const cell = el('span', text);
                cell.style.setProperty('--r', n + 1);
                cell.style.setProperty('--c', i + 1);
                if (n === 0) cell.className = 'lc-book-label';
                else {
                    cell.className = n === 1 ? 'lc-local' : 'lc-remote';
                    if (i && !changed[i - 1]) cell.classList.add('lc-shared');
                    cell.title = row[0] + ' · ' + labels[i - 1] + ' ' + text;
                    if (!i) cell.title = text;
                }
                grid.append(cell);
            }
        }
        return;
    }
    for (const [i, text] of a.entries()) {
        if (!changed[i] && text === '—') continue;
        const field = el('span', '', 'lc-book-value');
        if (i >= 2) field.append(labels[i] + ' ');
        if (!changed[i]) field.append(text);
        else {
            const left = el('mark', text, 'lc-local'),
                right = el('mark', b[i], 'lc-remote');
            left.title = '本机 · ' + labels[i];
            right.title = other + ' · ' + labels[i];
            field.append(left, ' / ', right);
            field.setAttribute('aria-label', labels[i] + ' 本机 ' + text + '，' + other + ' ' + b[i]);
        }
        grid.append(field);
    }
}
function pair(parent, x, y, other) {
    if (x === undefined || y === undefined) {
        const grid = el('div', '', 'lc-pair lc-single'),
            box = el('div');
        box.append(el('small', x === undefined ? other : '本机'), el('span', format(x ?? y)));
        grid.append(box);
        parent.append(grid);
        return;
    }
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
Object.assign(labels, {
    title: '副标题',
    lorebook: '关联世界书',
    role: '注入身份',
    keys: '关键词',
    secondary_keys: '次要关键词',
    enabled: '启用',
    extensions: '扩展设置',
    insertion_order: '插入顺序',
    priority: '优先级',
    findRegex: '查找正则',
    replaceString: '替换内容',
    scriptName: '脚本名称',
    placement: '作用范围',
    disabled: '禁用',
    trimStrings: '移除内容',
    markdownOnly: '仅格式化显示',
    promptOnly: '仅提示词',
    runOnEdit: '编辑时运行',
    substituteRegex: '宏替换',
    minDepth: '最小深度',
    maxDepth: '最大深度',
    prompts: '提示词',
    prompt_order: '提示词顺序',
    temperature: '温度',
    top_p: '核采样',
    top_k: '候选词数量',
    frequency_penalty: '频率惩罚',
    presence_penalty: '存在惩罚',
    openai_max_tokens: '回复长度',
    openai_max_context: '上下文长度',
    stream_openai: '流式输出',
    identifier: '标识',
    system_prompt: '系统提示词',
    entries: '条目',
    injection_depth: '注入深度',
    injection_position: '注入位置',
    displayIndex: '显示顺序',
    sticky: '黏附轮数',
    cooldown: '冷却',
    delay: '延迟',
    vectorized: '向量检索',
    excludeRecursion: '排除递归',
    preventRecursion: '阻止递归',
    selectiveLogic: '关键词逻辑',
    matchWholeWords: '全词匹配',
    group: '分组',
    groupWeight: '分组权重',
    addMemo: '包含标题',
    useProbability: '启用概率',
    id: '编号',
    uid: '编号',
    regex: '正则',
    text: '文字',
    order: '插入顺序',
});
const instance = (x) => x !== null && typeof x === 'object';
const display = (key, value, persona) => {
    if (typeof value === 'boolean') return value ? '开启' : '关闭';
    if (value === null) return '未设置';
    if (key === 'role')
        return (
            { 0: '系统', 1: '用户', 2: '助手', system: '系统', user: '用户', assistant: '助手' }[value] ?? value
        );
    if (key === 'position')
        return (
            (persona
                ? {
                      0: '故事字符串 / 提示词管理器',
                      1: '角色之后',
                      2: '作者注释顶部',
                      3: '作者注释底部',
                      4: '指定深度',
                      9: '不插入',
                  }
                : {
                      0: '角色定义之前',
                      1: '角色定义之后',
                      2: '作者注释顶部',
                      3: '作者注释底部',
                      4: '指定深度',
                      5: '示例消息之前',
                      6: '示例消息之后',
                      7: '输出接口',
                      before_char: '角色定义之前',
                      after_char: '角色定义之后',
                  })[value] ?? value
        );
    if (key === 'probability' && typeof value === 'number') return value + '%';
    if (key === 'placement' && Array.isArray(value))
        return value
            .map((n) => ({ 1: '用户输入', 2: 'AI 输出', 3: '斜杠命令', 5: '世界书', 6: '推理' })[n] ?? n)
            .join('、');
    return value;
};
function pretty(parent, key, x, y, other, all, persona, depth = 0) {
    if (!instance(x) && !instance(y)) {
        pair(parent, display(key, x, persona), display(key, y, persona), other);
        return;
    }
    if (key === 'placement') {
        pair(parent, display(key, x), display(key, y), other);
        return;
    }
    if (
        Array.isArray(x ?? y) &&
        [x, y].every((z) => !z || (Array.isArray(z) && z.every((v) => !instance(v)))) &&
        !['alternate_greetings', 'group_only_greetings'].includes(key)
    ) {
        if (key === 'tags' && x && y) {
            const grid = el('div', '', 'lc-pair');
            for (const [side, tags, otherTags] of [
                ['本机', x, y],
                [other, y, x],
            ]) {
                const box = el('div');
                box.append(el('small', side));
                for (const tag of tags ?? [])
                    box.append(el(otherTags?.includes(tag) ? 'span' : 'mark', tag + '　'));
                if (!tags?.length) box.append('（无）');
                grid.append(box);
            }
            parent.append(grid);
        } else pair(parent, x?.join('、'), y?.join('、'), other);
        return;
    }
    if (
        key === 'ext.regex_scripts' &&
        [x, y].every(
            (v) =>
                !v ||
                (Array.isArray(v) &&
                    v.every((s) => s.scriptName) &&
                    new Set(v.map((s) => s.scriptName)).size === v.length),
        )
    ) {
        const names = [...new Set([...(x || []), ...(y || [])].map((s) => s.scriptName))];
        const align = (v) => {
            const map = new Map(v?.map((s, i) => [s.scriptName, { ...s, 执行顺序: i + 1 }]));
            return names.map((name) => map.get(name));
        };
        x = align(x);
        y = align(y);
    }
    const fields = [...new Set([...Object.keys(x ?? {}), ...Object.keys(y ?? {})])].filter(
        (k) => !['id', 'uid'].includes(k) && (all || !same(x?.[k], y?.[k])),
    );
    if (!fields.length) {
        pair(parent, x ? '（空）' : undefined, y ? '（空）' : undefined, other);
        return;
    }
    const array = Array.isArray(x) || Array.isArray(y);
    let index = 0;
    const more = button('显示更多', show);
    function show() {
        more.remove();
        for (const k of fields.slice(index, index + 24)) {
            const a = x?.[k],
                b = y?.[k],
                v = b ?? a;
            const title = array
                ? (key === 'alternate_greetings'
                      ? '备选开场白 '
                      : key === 'group_only_greetings'
                        ? '群聊开场白 '
                        : '第 ') +
                  (Number(k) + 1) +
                  (key.includes('greetings') ? '' : ' 项') +
                  '　' +
                  (v?.scriptName || v?.comment || v?.name || v?.identifier || '')
                : label(k);
            if (array || instance(a) || instance(b)) {
                const fold = el('details');
                const caption = el('summary', title);
                if (key === 'entries' && instance(v)) worldSummary(caption, a, b, other);
                if (v?.scriptName)
                    caption.append(
                        el(
                            'small',
                            (!a ? '仅' + other + ' · ' : !b ? '仅本机 · ' : '') +
                                (v.disabled ? '已停用' : '已启用'),
                        ),
                    );
                fold.append(caption);
                fold.ontoggle = () => {
                    if (fold.open && fold.childElementCount === 1)
                        pretty(fold, k, a, b, other, all, persona, depth + 1);
                };
                parent.append(fold);
            } else {
                parent.append(el('b', title));
                pair(parent, display(k, a, persona), display(k, b, persona), other);
            }
        }
        index += 24;
        if (index < fields.length) parent.append(more);
    }
    show();
}
function embedded(x, y) {
    const books = [x.character_book, y.character_book];
    if (
        !books.some(Boolean) ||
        !books.every(
            (b) =>
                !b ||
                (Array.isArray(b.entries) &&
                    b.entries.every((e) => e && /^(0|[1-9]\d{0,14})$/.test(e.id)) &&
                    new Set(b.entries.map((e) => String(e.id))).size === b.entries.length),
        )
    )
        return;
    for (const fields of [x, y]) {
        const book = fields.character_book;
        if (!book) continue;
        for (const entry of book.entries) fields['book:' + entry.id] = entry;
    }
}
export async function comparePanel({
    approve = confirm,
    onRead = () => {},
    onIssue = () => {},
    one,
    a,
    foot,
    other,
    request,
    api,
    valid,
    done,
    canPicture,
    modern,
    person,
    rows,
    related,
    full,
}) {
    const world = request.rel.startsWith('worlds/'),
        card = request.rel.startsWith('characters/');
    const hero = a.querySelector('.hero>div'),
        note = el('small', '正在读取差异…'),
        panel = el('div', '', 'lc-compare');
    const more = el('details', '', 'lc-more');
    more.append(el('summary', '更多操作'));
    a.append(note, panel, more);
    for (const action of full) more.append(action);
    try {
        const { left, right } = await api(person ? 'personDetails44' : 'details43', request);
        if (!valid() || !panel.isConnected) return;
        onRead();
        const x = readable(left.fields) ?? {},
            y = readable(right.fields) ?? {};
        if (card && modern) embedded(x, y);
        const art = person ? '头像' : '卡面';
        if ((card || person) && canPicture) {
            if (left.art) x['@art'] = left.art;
            if (right.art) y['@art'] = right.art;
        }
        const entry = (k) => world || k.startsWith('book:');
        const rank = (k) => (k === '@art' ? 0 : ['prompts', 'prompt_order'].includes(k) ? 1 : 2);
        const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].sort((a, b) => rank(a) - rank(b));
        const diff = keys.filter((k) => !same(x[k], y[k]));
        const heading = (k) => {
            if (k === '@art') return art;
            if (entry(k))
                return (
                    (world ? '' : '内嵌 · ') +
                    '#' +
                    k.replace('book:', '') +
                    ' ' +
                    ([...new Set([x[k]?.comment, y[k]?.comment].filter(Boolean))].join(' ↔ ') || '无标题')
                );
            if (person && k === 'name') return '用户名称';
            if (person && k === 'description') return '用户设定描述';
            if (!card && !person && k === 'name') return '名称';
            if (!card && !person && !world)
                return (
                    ([
                        'prompts',
                        'prompt_order',
                        'system_prompt',
                        'assistant_prefill',
                        'impersonation_prompt',
                    ].includes(k)
                        ? '提示词 · '
                        : '参数 · ') + label(k)
                );
            return label(k);
        };
        const bookItems = keys.some((k) => k.startsWith('book:'));
        const visibleDiff = diff.filter(
            (k) =>
                k !== 'character_book' ||
                !bookItems ||
                !same({ ...x[k], entries: null }, { ...y[k], entries: null }),
        );
        const summary = el('div', '', 'lc-chips');
        hero.append(summary);
        hero.append(note);
        const onlyX = diff.filter((k) => !Object.hasOwn(y, k)).length,
            onlyY = diff.filter((k) => !Object.hasOwn(x, k)).length;
        note.textContent = diff.length
            ? world
                ? '仅本机 ' + onlyX + '　仅' + other + ' ' + onlyY + '　内容不同 ' + (diff.length - onlyX - onlyY)
                : '共 ' + visibleDiff.length + ' 处差异'
            : '可对比内容相同';
        if (!diff.length && !one) note.textContent = person ? '人设内容相同' : '可对比的字段相同';
        if (!canPicture && left.art !== right.art) note.textContent += ' · 更新两端同步服务后可换图';
        const selected = new Set(),
            controls = el('div', '', 'lc-direction'),
            pull = button(other + ' → 本机', () => choose('pull')),
            push = button('本机 → ' + other, () => choose('push'));
        const tools = el('div', '', 'lc-tools'),
            search = el('input'),
            toggle = button('显示全部', () => {
                all = !all;
                draw();
            }),
            list = el('div', '', 'lc-fields');
        search.type = 'search';
        search.placeholder = '搜索条目、字段或正文';
        search.oninput = () => draw();
        tools.append(search, toggle);
        controls.append(pull, push);
        const hint = el('small'),
            extras = el('div', '', 'lc-options'),
            submit = button('', apply, 'primary lc-merge');
        let mode = person && !request.b ? 'push' : 'pull',
            all = !diff.length,
            busy = false,
            copy = false,
            include = false;
        const source = () => (mode === 'pull' ? y : x);
        const target = () => (mode === 'pull' ? request.a : request.b);
        const fresh = () => person && (copy || !target());
        const link = () =>
            rows.find((r) => r.id === 'worlds' && r.path === 'worlds/' + source().lorebook + '.json');
        const matches = () => source().lorebook && link()?.[mode === 'pull' ? 'b' : 'a'];
        const checkbox = (title, checked, fn) => {
            const line = el('label'),
                cb = el('input');
            cb.type = 'checkbox';
            cb.checked = checked;
            cb.onchange = () => fn(cb.checked);
            line.append(cb, title);
            return line;
        };
        if (person) {
            pull.disabled = !request.b;
            push.disabled = !request.a;
        }
        const stats = a.querySelector('.card-stats'),
            pictures = [],
            saveImage = button('保存' + art, saveArt, 'primary lc-save-art');
        saveImage.disabled = true;
        if (person && stats)
            for (const [i, item] of [left, right].entries()) {
                if (item.artIssue)
                    stats.children[i].append(el('small', item.artIssue + '。仍可同步文字和世界书绑定。'));
            }
        const fill = person && ((left.missingArt && right.art) || (right.missingArt && left.art));
        const separate = stats && !one && diff.includes('@art') && ((x['@art'] && y['@art']) || fill);
        if (separate) {
            [...stats.children].forEach((box, i) => {
                if (fill && !(i ? right : left).art) return;
                const radio = el('input'),
                    line = el('label', '', 'lc-pick');
                radio.type = 'radio';
                radio.name = 'lc-picture';
                radio.value = i ? 'pull' : 'push';
                radio.onchange = () => {
                    saveImage.disabled = false;
                };
                line.append(radio, '使用' + (i ? other : '本机') + art);
                box.append(line);
                box.onclick = (e) => {
                    if (!line.contains(e.target) && !line.hidden) radio.click();
                };
                pictures.push(line);
            });
            if (fill) saveImage.textContent = '补全' + (left.missingArt ? '本机' : other) + '头像';
            panel.append(saveImage);
        }
        async function saveArt() {
            const value = stats.querySelector('input:checked')?.value;
            if (!value || busy || !valid() || fresh()) return;
            if (
                !(await approve(
                    '将' +
                        (value === 'push' ? '本机' : other) +
                        '的' +
                        art +
                        '保存到' +
                        (value === 'push' ? other : '本机') +
                        '，只替换图片，其他设定保持不变。' +
                        (selected.size ? '尚未保存的字段选择将重置。' : ''),
                ))
            )
                return;
            busy = true;
            stats.inert = panel.inert = true;
            update();
            try {
                const result = await api(person ? 'personSave44' : 'picture431', {
                    ...request,
                    keys: [],
                    picture: true,
                    copy: false,
                    mode: value,
                    confirm: true,
                });
                if (valid()) await done(result);
            } catch (e) {
                note.textContent = e.message;
            } finally {
                busy = false;
                stats.inert = panel.inert = false;
                update();
            }
        }
        const fieldsOnly = diff.some((k) => k !== '@art') || person;
        if (!one && fieldsOnly)
            panel.append(
                el('b', world ? '条目同步' : card || person ? '设定同步' : '参数同步'),
                controls,
                extras,
                hint,
            );
        if (card || person)
            for (const name of new Set(
                [x, y].map((v) => (person ? v.lorebook : v['ext.world'])).filter(Boolean),
            )) {
                const book = rows.find((r) => r.id === 'worlds' && r.path === 'worlds/' + name + '.json');
                if (book) panel.append(button('查看关联世界书《' + name + '》', () => related(book)));
            }
        panel.append(tools, list);
        if (!one && !fieldsOnly) foot.replaceChildren();
        if (!one && fieldsOnly) foot.replaceChildren(el('small', '覆盖前自动备份'), submit);
        const raw = el('details');
        raw.append(el('summary', '查看原始数据'));
        raw.ontoggle = () => {
            if (raw.open && raw.childElementCount === 1)
                raw.append(el('pre', JSON.stringify({ 本机: left.fields, [other]: right.fields }, null, 2)));
        };
        more.append(raw);
        function update() {
            const to = mode === 'pull' ? '本机' : other;
            submit.disabled = busy || !selected.size;
            submit.textContent = (fresh() ? '新建到' : '同步到') + to + '（' + selected.size + '）';
        }
        function options() {
            extras.replaceChildren();
            if (person && target())
                extras.append(
                    checkbox('另存为新人设', copy, (v) => {
                        copy = v;
                        choose(mode, true);
                    }),
                );
            if (fresh() && source()['@art'])
                extras.append(
                    checkbox('一并传输头像', selected.has('@art'), (v) => {
                        if (v) selected.add('@art');
                        else selected.delete('@art');
                        update();
                    }),
                );
            if (person && source().lorebook) {
                const r = link(),
                    title = '《' + source().lorebook + '》';
                if (matches() && !r[mode === 'pull' ? 'a' : 'b'])
                    extras.append(
                        checkbox('一并传输世界书 ' + title, include, (v) => {
                            include = v;
                            if (v) selected.add('lorebook');
                            draw();
                        }),
                    );
                else if (matches() && !r.same) extras.append(el('small', title + ' 内容不同，请单独核对'));
                else extras.append(el('small', title + (matches() ? ' 已存在' : ' 未找到源文件，仅同步绑定名称')));
            }
        }
        function choose(next, retain = false) {
            if (busy) return;
            mode = next;
            selected.clear();
            if (!retain) copy = false;
            include = false;
            pull.setAttribute('aria-pressed', String(mode === 'pull'));
            push.setAttribute('aria-pressed', String(mode === 'push'));
            all = fresh() || !diff.some((k) => k !== '@art');
            for (const line of pictures) line.hidden = fresh();
            saveImage.hidden = fresh();
            if (fresh()) for (const k of Object.keys(source())) selected.add(k);
            hint.textContent = world
                ? '按编号匹配。勾选后同步完整条目，请核对标题。'
                : person
                  ? fresh()
                      ? source()['@art']
                          ? '取消勾选头像时使用酒馆默认头像。'
                          : '来源头像不可用，新建时使用酒馆默认头像。'
                      : '只同步所选设定，保留接收端头像、角色及聊天绑定。'
                  : card
                    ? '仅替换所选字段。列表整组替换，内嵌世界书按编号选择。'
                    : '仅替换所选参数。提示词列表和顺序分别整组替换。';
            options();
            draw();
        }
        function draw(focus) {
            const term = search.value.trim().toLowerCase();
            toggle.textContent = all ? '只看差异' : '显示全部';
            list.replaceChildren();
            const filtered = (all ? keys : visibleDiff)
                .filter((k) => k !== '@art')
                .filter(
                    (k) =>
                        !term ||
                        heading(k).toLowerCase().includes(term) ||
                        JSON.stringify([x[k], y[k]]).toLowerCase().includes(term),
                );
            let index = 0;
            const next = button('显示更多差异', () => page());
            function page() {
                next.remove();
                for (const k of filtered.slice(index, index + 36)) {
                    const l = x[k],
                        r = y[k],
                        equal = same(l, r),
                        row = el('div', '', 'lc-field'),
                        cb = el('input'),
                        body = el('details'),
                        head = el('summary', heading(k));
                    row.dataset.key = k;
                    cb.type = 'checkbox';
                    cb.setAttribute('aria-label', '同步 ' + heading(k));
                    cb.checked = selected.has(k);
                    cb.disabled =
                        one ||
                        !Object.hasOwn(source(), k) ||
                        (!fresh() && equal) ||
                        (fresh() && ['name', '@art'].includes(k));
                    cb.onchange = () => {
                        if (cb.checked) {
                            if (k === 'character_book')
                                for (const key of [...selected]) {
                                    if (key.startsWith('book:')) selected.delete(key);
                                }
                            if (k.startsWith('book:')) selected.delete('character_book');
                            selected.add(k);
                        } else {
                            selected.delete(k);
                            if (k === 'lorebook') {
                                include = false;
                                options();
                            }
                        }
                        if (k === 'character_book' || k.startsWith('book:'))
                            for (const node of list.querySelectorAll('.lc-field'))
                                node.firstChild.checked = selected.has(node.dataset.key);
                        update();
                    };
                    row.append(cb);
                    list.append(row);
                    const state = equal
                        ? '相同'
                        : l === undefined
                          ? '仅' + other
                          : r === undefined
                            ? '仅本机'
                            : '有修改';
                    const count = Array.isArray(l ?? r) && (!l || !r) ? ' · ' + (l ?? r).length + ' 条' : '';
                    if (!entry(k) || !l || !r || equal) head.append(el('small', state + count));
                    else if (!same(l.content, r.content)) head.append(el('small', '正文不同'));
                    else if (!same(l.key ?? l.keys, r.key ?? r.keys)) head.append(el('small', '关键词不同'));
                    if (entry(k)) {
                        row.classList.add('lc-world');
                        worldSummary(head, l, r, other);
                    }
                    if (k === 'character_book' && bookItems) head.append(el('small', '整本替换'));
                    body.append(head);
                    row.append(body);
                    body.ontoggle = () => {
                        if (body.open && body.childElementCount === 1) {
                            pretty(body, k, l, r, other, all, person);
                            if (body.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom)
                                row.scrollIntoView?.({ block: 'start' });
                        }
                    };
                    if (focus === k) body.open = true;
                }
                index += 36;
                if (index < filtered.length) list.append(next);
            }
            page();
            if (focus) {
                const node = [...list.children].find((n) => n.dataset.key === focus);
                node?.scrollIntoView?.({ block: 'nearest' });
            }
            if (!filtered.length) list.append(el('small', '没有匹配的项目'));
            update();
        }
        for (const k of visibleDiff.slice(0, 5)) {
            const chip = button(heading(k), () => {
                if (k === '@art') {
                    stats?.scrollIntoView?.({ block: 'center' });
                    return;
                }
                search.value = '';
                all = false;
                draw(k);
            });
            summary.append(chip);
        }
        if (visibleDiff.length > 5)
            summary.append(button('另 ' + (visibleDiff.length - 5) + ' 项', () => search.focus()));
        choose(mode);
        async function apply() {
            if (!valid() || busy || !selected.size) return;
            const picture = selected.has('@art'),
                keys = [...selected].filter((k) => k !== '@art'),
                to = mode === 'pull' ? '本机' : other;
            const dest = target(),
                destName =
                    person && !fresh()
                        ? ' · ' + dest.name + ' ' + (dest.title || '') + ' (' + dest.path.slice(9) + ')'
                        : '';
            const msg =
                (mode === 'pull' ? other : '本机') +
                ' → ' +
                to +
                destName +
                '\n' +
                (fresh()
                    ? '新建用户设定' + (picture ? '' : '（使用酒馆默认头像）')
                    : request.rel.split('/').pop()) +
                '\n' +
                [...selected].map(heading).slice(0, 8).join('、') +
                (selected.size > 8 ? '等 ' + selected.size + ' 项' : '') +
                (include ? '\n同时导入世界书《' + source().lorebook + '》' : '') +
                '\n确认同步？';
            if (!(await approve(msg, include ? link() : null)) || !valid()) return;
            busy = true;
            update();
            panel.inert = true;
            let bookSaved = false;
            try {
                if (include) {
                    await related(link(), mode);
                    bookSaved = true;
                    if (!valid()) throw Error('设备或选项已切换，请重新核对');
                }
                const result = await api(person ? 'personSave44' : picture ? 'picture431' : 'merge43', {
                    ...request,
                    keys,
                    picture,
                    copy,
                    mode,
                    confirm: true,
                });
                if (valid()) await done(result);
            } catch (e) {
                note.textContent = (bookSaved ? '世界书已保存。' : '') + e.message;
                note.scrollIntoView?.({ block: 'center' });
            } finally {
                busy = false;
                panel.inert = false;
                update();
            }
        }
    } catch (e) {
        onIssue('详情无法完整读取，整份覆盖可能替换未核对的内容。');
        note.textContent = e.message + ' · 请重新检查或使用更多操作';
    }
}
