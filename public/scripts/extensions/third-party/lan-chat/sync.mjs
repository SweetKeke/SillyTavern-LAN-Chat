// Older peers report only file differences. Never infer which side is newer.
export function renderImports({
    categories,
    group,
    kind,
    modal,
    el,
    btn,
    avatar,
    selected,
    choose,
    picked,
    submit,
}) {
    const list = modal.querySelector('aside div'),
        panel = modal.querySelector('article'),
        footer = modal.querySelector('footer');
    const search = modal.querySelector('aside input').value.toLowerCase().trim();
    const grouped = new Map();
    for (const cat of categories) {
        if (kind(cat.id) !== group || cat.id === 'regex') continue;
        for (const file of [...cat.items, ...cat.deleted.map((x) => ({ ...x, status: 'local' }))]) {
            if (!(file.path + ' ' + cat.label).toLowerCase().includes(search)) continue;
            const name =
                group === 0
                    ? file.path.split('/')[1]
                    : group === 1
                      ? file.name.replace(/\.(json|png)$/i, '')
                      : group === 2
                        ? file.name.replace(/\.json$/i, '')
                        : cat.label;
            if (!grouped.has(name)) grouped.set(name, []);
            grouped.get(name).push(file);
        }
    }
    const groups = [...grouped]
        .map(([name, files]) => ({ name, files: files.sort((a, b) => b.mtime - a.mtime) }))
        .sort((a, b) => b.files[0].mtime - a.files[0].mtime);
    const entry = groups.find((x) => x.name === selected) || groups[0];
    list.replaceChildren();
    panel.replaceChildren();
    const available = (file) => file.status !== 'local' && file.size <= 8388608;
    const count = el('small');
    const pull = btn('导入到本机', () => submit([...picked]), 'primary batch');
    const total = btn('全选筛选结果', () => toggle(groups.flatMap((x) => x.files)), 'batch');
    footer.append(total, count, pull);
    const eligible = groups.flatMap((x) => x.files).filter(available);
    const checks = new Map();
    function toggle(files) {
        const usable = files.filter(available);
        const all = usable.every((x) => picked.has(x.path));
        for (const x of usable)
            if (all) picked.delete(x.path);
            else picked.add(x.path);
        update();
    }
    function update() {
        count.textContent = '已选 ' + picked.size + ' 项';
        const groupButton = panel.querySelector('.file-tools button');
        if (groupButton)
            groupButton.textContent = entry.files.filter(available).every((x) => picked.has(x.path))
                ? '取消本组选中'
                : '全选本组';
        pull.disabled = !picked.size;
        total.disabled = !eligible.length;
        total.textContent =
            eligible.length && eligible.every((x) => picked.has(x.path)) ? '取消全选' : '全选筛选结果';
        for (const [file, box] of checks) box.checked = picked.has(file.path);
    }
    if (!entry) {
        list.append(el('p', '暂无匹配的差异'));
        panel.append(el('p', '此分类没有需要手动导入的内容。'));
        update();
        return;
    }
    for (const item of groups) {
        const row = el('div', '', 'row' + (entry === item ? ' selected' : ''));
        const b = btn('', () => choose(item.name));
        if (group === 0) avatar(b, item.files[0]);
        const body = el('div');
        const n = item.files.filter(available).length;
        body.append(el('b', item.name), el('small', n ? n + ' 项可导入' : '仅本机或超出限制'));
        b.append(body);
        row.append(b);
        list.append(row);
    }
    panel.append(btn('‹ 返回列表', () => modal.classList.remove('detail'), 'return'));
    const hero = el('div', '', 'hero');
    if (!group) avatar(hero, entry.files[0]);
    const heading = el('div');
    heading.append(el('h2', entry.name), el('small', entry.files.length + ' 项差异 · 手动导入'));
    hero.append(heading);
    panel.append(hero);
    const tools = el('div', '', 'file-tools');
    tools.append(el('b', !group ? '聊天存档' : '文件清单'));
    if (entry.files.some(available)) tools.append(btn('全选本组', () => toggle(entry.files)));
    panel.append(tools);
    for (const f of entry.files) {
        const row = el('label', '', 'file-row'),
            text = el('div');
        const status =
            f.status === 'local'
                ? '仅本机'
                : !available(f)
                  ? '超过 8 MiB'
                  : f.status === 'add'
                    ? '新增'
                    : '有差异';
        text.append(
            el('b', f.name.replace(/\.jsonl$/i, '')),
            el(
                'small',
                new Date(f.mtime).toLocaleString('zh-CN', { hour12: false }) +
                    ' · ' +
                    (f.size / 1024).toFixed(1) +
                    ' KB',
            ),
        );
        const box = el('input');
        box.type = 'checkbox';
        box.disabled = !available(f);
        box.onchange = () => toggle([f]);
        checks.set(f, box);
        row.append(box, text, el('span', status));
        panel.append(row);
    }
    update();
}
