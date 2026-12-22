import { comparePanel } from './compare.mjs?v=4.9.0';
import { installPreset, companion, portraits } from './assets.mjs?v=4.9.0';
import { pages, commands, mount } from './guide.mjs?v=4.9.0';
import { renderImports } from './sync.mjs?v=4.9.0';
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
        img.onerror = () => img.replaceWith(el('span', name.slice(0, 1), 'monogram'));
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
                        if (!confirm('导入所选资源并备份同名文件？')) return;
                        const items = [...picked],
                            id = key,
                            errors = [];
                        for (const r of items) {
                            if (id !== key) break;
                            try {
                                await move(r, { ...args(r), mode: 'pull', confirm: true });
                            } catch (e) {
                                errors.push(r.path + ' ' + e.message);
                            }
                        }
                        await check(false);
                        if (errors.length) notice(errors.join(' · '));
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
        if (group === 1 && r.b && !canPreview)
            a.append(el('small', '远端预览需要两端更新同步服务至 4.2 并重启酒馆。'));
        if (r.id === 'presets' && !hasRefresh) a.append(el('small', '当前服务版本需要刷新网页才能看到新预设。'));
        let state = 'resource';
        if (chat) {
            const data = r.same
                ? { state: 'same', left: [], right: [] }
                : await api(compatible ? 'preview41' : 'transfer4', { ...args(r), mode: 'preview' });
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
    async function act(r, m) {
        const originalKey = key;
        const plan = companion(rows, r, m);
        if (plan.problem) throw Error(plan.problem);
        const prefix = plan.card
            ? '接收端缺少角色卡，将先传完整 PNG：' + plan.card.path.split('/')[1] + '\n'
            : plan.different
              ? '同名角色卡内容不同，将保留接收端原卡，仅传聊天。\n'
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
        const request = args(r);
        await watch();
        if (key !== request.peer) throw Error('设备已切换，请重新选择');
        if (plan.card) {
            const direction = m.startsWith('push') ? 'push' : 'pull';
            await move(plan.card, { ...args(plan.card), mode: direction, confirm: true });
            if (key !== request.peer) throw Error('已传角色卡，设备已切换，聊天未传输');
        }
        let result;
        try {
            result = await move(r, { ...request, mode: m, confirm: true });
        } catch (e) {
            if (plan.card) {
                await check(false);
                throw Error('角色卡已保存，聊天未确认完成：' + e.message);
            }
            throw e;
        }
        if (key !== request.peer) return;
        await check(false);
        notice((plan.card ? 'PNG 与聊天 · ' : '') + result.message + ' · ' + result.rel);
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
