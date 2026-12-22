import { comparePanel } from './compare.mjs?v=4.9.1';
import { installPreset, companion, portraits } from './assets.mjs?v=4.9.1';
import { pages, commands, mount } from './guide.mjs?v=4.9.1';
import { renderImports } from './sync.mjs?v=4.9.1';
const el = (tag, text = '', cls = '') =>
    Object.assign(document.createElement(tag), { textContent: text, className: cls });
const btn = (text, fn, cls = '') => Object.assign(el('button', text, cls), { type: 'button', onclick: fn });
const groups = [
    [0, '聊天进度'],
    [1, '角色卡'],
    [5, '用户设定'],
    [2, '世界书'],
    [6, '预设'],
    [7, '美化'],
    [3, '更多资源'],
    [4, '同步历史'],
];
const kind = (id) =>
    ({ chats: 0, characters: 1, personas: 5, worlds: 2, presets: 6, 'presets-other': 6, themes: 7 })[id] ?? 3;
const tab = String(Math.random());
export function dashboard({ api, context, peer, refresh }) {
    const launch = el('div', '', 'list-group-item flex-container flexGap5 lc-launch'),
        caption = el('span', '同步');
    launch.append(el('i', '', 'fa-solid fa-mobile-screen extensionsMenuExtensionButton'), caption);
    launch.onclick = open;
    launch.tabIndex = 0;
    launch.setAttribute('role', 'button');
    launch.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
        }
    };
    mount(launch, help);
    const modal = el('dialog', '', 'lc4');
    document.body.append(modal);
    modal.innerHTML = `<header><strong>同步</strong><button class="connection"></button><button class="guide" aria-label="首次使用指南" title="首次使用指南">?</button><span></span><button class="check" aria-label="检查更新" title="检查更新"><i class="fa-solid fa-rotate"></i> 检查更新</button><button class="preferences" aria-label="同步偏好"><i class="fa-solid fa-gear"></i></button><button class="exit" aria-label="关闭">×</button></header><nav></nav><small role="status"></small><main><aside><input type="search" placeholder="搜索角色或文件" aria-label="搜索"><div></div></aside><article></article></main><section hidden></section><footer></footer>`;
    const $ = (q) => modal.querySelector(q),
        notice = (t) => ($('small').textContent = t);
    const deviceBody = el('div'),
        deviceStatus = el('p'),
        devices = el('div');
    devices.append(deviceStatus, deviceBody);
    const other = /Android|iPhone|iPad/i.test(navigator.userAgent) ? '电脑' : '手机';
    let categories = [],
        version = 0,
        key = '',
        rows = [],
        current = '',
        group = 0,
        mode = 'manual',
        pending = false,
        seq = 0,
        legacy = false,
        token = 0;
    const picked = new Set();
    const here = other === '手机' ? '电脑' : '手机';
    let filter = 'all';
    const summary = el('div', '', 'lc-counts');
    $('small').after(summary);
    const buckets = [
        ['a', '仅' + here],
        ['b', '仅' + other],
        ['diff', '内容不同'],
        ['extra', '仅附加数据不同'],
        ['same', '内容相同'],
        ['blocked', '未核对'],
    ];
    function bucket(r) {
        return r.blocked ? 'blocked' : !r.a ? 'b' : !r.b ? 'a' : r.same ? 'same' : r.extra ? 'extra' : 'diff';
    }
    function drawSummary() {
        summary.replaceChildren();
        if (legacy || group === 4 || !rows.length) return;
        const scoped = rows.filter((r) => kind(r.id) === group);
        if (!scoped.length) return;
        const counts = { all: scoped.length };
        for (const r of scoped) counts[bucket(r)] = (counts[bucket(r)] || 0) + 1;
        if (!counts[filter]) filter = 'all';
        for (const [id, name] of [['all', '全部'], ...buckets]) {
            if (!counts[id]) continue;
            const b = btn(name + ' ' + counts[id], () => {
                filter = id;
                current = '';
                modal.classList.remove('detail');
                $('aside').scrollTop = 0;
                render();
            });
            b.setAttribute('aria-pressed', String(id === filter));
            summary.append(b);
        }
    }

    const pref = () => 'lan4.mode.' + key;
    const active = () => {
        const c = context(),
            avatar = c.characters?.[c.characterId]?.avatar;
        return avatar && c.chatId && !c.groupId
            ? 'chats/' + avatar.replace(/\.png$/i, '') + '/' + c.chatId + '.jsonl'
            : '';
    };
    let cursor,
        guided = false,
        ready = false,
        modern = false,
        personError = '',
        canPreview = false,
        canCompare = false,
        bothUpdated = false,
        canPicture = false,
        hasRefresh = false,
        monitor;
    const thumbs = portraits(api);
    async function poll() {
        const ctx = context();
        const busy =
            !!(ctx.streamingProcessor && !ctx.streamingProcessor.isFinished) ||
            !!document.querySelector('#stop_but:not([style*="display: none"])')?.offsetWidth;
        const result = await api('watch4', { tab, active: active(), busy, cursor });
        if (!result?.changes) return;
        await syncPeople(result.changes);
        const presetFiles = result.changes.filter((rel) => rel.toLowerCase().endsWith('.json'));
        let failed = 0;
        for (const rel of presetFiles) {
            try {
                installPreset(context(), rel, await api('preset42', { rel }));
            } catch {
                failed++;
            }
        }
        if (failed) globalThis.toastr?.warning('预设已保存，有 ' + failed + ' 项需刷新网页后显示。');
        else if (presetFiles.length)
            globalThis.toastr?.success('已更新 ' + presetFiles.length + ' 项预设，当前选择保持不变');
        if (result.changes.some((x) => x.startsWith('characters/')) && !busy && !active() && !ctx.groupId) {
            try {
                await ctx.getCharacters?.();
            } catch {
                globalThis.toastr?.info('角色卡已保存，刷新网页后可查看');
            }
        }
        cursor = result.revision;
        if (
            modal.open &&
            group === 0 &&
            !pending &&
            !streaming &&
            result.changes.some((x) => x.startsWith('chats/'))
        )
            setTimeout(() => {
                if (modal.open && group === 0 && !pending && !streaming) check(true, true);
            }, 0);
    }
    function watch() {
        if (!monitor) monitor = poll().finally(() => (monitor = null));
        return monitor;
    }

    const label = (status) => ($('.connection').textContent = key ? other + ' · ' + status : '配对设备');
    const error = (e) => notice(e.message || String(e));
    function panel(title, body) {
        const d = el('dialog', '', 'lc4 lc-sub'),
            head = el('header');
        head.append(
            el('strong', title),
            el('span'),
            btn('×', () => d.close()),
        );
        d.append(head, body);
        (modal.open ? modal : document.body).append(d);
        d.onclose = () => d.remove();
        d.showModal();
        return d;
    }
    function issues(row) {
        if (!row) return [];
        const reasons = [];
        for (const [device, item] of [
            [here, row.a],
            [other, row.b],
        ]) {
            if (item?.artIssue)
                reasons.push(
                    device + ' · ' + item.artIssue + '。同步文字不会修复头像，新建时无图将使用默认头像。',
                );
        }
        if (row.previewIssue) reasons.push(row.previewIssue);
        if (row.detailIssue) reasons.push(row.detailIssue);
        if (row.review) reasons.push('自动续聊未通过，手动覆盖可能丢失另一端的进度。');
        if (row.extra) reasons.push('两端正文相同，覆盖会替换原有设置、备选回复等附加信息。');
        if (row.a?.warning || row.b?.warning) reasons.push('文件存在异常，请核对后再同步。');
        return reasons;
    }
    function report(row, message, field = 'previewIssue') {
        if (!row || row.blocked) return;
        row[field] = message;
        if (row.statusNode?.isConnected) row.statusNode.textContent = status(row);
        if (row.noteNode?.isConnected) {
            row.noteNode.textContent = issues(row).join(' ');
            row.noteNode.hidden = false;
        }
    }
    async function inspectBeforeWrite(row) {
        if (
            !row ||
            row.blocked ||
            row.inspected ||
            !bothUpdated ||
            !(row.id === 'characters' || row.id === 'worlds' || (modern && row.id.startsWith('presets')))
        )
            return;
        try {
            await api('details43', args(row));
            row.inspected = true;
        } catch (e) {
            if (
                /校验失败|损坏|数据不完整|不是 PNG|无效的 PNG|无法识别角色卡|资源格式异常|已变化|不是有效|Unexpected token|JSON at position|invalid json/i.test(
                    e.message,
                )
            ) {
                row.blocked = true;
                row.invalidReason = '文件无法验证，请先重新检查。';
                throw Error(row.path + ' · ' + row.invalidReason);
            }
            report(row, '详情无法完整读取，整份覆盖可能替换未核对的内容。', 'detailIssue');
        }
    }
    function riskDialog(message, items, batchMode = false) {
        const risky = items.filter((r) => issues(r).length);
        if (!risky.length) return Promise.resolve(confirm(message) ? 'all' : null);
        return new Promise((resolve) => {
            const box = el('div', '', 'lc-risk'),
                d = panel('检测到异常', box);
            let choice;
            d.onclose = () => {
                d.remove();
                resolve(choice);
            };
            const pick = (v) => {
                choice = v;
                d.close();
            };
            box.append(el('p', message), el('b', risky.length + ' 项需要确认'));
            const list = el('div', '', 'lc-risk-list');
            for (const row of risky) list.append(el('b', row.path), el('p', issues(row).join('\n')));
            const buttons = el('div', '', 'lc-risk-actions'),
                cancel = btn('取消', () => pick(null));
            buttons.append(cancel);
            if (batchMode) {
                const skip = btn(
                    '跳过异常项（' + (items.length - risky.length) + ' 项可导入）',
                    () => pick('skip'),
                    'primary',
                );
                skip.disabled = risky.length === items.length;
                buttons.append(skip);
            }
            buttons.append(btn(batchMode ? '仍导入全部' : '继续同步', () => pick('all')));
            box.append(list, buttons);
            (buttons.querySelector('.primary:not(:disabled)') ?? cancel).focus();
        });
    }
    async function allowSave(row, message, book) {
        const targets = book ? [row, book] : [row];
        if (targets.some((r) => r.blocked)) {
            notice('存在无法同步的文件，请重新核对');
            return false;
        }
        const id = key,
            n = token;
        if (book) {
            try {
                await inspectBeforeWrite(book);
            } catch (e) {
                notice(e.message);
                return false;
            }
        }
        const choice = await riskDialog(message, targets);
        return choice === 'all' && id === key && n === token && modal.open;
    }
    function chatDetails(container, row, n) {
        const area = el('div', '', 'lc-chat-diff'),
            summary = el('small', '按消息顺序比较，两端只读，不会覆盖聊天。'),
            list = el('div');
        let skip = 0;
        const load = btn('逐条对比聊天', async () => {
            load.disabled = true;
            summary.textContent = '正在分块读取两端聊天，文件较大时需要一些时间…';
            try {
                const result = await api('chatDiff491', { ...args(row), skip });
                if (n !== token || !modal.open) return;
                if (!Array.isArray(result.rows)) throw Error('请更新本机同步服务并重启酒馆');
                summary.textContent = result.total
                    ? '共 ' +
                      result.total +
                      ' 处记录不同' +
                      (result.firstMessage
                          ? ' · 首条差异在第 ' + result.firstMessage + ' 条消息'
                          : ' · 仅聊天头信息不同')
                    : '逐条数据一致，仅文件格式、换行或字段顺序不同。';
                for (const diff of result.rows) {
                    const item = el('details');
                    const direction = diff.only === 'local' ? '本机' : other;
                    const title =
                        (diff.index ? '第 ' + diff.index + ' 条' : '聊天头信息') +
                        ' · ' +
                        (diff.only
                            ? '仅' + direction + '有'
                            : diff.fields[0].key + (diff.total > 1 ? ' 等 ' + diff.total + ' 项' : ''));
                    item.append(el('summary', title));
                    item.open = !list.childElementCount || diff.index === result.firstMessage;
                    if (diff.only) item.append(el('p', diff.text));
                    else {
                        for (const field of diff.fields) {
                            item.append(
                                el('b', field.key + (field.at > 1 ? ' · 第 ' + field.at + ' 个字符起不同' : '')),
                            );
                            const pair = el('div', '', 'lc-pair');
                            for (const [device, value] of [
                                ['本机', field.left],
                                [other, field.right],
                            ]) {
                                const side = el('div');
                                side.append(el('small', device));
                                const otherValue = device === '本机' ? field.right : field.left;
                                let start = 0,
                                    end = 0;
                                while (
                                    start < Math.min(value.length, otherValue.length) &&
                                    value[start] === otherValue[start]
                                )
                                    start++;
                                while (
                                    end < Math.min(value.length, otherValue.length) - start &&
                                    value.at(-end - 1) === otherValue.at(-end - 1)
                                )
                                    end++;
                                side.append(
                                    value.slice(0, start),
                                    el('mark', value.slice(start, value.length - end) || '∅'),
                                    value.slice(value.length - end),
                                );
                                pair.append(side);
                            }
                            item.append(pair);
                        }
                        if (diff.total > diff.fields.length) item.append(el('small', '此条仅展示前 12 项差异。'));
                    }
                    list.append(item);
                }
                skip += result.rows.length;
                load.textContent = '继续查看差异';
                load.hidden = skip >= result.total;
            } catch (e) {
                if (n !== token) return;
                summary.textContent = '无法完成逐条比较，请确认本机服务已更新。' + e.message;
                report(row, '逐条比较失败，无法确认具体差异，覆盖前请核对原聊天。', 'detailIssue');
            } finally {
                load.disabled = false;
            }
        });
        area.append(
            summary,
            list,
            load,
            el('small', '按序号核对，插入或删除可能使后续消息错位。长内容仅展示差异附近的片段。'),
        );
        container.append(area);
    }

    function settings() {
        if (!key) return manage();
        const box = el('div'),
            d = panel('同步偏好', box);
        box.append(el('p', '仅对本浏览器与当前设备生效。'));
        for (const [id, title, detail] of [
            ['manual', '手动选择', '打开面板时检查，自己决定传输什么。'],
            ['notify', '更新提醒', '页面打开时每 5 分钟检查，显示差异角标，不传输文件内容。'],
            [
                'auto',
                '自动接收续聊',
                '每 5 分钟检查，仅接收已建立相同版本、对方只追加消息的聊天。打开中的存档、分叉、新文件及资源仍需手动处理。两端均启用才会双向自动接收。',
            ],
        ]) {
            const row = el('label'),
                input = el('input');
            input.type = 'radio';
            input.name = 'syncMode';
            input.value = id;
            input.checked = mode === id;
            row.append(input, ' ' + title, el('small', detail));
            box.append(row);
        }
        box.append(
            btn(
                '保存',
                () => {
                    mode = box.querySelector(':checked').value;
                    localStorage.setItem(pref(), mode);
                    d.close();
                    notice('已保存同步偏好');
                    if (mode !== 'manual') check(false);
                },
                'primary',
            ),
        );
    }
    function manage() {
        if (!devices.isConnected) {
            const d = panel('设备管理', devices);
            refresh();
            d.addEventListener('close', () => {
                if (modal.open)
                    refresh().then(() => {
                        if (key) check(false);
                    });
            });
        }
    }
    function help() {
        const box = el('div', '', 'guide-content'),
            d = panel('使用指南', box);
        d.classList.add('lc-guide');
        d.querySelector('header button').setAttribute('aria-label', '关闭指南');
        function page(n) {
            const info = pages[n],
                body = el('div', '', 'guide-body'),
                foot = el('footer');
            const tabs = el('div', '', 'guide-tabs');
            pages
                .map((p) => p.tab)
                .forEach((name, i) => {
                    const button = btn(name, () => page(i));
                    button.setAttribute('aria-pressed', String(i === n));
                    tabs.append(button);
                });
            body.append(el('h2', info.title));
            if (!n)
                body.append(
                    el(
                        'p',
                        version
                            ? ready
                                ? '✓ 本机同步服务已就绪'
                                : '本机同步服务已启用，可更新至 4.4'
                            : '未连接到本机同步服务。请检查配置、插件文件和启动日志。',
                    ),
                );
            const list = el('ol');
            for (const [heading, desc] of info.steps) {
                const row = el('li');
                row.append(el('b', heading), el('p', desc));
                list.append(row);
            }
            body.append(list);
            const faq = el('details');
            faq.append(el('summary', info.faq[0]), el('p', info.faq[1]));
            body.append(faq);
            if (!n) commands(body);
            foot.append(
                btn(n === 2 ? '返回配对' : '下一步', () => page(n === 2 ? 1 : n + 1)),
                btn(
                    !version ? '重新检查' : n === 2 && key ? '同步偏好' : '设备管理',
                    async () => {
                        if (!version) {
                            await refresh();
                            page(version ? (key ? 2 : 1) : 0);
                            return;
                        }
                        d.close();
                        if (n === 2 && key) settings();
                        else manage();
                    },
                    'primary',
                ),
            );
            box.replaceChildren(tabs, body, foot);
        }
        page(!version ? 0 : key ? 2 : 1);
    }

    function changed(info) {
        if (info) {
            version = info.version || 0;
            ready = !!info.features44;
            hasRefresh = !!info.resources42;
            if (cursor === undefined) cursor = info.revision;
        }
        const id = peer()?.id || '';
        if (id !== key || !id) {
            modal.classList.remove('detail');
            key = id;
            filter = 'all';
            rows = [];
            current = '';
            picked.clear();
            mode = localStorage.getItem(pref()) || 'manual';
            legacy = false;
            seq++;
            token++;
            caption.textContent = '同步';
            label('待检查');
            if (modal.open) render();
            if (id && (modal.open || mode !== 'manual')) check(false);
        }
        if (info?.error) notice(info.error);
        if ((!key || !version) && !modal.querySelector('.lc-sub') && modal.open && !guided) {
            guided = true;

            help();
        }
    }
    function open() {
        modal.showModal();
        render();
        if (!key || !version) refresh();
        else check(false);
    }
    $('.connection').onclick = manage;
    $('.guide').onclick = help;
    $('.preferences').onclick = settings;
    $('.exit').onclick = () => modal.close();
    $('.check').onclick = () => check(false);
    $('aside input').oninput = render;
    groups.forEach(([id, title]) =>
        $('nav').append(
            btn(title, () => {
                group = id;
                filter = 'all';
                $('aside').scrollTop = 0;
                current = '';
                picked.clear();
                $('aside input').value = '';
                modal.classList.remove('detail');
                render();
            }),
        ),
    );
    const args = (r) => ({ peer: key, rel: r.path, mine: r.a?.hash ?? null, theirs: r.b?.hash ?? null });
    const base = (r) => 'lan4.base.' + key + ':' + r.path;
    let streaming = false,
        canPushCopy = false,
        compatible = false;
    const progress = el('progress');
    progress.hidden = true;
    progress.setAttribute('aria-label', '文件传输进度');
    $('small').after(progress);
    async function move(r, req) {
        if (streaming) throw Error('已有文件传输中');
        const size = (req.mode.startsWith('push') ? r.a : r.b).size;
        if (!compatible) {
            if (Math.max(r.a?.size || 0, r.b?.size || 0) > 8 * 1024 * 1024)
                throw Error('大文件需要双方更新至 4.1 并重启酒馆');
            return api('transfer4', req);
        }
        streaming = true;
        progress.hidden = false;
        progress.max = size;
        progress.value = 0;
        const mb = (n) => (n / 1048576).toFixed(2);
        const show = (n) =>
            notice(
                r.path.split('/').pop() +
                    ' · ' +
                    mb(n) +
                    ' / ' +
                    mb(size) +
                    ' MiB · ' +
                    Math.floor((n / size) * 100) +
                    '%',
            );
        show(0);
        try {
            let offset;
            for (;;) {
                if (req.peer !== key || (req.mode === 'auto' && mode !== 'auto')) throw Error('传输已暂停');
                const res = await api('step41', { ...req, size, offset });
                if (res.size !== size || !(res.offset > (offset ?? 0)) || res.offset > size)
                    throw Error('进度异常，请重新检查');
                progress.value = res.offset;
                show(res.offset);
                if (res.rel) return res;
                offset = res.offset;
            }
        } catch (e) {
            throw Error(e.message + ' · 核对后再次点击同一操作可继续传输');
        } finally {
            progress.hidden = true;
            streaming = false;
        }
    }

    async function check(background, readOnly = false) {
        if (pending || streaming) return;
        if (!key) {
            notice('请先打开设备菜单进行配对');
            return;
        }
        const run = ++seq;
        pending = true;
        const target = key;
        try {
            label('连接中');
            if (!background) notice('正在核对两端内容…');
            if (version !== 4) throw Error('旧版');
            await watch();
            if (target !== key) return;
            const { local, other: remote } = await api('catalog4', { peer: key, features44: true });
            if (run !== seq) return;
            canPushCopy = !!(local.pushCopy && remote.pushCopy);
            modern = !!(local.features44 && remote.features44);
            personError =
                local.peopleError ||
                remote.peopleError ||
                (!modern ? '用户设定需要两端升级至 4.4 并重启酒馆。' : '');
            canCompare = !!local.details43;
            bothUpdated = canCompare && remote.details43;
            canPicture = local.picture431 && remote.picture431;
            canPreview = !!(local.resources42 && remote.resources42);
            compatible = local.chunkSize === 5242880 && remote.chunkSize === 5242880;
            if (!Array.isArray(local.items) || !Array.isArray(remote.items))
                throw Error('设备清单不完整，请重新检查');
            const map = new Map();
            for (const [items, side] of [
                [local.items, 'a'],
                [remote.items, 'b'],
            ])
                for (const item of items) {
                    const row = map.get(item.path) || { id: item.id, path: item.path };
                    row[side] = item;
                    map.set(item.path, row);
                }
            rows = [...map.values()].sort(
                (x, y) => Math.max(y.a?.mtime || 0, y.b?.mtime || 0) - Math.max(x.a?.mtime || 0, x.b?.mtime || 0),
            );
            let received = 0;
            for (const r of rows) {
                if (run !== seq) return;
                r.blocked =
                    r.a?.blocked ||
                    r.b?.blocked ||
                    (!compatible && Math.max(r.a?.size || 0, r.b?.size || 0) > 8388608);
                r.blocked = !!(r.blocked || (r.a && !r.a.hash) || (r.b && !r.b.hash));
                r.same = !!(!r.blocked && r.a && r.b && r.a.hash === r.b.hash);
                if (r.id !== 'chats' || r.blocked) continue;
                r.extra = !r.same && !!r.a?.bodyHash && r.a.bodyHash === r.b?.bodyHash && r.a.count === r.b.count;
                if (r.same) {
                    if (localStorage.getItem(base(r)) !== r.a.hash) localStorage.setItem(base(r), r.a.hash);
                    continue;
                }
                if (!r.a || !r.b) {
                    localStorage.removeItem(base(r));
                    continue;
                }
                if (
                    !readOnly &&
                    !issues(r).length &&
                    mode === 'auto' &&
                    r.a.hash === localStorage.getItem(base(r)) &&
                    r.b.count > r.a.count &&
                    !r.a.active &&
                    !r.b.active &&
                    active() !== r.path &&
                    Date.now() - r.b.mtime > 15000
                ) {
                    try {
                        await watch();
                        if (run !== seq || mode !== 'auto') return;
                        const preview = await api(compatible ? 'preview41' : 'transfer4', {
                            ...args(r),
                            mode: 'preview',
                        });
                        if (preview.state !== 'ahead' || run !== seq || mode !== 'auto' || issues(r).length) {
                            r.review = true;
                            continue;
                        }
                        const plan = companion(rows, r, 'pull');
                        if (plan.problem || !(await chatLinks(r, false, plan, true))) {
                            r.review = true;
                            continue;
                        }
                        if (run !== seq || mode !== 'auto') return;
                        const result = await move(r, { ...args(r), mode: 'auto', baseline: r.a.hash });
                        if (run !== seq) return;
                        if (result.rel) {
                            received++;
                            r.a = r.b;
                            r.same = true;
                            localStorage.setItem(base(r), r.b.hash);
                        }
                    } catch {
                        r.review = true;
                    }
                }
            }
            legacy = false;
            label('在线');
            picked.clear();
            const skipped = rows.filter((r) => r.blocked).length;
            const extraCount = rows.filter((r) => r.extra).length;
            const count = rows.filter((r) => !r.same && !r.blocked && !r.extra).length;
            caption.textContent = '同步' + (mode !== 'manual' && count ? '  • ' + count : '');
            notice(
                (received ? '已自动接收 ' + received + ' 条存档 · ' : '') +
                    (!rows.length
                        ? '未读取到可比较的文件'
                        : (count
                              ? '全部分类 · ' + count + ' 项差异'
                              : extraCount
                                ? '未发现其他差异'
                                : skipped
                                  ? '暂无已确认的差异'
                                  : '已核对的 ' + rows.length + ' 个文件内容相同') +
                          (extraCount ? ' · ' + extraCount + ' 项仅附加数据不同' : '') +
                          (skipped ? ' · ' + skipped + ' 项未核对' : '')),
            );
            if (modal.open) render();
        } catch (e) {
            if (run !== seq) return;
            label('未连接');
            rows = [];
            picked.clear();

            if (/旧版|未知操作/.test(e.message)) {
                try {
                    const response = await api('compare', { peer: target });
                    if (run !== seq) return;
                    categories = response.categories || [];
                    legacy = true;
                    picked.clear();
                    label('在线');
                    notice(
                        (version === 4 ? '对方' : '本机') +
                            '仍在运行旧版服务 · 当前仅支持手动导入，请更新插件并重启对应酒馆。',
                    );
                    if (modal.open) render();
                } catch (err) {
                    if (run === seq) {
                        legacy = false;
                        notice(err.message + ' · 请确认两端酒馆已启动');
                        if (modal.open) render();
                    }
                }
            } else {
                legacy = false;
                notice(e.message + ' · 请检查同一局域网、手机后台及 VPN 直连设置');
                if (modal.open) render();
            }
        } finally {
            pending = false;
            if (run !== seq && key) check(false);
        }
    }
    const displayName = (r) =>
        r.id === 'personas'
            ? (r.a || r.b).name
            : r.path
                  .split('/')
                  .pop()
                  .replace(/\.(png|json)$/i, '');
    const subtitle = (r) =>
        r.id === 'personas'
            ? [(r.a || r.b).title, r.path.slice(9, -4)].filter(Boolean).join(' · ')
            : {
                  characters: '角色卡',
                  worlds: '世界书',
                  presets: '对话预设',
                  'presets-other': '预设',
                  themes: '主题',
                  prompts: '提示词',
                  quickreplies: '快速回复',
                  groups: '群聊',
              }[r.id] || '资源';
    let matched;
    function matchPerson(a, r, n) {
        const side = r.a ? 'b' : 'a',
            select = el('select');
        select.setAttribute('aria-label', '手动匹配');
        select.add(new Option('手动匹配' + (side === 'a' ? '本机' : other) + '人设 · 默认按头像文件名', ''));
        for (const row of rows.filter((row) => row.id === 'personas' && row[side] && !row.blocked)) {
            const x = row[side];
            select.add(new Option([x.name, x.title, x.path.slice(9)].filter(Boolean).join(' · '), x.path));
        }
        if (matched?.r === r) select.value = matched.item.path;
        select.onchange = () => {
            const item = rows.find((v) => v.id === 'personas' && v.path === select.value)?.[side];
            matched = item ? { r, item } : null;
            current = r.path;
            render();
        };
        a.append(select);
        if (matched?.r === r) {
            r = { ...r, [side]: matched.item, same: false };
        }
        return r;
    }
    async function syncPeople(changes) {
        const people = changes.filter((rel) => rel.startsWith('personas/'));
        if (!people.length) return;
        try {
            const power = context().powerUserSettings;
            const mod = await import('/scripts/personas.js');
            for (const rel of people) {
                const name = rel.slice(9),
                    { name: label, ...meta } = await api('personLocal44', { rel });
                power.personas[name] = label;
                power.persona_descriptions[name] = { ...power.persona_descriptions[name], ...meta };
                if (mod.user_avatar === name) {
                    power.persona_description = meta.description;
                    for (const k of ['position', 'depth', 'role', 'lorebook'])
                        power['persona_description_' + k] = meta[k];
                    if (context().name1 !== label)
                        (await import('/script.js')).setUserName(label, { toastPersonaNameChange: false });
                    mod.setPersonaDescription();
                }
            }
            await mod.getUserAvatars(true);
        } catch {
            globalThis.toastr?.warning('人设已保存，请刷新网页查看。');
        }
    }

    function render() {
        thumbs.clear();
        const n = ++token;
        drawSummary();
        $('main').hidden = group === 4;
        $('section').hidden = !$('main').hidden;
        $('footer').replaceChildren();
        const nav = $('nav');
        [...nav.children].forEach((x, i) => {
            const active = groups[i][0] === group;
            const newlyActive = active && !x.classList.contains('chosen');
            x.classList.toggle('chosen', active);
            x.setAttribute('aria-pressed', String(active));
            if (newlyActive && nav.clientWidth) {
                const box = x.getBoundingClientRect(),
                    frame = nav.getBoundingClientRect();
                if (box.left < frame.left || box.right > frame.right)
                    nav.scrollLeft += box.left - frame.left + (box.width - frame.width) / 2;
            }
        });
        if (group === 4 && version !== 4) {
            $('section').textContent = '本机酒馆服务升级到 4.1 后可查看同步历史。';
            return;
        }
        if (group === 4) {
            history(n);
            return;
        }
        if (legacy) {
            renderImports({
                categories,
                group,
                kind,
                modal,
                el,
                btn,
                avatar,
                selected: current,
                picked,
                choose(name) {
                    current = name;
                    modal.classList.add('detail');
                    render();
                },
                submit: async (paths) => {
                    if (
                        !paths.length ||
                        streaming ||
                        pending ||
                        !confirm('导入所选 ' + paths.length + ' 项？同名文件会被覆盖，请先确认进度。')
                    )
                        return;
                    const id = key;
                    streaming = true;
                    notice('正在导入…');
                    try {
                        const result = await api('pull', { peer: id, paths });
                        streaming = false;
                        if (key !== id) return;
                        await check(false);
                        notice(
                            '已导入 ' +
                                result.done.length +
                                ' 项' +
                                (result.failed.length
                                    ? ' · ' + result.failed.length + ' 项失败：' + result.failed[0].error
                                    : ''),
                        );
                    } catch (e) {
                        error(e);
                    } finally {
                        streaming = false;
                    }
                },
            });
            return;
        }
        const list = $('aside div'),
            article = $('article');
        list.replaceChildren();
        article.replaceChildren();
        article.scrollTop = 0;
        const filtered = rows.filter(
            (r) =>
                kind(r.id) === group &&
                (filter === 'all' || bucket(r) === filter) &&
                [r.path, r.a?.name, r.a?.title, r.b?.name, r.b?.title]
                    .join(' ')
                    .toLowerCase()
                    .includes($('aside input').value.toLowerCase()),
        );
        const selected =
            filtered.find((r) => r.path === current) || filtered.find((r) => r.path === active()) || filtered[0];
        if (!selected) {
            article.textContent =
                group === 5 && personError
                    ? personError
                    : key
                      ? '暂无匹配内容'
                      : '打开顶部设备菜单开始配对，或点 ? 查看教程。';
            list.textContent = article.textContent;
            return;
        }
        current = selected.path;
        for (const r of filtered) {
            const line = el('div', '', 'row' + (r === selected ? ' selected' : ''));
            if (group && group !== 5 && !r.same && !r.blocked && r.b) {
                const cb = el('input');
                cb.type = 'checkbox';
                cb.checked = picked.has(r);
                cb.onchange = () => {
                    if (cb.checked) picked.add(r);
                    else picked.delete(r);
                    batch();
                };
                line.append(cb);
            }
            const b = btn('', () => {
                current = r.path;
                modal.classList.add('detail');
                render();
            });
            if (group === 0 || group === 1 || group === 5) avatar(b, r);
            const body = el('div');
            body.append(
                el('b', group ? displayName(r) : r.path.split('/')[1]),
                el('small', group ? subtitle(r) : r.path.split('/').pop().slice(0, -6)),
                el('small', status(r)),
            );
            r.statusNode = body.lastElementChild;
            b.append(body);
            line.append(b);
            list.append(line);
        }
        detail(selected, n).catch(error);
    }
    function problems(r) {
        const issues = [];
        for (const [device, item] of [
            [here, r.a],
            [other, r.b],
        ]) {
            if (!item) continue;
            if (item.blocked || !item.hash)
                issues.push(
                    device +
                        ' · ' +
                        (item.reason ||
                            (r.id === 'personas'
                                ? '无法核对头像，请检查对应的 PNG 文件'
                                : '无法核对文件，请更新同步服务后重试')),
                );
            else if (!compatible && item.size > 8388608)
                issues.push(device + ' · 文件超过旧版传输限制，请更新两端同步服务并重启酒馆。');
        }
        return issues;
    }
    function status(r) {
        if (r.blocked) return '无法同步 · ' + (r.invalidReason || problems(r)[0] || '无法核对');
        if (r.previewIssue || r.detailIssue || r.review || r.a?.warning || r.b?.warning)
            return '可同步 · 请先核对';
        if (r.extra) return '聊天正文相同 · 附加数据不同';
        if (r.id === 'personas' && !r.blocked && (r.a?.artIssue || r.b?.artIssue))
            return (r.same ? '设定相同' : !r.a ? '仅' + other : !r.b ? '仅' + here : '待对比') + ' · 头像异常';
        return r.blocked
            ? problems(r)[0] || '未核对'
            : r.same
              ? '此文件内容相同'
              : !r.a
                ? '仅' + other
                : !r.b
                  ? '仅' + here
                  : r.review
                    ? '需手动核对'
                    : r.diff || '内容不同';
    }
    function avatar(parent, r, side) {
        const person = r.id === 'personas';
        const cardTab = person || r.path.startsWith('characters/');
        const rel = cardTab ? r.path : 'characters/' + r.path.split('/')[1] + '.png';
        if (!/^(characters|personas)\/[^/]+\.png$/i.test(rel)) return;
        const item = cardTab ? r : rows.find((x) => x.path === rel);
        const name = rel.split('/')[1];
        // Explicit side previews always show the original, even for placeholders.
        const remote = side === 'b' || (!side && (!item?.a || (person && item.a.artIssue)) && !!item?.b?.hash);
        if (person && item[remote ? 'b' : 'a']?.artIssue) {
            parent.append(el('span', String(item[remote ? 'b' : 'a'].name || '？').slice(0, 1), 'monogram'));
            return;
        }
        const img = el('img');
        img.alt = (remote ? other : '本机') + '卡面 · ' + name;
        img.loading = 'lazy';
        img.title = remote ? other + ' · ' + name : '本机 · ' + name;
        img.onerror = () => {
            if (item && img.isConnected)
                report(item, '图片预览失败，无法确认头像显示效果。传输原图后可能仍无法显示。');
            img.replaceWith(el('span', name.slice(0, 1), 'monogram'));
        };
        parent.append(img);
        if (remote) {
            if (!canPreview || !item?.b?.hash) {
                img.onerror();
                return;
            }
            thumbs.show(img, { peer: key, rel: item.b.path || rel, hash: person ? item.b.art : item.b.hash });
        } else {
            const localUrl =
                '/thumbnail?type=' +
                (person ? 'persona' : 'avatar') +
                '&file=' +
                encodeURIComponent(person && item.a ? item.a.path.slice(9) : name) +
                '&v=' +
                (item?.a?.hash || '');
            if (
                !side &&
                canCompare &&
                canPreview &&
                item?.a?.hash &&
                item.b?.hash &&
                !item.b.artIssue &&
                !item.same
            ) {
                img.addEventListener('load', () => {
                    if (img.src.startsWith('data:')) img.alt = img.title = other + '卡面 · ' + name;
                });
                thumbs.show(img, {
                    peer: key,
                    rel: item.b.path || rel,
                    hash: person ? item.b.art : item.b.hash,
                    localRel: item.a.path || rel,
                    localHash: person ? item.a.art : item.a.hash,
                    localUrl,
                });
            } else img.src = localUrl;
        }
    }

    function batch() {
        $('footer .batch')?.remove();

        if (picked.size)
            $('footer').prepend(
                btn(
                    '导入所选 ' + picked.size + ' 项',
                    async () => {
                        const id = key,
                            run = seq,
                            selected = [...picked],
                            errors = [];
                        if (streaming || pending || !selected.length) return;
                        try {
                            for (const row of selected) {
                                if (id !== key || run !== seq) return;
                                await inspectBeforeWrite(row);
                            }
                        } catch (e) {
                            notice(e.message);
                            return;
                        }
                        if (id !== key || run !== seq) return;
                        const choice = await riskDialog(
                            '导入所选 ' + selected.length + ' 项资源到本机，同名文件将先备份再覆盖。',
                            selected,
                            true,
                        );
                        if (!choice || id !== key || run !== seq || !modal.open) return;
                        const items = selected.filter(
                            (r) => !r.blocked && (choice === 'all' || !issues(r).length),
                        );
                        const approved = new Map(items.map((r) => [r, issues(r).join()]));
                        let skipped = selected.length - items.length;
                        for (const r of items) {
                            if (id !== key || run !== seq) break;
                            if (issues(r).join() !== approved.get(r)) {
                                skipped++;
                                continue;
                            }
                            try {
                                await move(r, { ...args(r), mode: 'pull', confirm: true });
                            } catch (e) {
                                errors.push(r.path + ' ' + e.message);
                            }
                        }
                        await check(false);
                        if (errors.length || skipped) notice('已跳过 ' + skipped + ' 项 · ' + errors.join(' · '));
                    },
                    'batch',
                ),
            );
    }
    async function detail(r, n) {
        const a = $('article'),
            foot = $('footer'),
            chat = !group;
        a.append(btn('‹ 返回列表', () => modal.classList.remove('detail'), 'return'));
        const hero = el('div', '', 'hero');
        const person = group === 5;
        if (person && !r.blocked) r = matchPerson(a, r, n);
        if (chat || group === 1 || person) avatar(hero, r);
        const title = el('div');
        title.append(
            el('h2', chat ? r.path.split('/')[1] : displayName(r)),
            el('small', chat ? r.path.split('/').pop().slice(0, -6) : subtitle(r)),
        );
        hero.append(title);
        a.append(hero);
        if (r.blocked) {
            title.append(el('b', '无法同步'));
            for (const issue of problems(r)) a.append(el('p', issue, 'card-note'));
            a.append(el('small', r.path));
            if (person)
                a.append(el('p', '请在对应设备的「用户设定管理」检查头像。若原图丢失，请重新上传后再检查。'));
            return;
        }
        const size = (x) => (!x ? '暂无' : chat ? x.count + ' 条' : Math.ceil(x.size / 1024) + ' KB');
        const stats = el('div', '', 'stats');
        stats.append(el('div', '本机 · ' + size(r.a)), el('div', other + ' · ' + size(r.b)));
        if (person || (group === 1 && /^characters\/[^/]+\.png$/i.test(r.path))) {
            if (person)
                for (const [i, item] of [r.a, r.b].entries())
                    if (item)
                        stats.children[i].textContent =
                            (i ? other : '本机') + ' · ' + item.name + ' ' + (item.title || '');
            if (r.a) avatar(stats.children[0], r, 'a');
            if (r.b) avatar(stats.children[1], r, 'b');
            stats.classList.add('card-stats');
        }
        a.append(stats);
        r.noteNode = el('p', issues(r).join(' '), 'card-note');
        r.noteNode.hidden = !issues(r).length;
        a.append(r.noteNode);
        if (group === 1 && r.b && !canPreview)
            a.append(el('small', '远端预览需要两端更新同步服务至 4.2 并重启酒馆。'));
        if (r.id === 'presets' && !hasRefresh) a.append(el('small', '当前服务版本需要刷新网页才能看到新预设。'));
        let state = 'resource';
        if (chat) {
            let data = { state: 'same', left: [], right: [] };
            if (!r.same) {
                try {
                    data = await api(compatible ? 'preview41' : 'transfer4', { ...args(r), mode: 'preview' });
                } catch (e) {
                    if (n !== token) return;
                    if (!compatible || /变化|校验|无效|格式|损坏|不存在/.test(e.message)) throw e;
                    report(r, '最近消息预览失败，无法确定聊天进度。建议另存为新聊天。');
                    data = { state: 'unknown', left: [], right: [] };
                }
            }
            if (n !== token) return;
            state = r.extra ? 'extra' : data.state;
            if (r.extra)
                a.append(
                    el(
                        'p',
                        '两端的发言人和当前消息正文一致。时间、备选回复或聊天设置等附加数据仍有差异。只想接着聊，无需重复覆盖。',
                        'card-note',
                    ),
                );
            if (chat && !r.same) {
                const plan = companion(rows, r, state === 'behind' || (r.a && !r.b) ? 'push' : 'pull');
                if (plan.card)
                    a.append(
                        el('p', '接收端缺少角色卡，确认后将一并传输 ' + plan.card.path.split('/')[1], 'card-note'),
                    );
                else if (plan.different)
                    a.append(el('p', '两边角色卡不同，传聊天会保留接收端原卡。', 'card-note'));
            }

            r.diff = r.extra
                ? '正文相同，附加数据不同'
                : state === 'fork'
                  ? '剧情分叉或元数据变化'
                  : state === 'ahead'
                    ? other + '新增 ' + (r.b.count - r.a.count) + ' 条'
                    : state === 'behind'
                      ? '本机新增 ' + (r.a.count - r.b.count) + ' 条'
                      : '';
            if (state === 'ahead' || state === 'behind')
                stats.firstChild.after(el('span', state === 'ahead' ? '←' : '→', 'direction'));
            const sub = $('.selected small:last-child');
            if (sub) sub.textContent = status(r);
            title.append(el('b', r.same ? '已同步' : status(r)));
            if (!r.same && r.a && r.b && compatible) chatDetails(a, r, n);
            for (const [name, lines] of [
                ['本机', data.left],
                [other, data.right],
            ]) {
                if (!lines.length || (name === other && r.same)) continue;
                a.append(el('small', name + ' · 最近消息'));
                for (const line of lines) {
                    const bubble = el('p', '', 'bubble');
                    if (line.name) bubble.append(el('b', line.name));
                    bubble.append(document.createTextNode(line.mes));
                    a.append(bubble);
                }
            }
        } else if (
            person ||
            ((group === 1 || group === 2 || r.id.startsWith('presets')) && (modern || (r.a && r.b && !r.same)))
        ) {
            const preset = r.id.startsWith('presets');
            if (bothUpdated && (!preset || modern)) {
                const one = !person && (!r.a || !r.b);
                const full =
                    person || r.same || one
                        ? []
                        : [
                              btn('整份覆盖到' + other, () => act(r, 'push').catch(error)),
                              btn('整份覆盖到本机', () => act(r, 'pull').catch(error)),
                          ];
                if (one)
                    foot.append(
                        btn(
                            r.a ? '发送到' + other : '导入到本机',
                            () => act(r, r.a ? 'push' : 'pull').catch(error),
                            'primary',
                        ),
                    );
                if (!stats.classList.contains('card-stats')) full.unshift(stats);
                await comparePanel({
                    approve: (msg, book) => allowSave(r, msg, book),
                    onRead: () => {
                        r.inspected = true;
                    },
                    onIssue: (message) => report(r, message, 'detailIssue'),
                    one,
                    person,
                    modern,
                    canPicture,
                    a,
                    foot,
                    other,
                    rows,
                    full,
                    request: person ? { peer: key, rel: r.path, a: r.a, b: r.b } : args(r),
                    api,
                    valid: () => n === token && modal.open,
                    related: (book, direction) => {
                        if (direction) return move(book, { ...args(book), mode: direction, confirm: true });
                        group = 2;
                        current = book.path;
                        filter = 'all';
                        picked.clear();
                        $('aside input').value = '';
                        render();
                    },
                    done: async (result) => {
                        picked.delete(r);
                        await check(false);
                        notice(result.message + ' · ' + result.rel);
                    },
                });
                if (n === token) batch();
                return;
            }
            a.append(el('small', '请两端升级同步服务至 4.4 并重启酒馆，启用差异预览。'));
            if (person) return;
        } else title.append(el('b', r.same ? '已同步' : status(r)));
        foot.append(el('small', '覆盖前自动备份'));
        const action = (text, m, primary = false) => {
            const plan = companion(rows, r, m);
            if (plan.card) text += ' + PNG';
            foot.append(btn(text, () => act(r, m).catch(error), primary ? 'primary' : ''));
        };
        if (!r.same) {
            if (r.a)
                action(chat || !r.b ? '发送到' + other : '覆盖到' + other, 'push', !r.b || state === 'behind');
            if (r.b)
                action(
                    chat ? '从' + other + '导入' : r.a ? '覆盖到本机' : '导入到本机',
                    'pull',
                    !r.a || state === 'ahead' || !chat,
                );
        }
        if (chat && r.a) foot.append(btn('打开本机聊天', () => openChat(r.path).catch(error)));
        batch();
    }
    function chatChoice(r, m, prefix) {
        return new Promise((resolve) => {
            const box = el('div', '', 'lc-chat-choice'),
                push = m === 'push',
                d = panel(push ? '发送到' + other : '从' + other + '导入', box);
            let choice;
            d.onclose = () => {
                d.remove();
                resolve(choice);
            };
            const pick = (v) => {
                    choice = v;
                    d.close();
                },
                locked = !push && active() === r.path;
            box.append(
                el('b', r.path.split('/').pop()),
                el('p', '本机 ' + r.a.count + ' 条 · ' + other + ' ' + r.b.count + ' 条'),
            );
            if (prefix) box.append(el('small', prefix));
            const save = btn('另存为新聊天', () => pick(push ? 'pushCopy' : 'copy'), 'primary'),
                replace = btn('覆盖原聊天', () => pick(m));
            save.disabled = push && (!compatible || !canPushCopy);
            replace.disabled = locked;
            box.append(
                el(
                    'p',
                    save.disabled
                        ? '发送并另存需要两端更新同步服务至 4.5 并重启。'
                        : '在' + (push ? other : '本机') + '新增一份聊天，原聊天不变。',
                ),
                save,
                el(
                    'p',
                    locked
                        ? '本机正在使用这条聊天，请切换聊天后再覆盖。'
                        : '覆盖会替换' + (push ? other : '本机') + '的原聊天，替换前自动备份。',
                ),
                replace,
                btn('取消', () => pick()),
            );
        });
    }
    const personFields = {
        name: '名称',
        title: '备注',
        description: '人设描述',
        position: '插入位置',
        depth: '深度',
        role: '角色',
        lorebook: '关联世界书',
    };
    async function chatLinks(r, push, plan, automatic = false) {
        const source = push ? 'a' : 'b',
            dest = push ? 'b' : 'a',
            to = push ? other : '本机';
        const peer = key,
            catalog = rows,
            refs = r[source].bindings;
        const box = el('div', '', 'lc-links'),
            books = new Map(),
            choices = [];
        const warn = (text) => box.append(el('p', text, 'card-note'));
        function book(name, owner, dependency) {
            if (!name || typeof name !== 'string') return;
            if (!books.has(name)) books.set(name, []);
            books.get(name).push({ owner, dependency });
        }
        function option(row, text, checked, enabled = true) {
            const label = el('label'),
                input = el('input');
            input.type = 'checkbox';
            input.checked = checked;
            input.disabled = !enabled;
            label.append(input, el('span', text));
            box.append(label);
            choices.push({ row, input });
            return input;
        }
        if (!refs) warn('来源端未提供聊天绑定信息。继续将跳过人设检测。请更新来源端同步服务并重启酒馆。');
        if (refs?.invalid) warn('聊天绑定信息格式异常，部分关联资源无法核对。');
        book(refs?.world, '聊天');
        const card = catalog.find((x) => x.path === 'characters/' + r.path.split('/')[1] + '.png');
        if (card?.[source] && bothUpdated && !card.blocked) {
            try {
                const data = await api('details43', args(card));
                book(data[push ? 'left' : 'right'].fields['ext.world'], '角色卡');
                if (plan.card) card.inspected = true;
            } catch {
                warn('未能核对角色卡关联的世界书。');
            }
        } else if (card?.[source] && refs) warn('当前无法核对角色卡关联的世界书。');
        const id = refs?.persona;
        if (id) {
            const row = catalog.find((x) => x.path === 'personas/' + id);
            if (personError || !modern || row?.blocked || !row?.[source] || !/^[^/\\]+\.png$/i.test(id)) {
                warn('无法读取绑定的人设「' + id + '」，继续后绑定可能失效。请在用户设定中核对。');
            } else {
                const from = row[source],
                    target = row[dest];
                const { left, right } = await api('personDetails44', { peer, a: row.a, b: row.b });
                const src = push ? left : right;
                let choice;
                if (!row.same) {
                    const sameName =
                        !target && catalog.some((x) => x.id === 'personas' && x[dest]?.name === from.name);
                    const canArt = !!from.art && (!target || !!target.art || target.missingArt);
                    choice = option(
                        row,
                        (target ? '覆盖' + to + '的人设' : '同时传输人设') +
                            '「' +
                            from.name +
                            '」' +
                            (canArt ? '及头像' : '（仅文字）'),
                        !target && canArt,
                    );
                    box.append(
                        el(
                            'small',
                            id +
                                ' · ' +
                                (target
                                    ? '不勾选将保留' + to + '的「' + target.name + '」。'
                                    : '不勾选可能导致聊天解除人设绑定。'),
                        ),
                    );
                    if (sameName) warn('发现同名但头像文件名不同的人设。勾选会另建一份，保留原人设。');
                    if (!canArt)
                        warn(
                            target
                                ? '头像无法安全同步，将保留接收端头像。'
                                : '头像无法读取，新建时将使用默认头像。',
                        );
                    if (target) {
                        const details = el('details');
                        details.append(el('summary', '查看人设差异'));
                        for (const [k, label] of Object.entries(personFields)) {
                            const l = left.fields[k],
                                rr = right.fields[k];
                            if (l !== rr)
                                details.append(
                                    el('b', label),
                                    el('p', '本机 · ' + (l ?? '无')),
                                    el('p', other + ' · ' + (rr ?? '无')),
                                );
                        }
                        if (from.art !== target.art) {
                            const pics = el('div', '', 'lc-link-art');
                            for (const side of ['a', 'b']) {
                                const part = el('div');
                                part.append(el('small', side === 'a' ? '本机' : other));
                                avatar(part, row, side);
                                pics.append(part);
                            }
                            details.append(pics);
                        }
                        box.append(details);
                    }
                } else if (from.artIssue) warn('两端人设头像存在异常，请核对聊天绑定。');
                book(src.fields.lorebook, '人设', choice);
            }
        }
        if (peer !== key || catalog !== rows) throw Error('设备或清单已变化，请重新选择');

        for (const [name, owners] of books) {
            const row = catalog.find((x) => x.path === 'worlds/' + name + '.json');
            if (row?.same || (row?.[dest] && !row[source])) continue;
            const label = owners.map((o) => o.owner).join('、') + '关联世界书《' + name + '》';
            if (!row?.[source] || row.blocked) {
                warn(label + '无法传输，请检查文件。');
                continue;
            }
            const input = option(row, (row[dest] ? '覆盖' + to + '的' : '同时传输') + label, !row[dest]);
            const update = () => {
                input.disabled = !owners.some((o) => !o.dependency || o.dependency.checked);
                input.parentNode.hidden = input.disabled;
            };
            for (const { dependency } of owners) dependency?.addEventListener('change', update);
            update();
        }
        if (!box.childElementCount) return [];
        if (plan.card) box.prepend(el('b', '必需 · 角色卡 ' + plan.card.path.slice(11)));
        if (automatic) return null;
        return new Promise((resolve) => {
            const dialog = panel('聊天关联资源 · ' + to, box);
            let selected;
            dialog.onclose = () => {
                dialog.remove();
                resolve(selected);
            };
            const actions = el('div', '', 'lc-link-actions');
            actions.append(
                btn('取消', () => dialog.close()),
                btn(
                    '继续同步',
                    () => {
                        selected = choices
                            .filter(({ input }) => input.checked && !input.disabled)
                            .map((x) => x.row);
                        dialog.close();
                    },
                    'primary',
                ),
            );
            box.append(el('small', '先保存所选资源，再同步聊天。覆盖前自动备份。'), actions);
        });
    }

    async function act(r, m) {
        const originalKey = key;
        const plan = companion(rows, r, m);
        if (plan.problem) throw Error(plan.problem);
        const prefix = plan.card
            ? '接收端缺少角色卡，将先传完整 PNG：' + plan.card.path.split('/')[1] + '\n'
            : plan.different
              ? '同名角色卡内容不同，将保留接收端原卡。\n'
              : '';
        if (r.id === 'chats' && r.a && r.b) {
            m = await chatChoice(r, m, prefix);
            if (!m || key !== originalKey) return;
        } else if (
            !confirm(
                prefix +
                    {
                        copy: '另存为新分支',
                        push: '发送到' + other + '，如有同名文件会覆盖',
                        pull: '导入到本机，如有同名文件会覆盖',
                    }[m] +
                    '？\n' +
                    r.path,
            )
        )
            return;
        const push = m.startsWith('push'),
            direction = push ? 'push' : 'pull',
            catalog = rows;
        if (originalKey !== key || !catalog.includes(r)) return;
        const links = r.id === 'chats' ? await chatLinks(r, push, plan) : [];
        if (!links || originalKey !== key || catalog !== rows) return;
        const affected = [r, plan.card, ...links].filter(Boolean);
        for (const row of affected) await inspectBeforeWrite(row);
        if (originalKey !== key) return;
        if (affected.some((x) => x.blocked)) throw Error('存在无法同步的文件');
        if (
            affected.some((x) => issues(x).length) &&
            (await riskDialog('请核对异常影响。覆盖前会备份接收端已有文件。', affected)) !== 'all'
        )
            return;
        if (key !== originalKey || !modal.open) return;
        const request = args(r);
        await watch();
        if (key !== request.peer) throw Error('设备已切换，请重新选择');
        const saved = [];
        const verify = () => {
            if (key !== originalKey || catalog !== rows || !modal.open)
                throw Error('设备或清单已变化，已停止同步');
        };
        let result;
        try {
            for (const row of [
                ...links.filter((x) => x.id === 'worlds'),
                plan.card,
                ...links.filter((x) => x.id === 'personas'),
            ].filter(Boolean)) {
                verify();
                if (row.id === 'personas') {
                    const from = push ? row.a : row.b,
                        target = push ? row.b : row.a;
                    const picture = !!from.art && (!target || !!target.art || target.missingArt);
                    const person = await api('personSave44', {
                        peer: originalKey,
                        a: row.a,
                        b: row.b,
                        mode: direction,
                        confirm: true,
                        keys: Object.keys(personFields),
                        picture,
                    });
                    saved.push(person.rel);
                    if (!push) await syncPeople([person.rel]);
                } else {
                    await move(row, { ...args(row), mode: direction, confirm: true });
                    saved.push(row.path);
                }
            }
            verify();
            result = await move(r, { ...request, mode: m, confirm: true });
        } catch (e) {
            if (saved.length) {
                if (key === originalKey) await check(false, true);
                throw Error('已保存 ' + saved.join('、') + '。聊天未确认完成：' + e.message);
            }
            throw e;
        }
        if (key !== request.peer) return;
        await check(false, true);
        notice(
            (saved.length ? '已同步 ' + saved.length + ' 项关联资源 · ' : '') +
                result.message +
                ' · ' +
                result.rel,
        );
        if (r.id === 'chats' && !m.startsWith('push')) {
            try {
                const name = r.path.split('/')[1] + '.png';
                if (
                    !context().characters?.some((x) => x.avatar === name) &&
                    !context().groupId &&
                    !document.querySelector('#stop_but')?.offsetWidth
                )
                    await context().getCharacters?.();
                await openChat(result.rel);
            } catch {
                notice('文件已保存。暂时无法自动打开，请在角色列表中打开这条聊天。');
            }
        }
    }

    async function openChat(rel) {
        const [, card, file] = rel.split('/'),
            c = context();
        const index = c.characters.findIndex((x) => x.avatar === card + '.png');
        if (index < 0 || c.groupId || document.querySelector('#stop_but')?.offsetWidth)
            throw Error('请先结束生成、退出群聊并确认角色卡已加载');
        if (String(index) !== String(c.characterId)) await c.selectCharacterById(String(index));
        if (context().characters[context().characterId]?.avatar !== card + '.png')
            throw Error('请手动打开对应角色');
        await context().openCharacterChat(file.slice(0, -6));
        modal.close();
    }
    async function history(n) {
        const box = $('section');
        box.textContent = '读取中…';
        try {
            const logs = await api('history4');
            if (n !== token) return;
            box.textContent = logs.length ? '本机最近 200 次写入' : '暂无同步历史';
            for (const item of logs) {
                const row = el('p', new Date(item.time).toLocaleString() + ' · ' + item.action + ' · ' + item.rel);
                if (item.before)
                    row.append(
                        btn('恢复', async () => {
                            if (!confirm('恢复覆盖前的版本？')) return;
                            try {
                                await watch();
                                await api('restore4', { id: item.id, confirm: true });
                                await check(false);
                            } catch (e) {
                                error(e);
                            }
                        }),
                    );
                box.append(row);
            }
        } catch (e) {
            error(e);
        }
    }
    setInterval(() => {
        if (version === 4 && key) watch().catch(() => {});
    }, 5000);
    setInterval(() => {
        if (key && mode !== 'manual' && !modal.open) check(true);
    }, 300000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && key && version === 4) watch().catch(() => {});
        if (!document.hidden && key && mode !== 'manual' && !modal.open) check(true);
    });
    return { deviceStatus, deviceBody, changed };
}
