import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
const { window: w } = new JSDOM('<div id="extensions_settings"></div><div id="extensionsMenu"></div>', {
    url: 'http://localhost',
});
Object.assign(globalThis, {
    document: w.document,
    localStorage: w.localStorage,
    Option: w.Option,
    CustomEvent: w.CustomEvent,
    jQuery: (f) => (typeof f === 'function' ? f() : { on() {} }),
    SillyTavern: { getContext: () => ({ getRequestHeaders: () => ({}) }) },
});
w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
};
w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.onclose?.();
};
globalThis.setInterval = () => {};
let paired = false,
    modern = false,
    resume;
globalThis.confirm = () => true;
const resource = { id: 'characters', path: 'characters/Hero.png', size: 10485760, hash: 'test' };

const item = { id: 'chats', path: 'chats/Card/test.jsonl', count: 2, mtime: 1, hash: 'a' };
globalThis.fetch = async (_, req) => {
    const op = JSON.parse(req.body).op;
    if (op === 'catalog4' && modern)
        return Response.json({
            local: { chunkSize: 5242880, items: [] },
            other: { chunkSize: 5242880, items: [resource] },
        });
    if (op === 'step41') {
        const { offset, size } = JSON.parse(req.body);
        if (!offset) return Response.json({ offset: 5242880, size });
        await new Promise((resolve) => (resume = resolve));
        return Response.json({ offset: size, size, rel: resource.path, message: '已保存' });
    }
    return Response.json(
        {
            status: { version: 4, devices: paired ? [{ id: 'demo', ip: '127.0.0.1', port: 5555 }] : [] },
            watch4: {},
            catalog4: {
                local: { items: [item, { ...resource, path: 'characters/Card.png' }] },
                other: {
                    items: [
                        { ...item, count: 3, hash: 'b' },
                        { ...resource, path: 'characters/Card.png' },
                    ],
                },
            },
            transfer4: { state: 'ahead', left: [], right: [{ name: 'A', mes: '<i>Hi</i>' }] },
            history4: [],
        }[op],
    );
};
await import('./public/scripts/extensions/third-party/lan-chat/index.js');
const tick = () => new Promise((r) => setTimeout(r, 20)),
    q = (s) => document.querySelector(s);
await tick();
assert.equal(q('#extensions_settings .inline-drawer-content button').textContent, '使用教程');
assert.match(q('.lc-log').textContent, /4.9.1/);
q('.lc-log button').click();
q('.lc-launch').click();
await tick();
assert.match(q('.lc-sub').textContent, /连接手机和电脑/);
assert(!q('.lc-sub').textContent.includes('安装扩展'));
q('.guide-tabs button:last-child').click();
assert.match(q('.lc-sub').textContent, /接着上次/);
paired = true;
q('.lc-sub .primary').click();
await tick();
assert.match(q('.lc-sub').textContent, /配对/);
q('.lc-sub header button').click();
assert.match(q('article').textContent, /新增 1/);
assert.equal(q('article i'), null);
for (const text of ['发送到手机', '从手机导入']) {
    const btn = [...document.querySelectorAll('footer button')].find((b) => b.textContent === text);
    assert(btn);
    btn.click();
    assert.match(q('.lc-chat-choice').textContent, /另存为新聊天.*覆盖原聊天/);
    q('.lc-chat-choice button:last-child').click();
    await tick();
}
console.log('PASS both chat directions, explicit destination options and cancel');
q('.preferences').click();
q('input[value=notify]').click();
q('.lc-sub .primary').click();
assert.equal(localStorage.getItem('lan4.mode.demo'), 'notify');
q('nav :last-child').click();
await tick();
assert.match(q('section').textContent, /暂无/);
modern = true;
q('.check').click();
await tick();
q('nav button:nth-child(2)').click();
assert.match(q('.lc-counts').textContent, /仅手机 1/);
q('footer .primary').click();
await tick();
assert.equal(q('progress').position, 0.5);
assert.match(q('small').textContent, /50%/);
resume();
await tick();
assert(q('progress').hidden);
assert.match(q('small').textContent, /已保存/);
console.log('PASS progress 50% and completion');
q('.guide').click();
assert(q('.lc-sub').open);
console.log('PASS first open, help, devices, chat, escaping, preferences, history');
assert.match(q('.guide-body').textContent, /接着上次/);
q('.lc-sub header button').click();
const file = (id, hash) => ({ ...resource, path: 'characters/' + id + '.png', hash });
let local = [file(1, 'a'), file(2, 'b'), file(3, 'c'), file(4, undefined)];
let remote = [file(2, 'z'), file(3, 'c'), file(5, 'd'), file(6, 'e')];
globalThis.fetch = async (_, req) =>
    Response.json(
        JSON.parse(req.body).op === 'catalog4'
            ? { local: { chunkSize: 5242880, items: local }, other: { chunkSize: 5242880, items: remote } }
            : { left: [], right: [], state: 'fork' },
    );
for (let i = 0; i < 2; i++) {
    q('.check').click();
    await tick();
    assert.match(q('small').textContent, /4 项差异 · 1 项未核对/);
    const buttons = [...document.querySelectorAll('.lc-counts button')];
    assert.deepEqual(
        buttons.map((x) => x.textContent),
        ['全部 6', '仅电脑 ' + (i ? 2 : 1), '仅手机 ' + (i ? 1 : 2), '内容不同 1', '内容相同 1', '未核对 1'],
    );
    for (const b of buttons) {
        const n = b.textContent.split(' ')[1];
        [...document.querySelectorAll('.lc-counts button')].find((x) => x.textContent === b.textContent).click();
        assert.equal(document.querySelectorAll('.row').length, +n);
    }
    [local, remote] = [remote, local];
}
local = [];
remote = [];
q('.check').click();
await tick();
assert.match(q('small').textContent, /未读取/);
console.log('PASS side reversal, filters, missing hashes, empty catalog');
local = [{ ...item, bodyHash: 'sameText' }];
remote = [{ ...item, hash: 'changed', bodyHash: 'sameText' }];
q('nav button').click();
q('.check').click();
await tick();
assert.match(q('.lc-counts').textContent, /仅附加数据不同 1/);
assert.doesNotMatch(q('.lc-counts').textContent, /内容不同/);
remote = [{ ...item, blocked: true, reason: '聊天第 2 行格式无效' }];
q('.check').click();
await tick();
assert.match(q('article').textContent, /手机 · 聊天第 2 行格式无效/);
q('nav button:nth-child(2)').click();
const { installPreset, companion } = await import('./public/scripts/extensions/third-party/lan-chat/assets.mjs');
const select = document.createElement('select');
select.add(new Option('原选择', '0'));
let triggered = 0;
select.onchange = () => triggered++;
const presets = [{ temperature: 1 }],
    preset_names = { 原选择: 0 },
    editing = { temperature: 1.8 };
const ctx = {
    getPresetManager: () => ({
        select: { 0: select },
        getPresetList: () => ({ presets, preset_names, settings: editing }),
    }),
};
installPreset(ctx, 'OpenAI Settings/新预设.json', { temperature: 0.6 });
installPreset(ctx, 'OpenAI Settings/新预设.json', { temperature: 0.5 });
installPreset(ctx, 'OpenAI Settings/原选择.json', { temperature: 0.9 });
assert.equal(select.options.length, 2);
assert.equal(select.value, '0');
assert.equal(triggered, 0);
assert.equal(presets[1].temperature, 0.5);
assert.equal(editing.temperature, 1.8);
const card = { ...resource, path: 'characters/Card.png', size: 40 };
assert(companion([{ path: card.path, a: card }], item, 'push').card);
assert(!companion([{ path: card.path, a: card, b: card }], item, 'pull').card);
const operations = [];
let promptText = '';
globalThis.confirm = (t) => {
    promptText = t;
    return true;
};
globalThis.fetch = async (_, req) => {
    const x = JSON.parse(req.body);
    if (x.op === 'step41') {
        operations.push(x.rel);
        return Response.json({ rel: x.rel, offset: x.size, size: x.size, message: '已保存' });
    }
    if (x.op === 'catalog4')
        return Response.json({
            local: { resources42: true, chunkSize: 5242880, items: [] },
            other: { resources42: true, chunkSize: 5242880, items: [card, { ...item, size: 40 }] },
        });
    if (x.op === 'preview41') return Response.json({ state: 'receive', left: [], right: [] });
    if (x.op === 'thumbnail42') return Response.json({ jpeg: '/9j/test' });
    return Response.json({});
};
q('.check').click();
await tick();
assert(q('.row img').src.startsWith('data:image/jpeg'));
q('nav button').click();
await tick();
assert.match(q('footer .primary').textContent, /PNG/);
q('footer .primary').click();
await tick();
assert.match(q('.lc-links').textContent, /未提供聊天绑定/);
q('.lc-links .primary').click();
await tick();
assert.deepEqual(operations, [card.path, item.path]);
assert.match(promptText, /Card.png/);
console.log('PASS preset list, preserve selection and edits, PNG preview and card before chat');
let seen = false;
globalThis.SillyTavern.getContext = () => ({ ...ctx, getRequestHeaders: () => ({}) });
globalThis.fetch = async (_, req) => {
    const data = JSON.parse(req.body);
    if (data.op === 'watch4')
        return Response.json({ revision: 9, changes: data.cursor === 9 ? [] : ['OpenAI Settings/接收预设.json'] });
    if (data.op === 'preset42') {
        seen = true;
        return Response.json({ temperature: 0.77 });
    }
    return Response.json({ local: { items: [] }, other: { items: [] } });
};
q('.check').click();
await tick();
assert(seen);
assert.equal(select.options.length, 3);
assert.equal(select.value, '0');
assert.equal(presets[2].temperature, 0.77);
assert.equal(triggered, 0);
console.log('PASS live preset notification in receiver tab');

const thumbsRequested = [];
for (const [a, b] of [
    ['pc', 'phone'],
    ['phone', 'pc'],
    ['only-local', null],
    [null, 'only-remote'],
]) {
    const cards = (hash) => (hash ? [{ ...card, hash }] : []);
    globalThis.fetch = async (_, req) => {
        const x = JSON.parse(req.body);
        if (x.op === 'catalog4')
            return Response.json({
                local: { resources42: true, chunkSize: 5242880, items: [...cards(a), item] },
                other: { resources42: true, chunkSize: 5242880, items: [...cards(b), item] },
            });
        if (x.op === 'thumbnail42') {
            thumbsRequested.push(x.hash);
            return Response.json({ jpeg: '/9j/' + x.hash });
        }
        assert.equal(x.op, 'watch4');
        return Response.json({});
    };
    q('.check').click();
    await tick();
    for (const tab of [1, 2]) {
        q('nav button:nth-child(' + tab + ')').click();
        await tick();
        for (const selector of ['.row img', '.hero img']) {
            const src = q(selector).src;
            if (a) assert(src.endsWith('file=Card.png&v=' + a), src);
            else assert(src.startsWith('data:image/jpeg') && src.endsWith(b), src);
        }
    }
    if (a) assert(q('.card-stats div:first-child img').src.endsWith('v=' + a));
    if (b) assert(q('.card-stats div:last-child img').src.endsWith(b));
}
assert.deepEqual(thumbsRequested, ['phone', 'pc', 'only-remote']);
console.log('PASS local portrait preferred on both devices, comparison and missing-card fallback');
{
    const localCard = { ...card, hash: 'placeholder' },
        remoteCard = { ...card, hash: 'actual' };
    let sent;
    globalThis.fetch = async (_, req) => {
        const x = JSON.parse(req.body);
        if (x.op === 'catalog4')
            return Response.json({
                local: { resources42: true, details43: true, items: [localCard] },
                other: { resources42: true, details43: true, items: [remoteCard] },
            });
        if (x.op === 'thumbnail42') return Response.json({ jpeg: '/9j/actual' });
        if (x.op === 'details43')
            return Response.json({
                left: { fields: { description: '一样', first_mes: 'A', tags: ['示例'] } },
                right: { fields: { description: '一样', first_mes: '<script>test</script>' } },
            });
        if (x.op === 'merge43') sent = x;
        return Response.json({});
    };
    q('.check').click();
    await tick();
    q('nav button:nth-child(2)').click();
    await tick();
    assert(q('.hero img').src.endsWith('/9j/actual'));
    assert(!q('article > button.primary'));
    await tick();
    assert.equal(document.querySelectorAll('.lc-field').length, 2);
    assert(q('.lc-field:last-child input').disabled);
    q('.lc-field summary').click();
    await tick();
    assert(q('.lc-pair').textContent.includes('<script>test</script>'));
    assert(!q('.lc-pair script'));
    q('.lc-field input').click();
    q('.lc-direction button:last-child').click();
    assert(!q('.lc-field input').checked);
    assert(!q('.lc-field:last-child input').disabled);
    q('.lc-field input').click();
    q('footer .primary').click();
    await tick();
    assert.deepEqual(sent.keys, ['first_mes']);
    const load = globalThis.fetch;
    let script = [{ id: 'hidden-id', scriptName: '脚本A', findRegex: 'test', disabled: false, minDepth: 0 }];
    globalThis.fetch = async (url, req) =>
        JSON.parse(req.body).op === 'details43'
            ? Response.json({
                  left: { fields: { 'ext.regex_scripts': [], tags: [], character_book: { entries: [] } } },
                  right: { fields: { 'ext.regex_scripts': script } },
              })
            : load(url, req);
    q('.check').click();
    await tick();
    assert.equal(document.querySelectorAll('.lc-field').length, 1);
    assert.match(q('.lc-field').textContent, /仅手机 · 1 条/);
    q('.lc-field summary').click();
    await tick();
    q('.lc-field details details summary').click();
    await tick();
    assert.doesNotMatch(q('.lc-field').textContent, /hidden-id|（无）|有修改/);
    assert.match(q('.lc-field').textContent, /脚本A/);
    assert.match(q('.lc-field').textContent, /最小深度手机0/);
    assert(q('.lc-single'));
    script = null;
    q('.check').click();
    await tick();
    assert(!q('.lc-field'));
    console.log('PASS empty collections, one-sided regex, hidden internal IDs, zero and false');
    assert.equal(sent.mode, 'push');
    console.log('PASS compare changed fields only, escaped text, direction reset and selected keys');
    globalThis.fetch = async (_, req) => {
        const x = JSON.parse(req.body);
        const caps = { resources42: true, details43: true, picture431: true };
        if (x.op === 'catalog4')
            return Response.json({
                local: { ...caps, items: [localCard] },
                other: { ...caps, items: [remoteCard] },
            });
        if (x.op === 'details43')
            return Response.json({
                left: { fields: { name: 'A' }, art: 'a' },
                right: { fields: { name: 'A' }, art: 'b' },
            });
        if (x.op === 'picture431') sent = x;
        return Response.json({});
    };
    q('.check').click();
    await tick();
    assert(!q('article > button.primary'));
    await tick();
    assert(q('.lc-save-art').disabled);
    assert(!q('.lc-direction'));
    q('.lc-pick input[value=pull]').click();
    q('.lc-pick input[value=push]').click();
    assert(!q('.lc-pick input[value=pull]').checked);
    q('.lc-save-art').click();
    await tick();
    assert.equal(sent.op, 'picture431');
    assert.equal(sent.mode, 'push');
    assert.deepEqual(sent.keys, []);
    console.log('PASS artwork-only difference, opt in and switch direction');
}
{
    assert(q('#extensionsMenu .lc-launch'));
    assert(!q('#extensions_settings .lc-launch'));
    assert(q('#extensions_settings .inline-drawer-header'));
    assert(!q('.connection').textContent.includes('⌄'));
    assert.equal(q('.lc4 header strong').textContent, '同步');
    const p1 = { id: 'personas', path: 'personas/pc.png', hash: 'a', name: '同名', title: '成年版', art: 'p1' },
        p2 = { ...p1, path: 'personas/phone.png', hash: 'b', title: '校园版', art: 'p2' };
    const book = { id: 'worlds', path: 'worlds/学校.json', size: 31, hash: 'abc' };
    const calls = [];
    const fields = (v) => ({
        name: v.name,
        title: v.title,
        lorebook: '学校',
        description: v.title,
        role: 1,
        position: 0,
        depth: 3,
    });
    globalThis.fetch = async (_, req) => {
        const x = JSON.parse(req.body);
        const caps = {
            features44: true,
            resources42: true,
            details43: true,
            picture431: true,
            chunkSize: 5242880,
        };
        if (x.op === 'catalog4')
            return Response.json({ local: { ...caps, items: [p1] }, other: { ...caps, items: [p2, book] } });
        if (x.op === 'personDetails44')
            return Response.json({
                left: x.a
                    ? { fields: fields(x.a), art: x.a.art, artIssue: x.a.artIssue, missingArt: x.a.missingArt }
                    : { fields: {} },
                right: x.b ? { fields: fields(x.b), art: x.b.art } : { fields: {} },
            });
        if (x.op === 'thumbnail42') return Response.json({ jpeg: '/9j/b' });
        if (['step41', 'personSave44'].includes(x.op)) {
            calls.push(x);
            return Response.json({ rel: x.rel, offset: x.size, size: x.size, message: '已保存' });
        }
        return Response.json({});
    };
    q('.check').click();
    await tick();
    q('nav button:nth-child(3)').click();
    await tick();
    assert.equal(document.querySelectorAll('.row').length, 2);
    assert(q('aside').textContent.includes('成年版'));
    assert(q('aside').textContent.includes('校园版'));
    const match = q('article select');
    match.value = p2.path;
    match.onchange();
    await tick();
    assert.equal(q('.lc-direction button').disabled, false);
    assert(q('.lc-fields').textContent.includes('副标题'));
    q('.lc-chips button').click();
    q('.lc-options input').click();
    assert(!q('.lc-pick:not([hidden])'));
    q('.lc-options label:last-child input').click();
    q('footer .lc-merge').click();
    await tick();
    assert.deepEqual(
        calls.map((v) => v.op),
        ['step41', 'personSave44'],
    );
    assert.equal(calls[1].copy, true);
    assert.equal(calls[1].picture, true);
    assert(calls[1].keys.includes('lorebook'));
    Object.assign(p1, { art: undefined, artIssue: '缺少头像文件', missingArt: true });
    q('.check').click();
    await tick();
    const picker = q('article select');
    picker.value = p2.path;
    picker.onchange();
    await tick();
    assert.match(q('.card-stats').textContent, /缺少头像文件/);
    assert.equal(document.querySelectorAll('.lc-pick').length, 1);
    q('.lc-pick input').click();
    q('.lc-save-art').click();
    await tick();
    assert.equal(calls.length, 2);
    assert.match(q('.lc-risk').textContent, /缺少头像/);
    q('.lc-risk-actions button').click();
    await tick();
    assert.equal(calls.length, 2);
    q('.lc-save-art').click();
    await tick();
    q('.lc-risk-actions button:last-child').click();
    await tick();
    assert.deepEqual(calls.at(-1).keys, []);
    assert.equal(calls.at(-1).mode, 'pull');
    assert.equal(calls.at(-1).picture, true);
    console.log('PASS wand, native drawer, same-name personas, manual mapping, separate copy and companion book');
}
{
    {
        const resources = ['presets', 'presets-other', 'themes', 'quickreplies'].map((id, i) => ({
            id,
            path: id + '/test' + i + '.json',
            size: 12,
            hash: 'abc',
        }));
        globalThis.fetch = async (_, req) =>
            Response.json(
                JSON.parse(req.body).op === 'catalog4'
                    ? { local: { items: resources }, other: { items: [] } }
                    : {},
            );
        q('.check').click();
        await tick();
        for (const [tab, n] of [
            ['预设', 2],
            ['美化', 1],
            ['更多资源', 1],
        ]) {
            [...document.querySelectorAll('nav button')].find((b) => b.textContent === tab).click();
            await tick();
            assert.equal(document.querySelectorAll('aside .row').length, n);
        }
        console.log('PASS separate preset, theme and remaining categories');
    }
    {
        const sent = [];
        const files = ['ok', 'risk'].map((name) => ({
            path: 'themes/' + name + '.json',
            id: 'themes',
            hash: name,
            size: 200,
            warning: name === 'risk',
        }));
        let chat = false;
        globalThis.fetch = async (_, req) => {
            const x = JSON.parse(req.body);
            if (x.op === 'catalog4')
                return Response.json({
                    local: { chunkSize: 5242880, items: chat ? [item] : [] },
                    other: { chunkSize: 5242880, items: chat ? [{ ...item, hash: 'other' }] : files },
                });
            if (x.op === 'preview41') return Response.json({ state: 'fork', left: [], right: [] });
            if (x.op === 'chatDiff491')
                return Response.json({
                    total: 1,
                    firstMessage: 1,
                    rows: [
                        {
                            index: 1,
                            total: 1,
                            fields: [{ key: '正文', left: '今天', right: '明天<script>', at: 1 }],
                        },
                    ],
                });
            if (x.op === 'step41') {
                sent.push(x.rel);
                return Response.json({ rel: x.rel, offset: x.size, size: x.size });
            }
            return Response.json({});
        };
        q('.check').click();
        await tick();
        q('nav button:nth-child(6)').click();
        await tick();
        for (const cb of document.querySelectorAll('aside .row input')) cb.click();
        q('footer .batch').click();
        await tick();
        assert.match(q('.lc-risk').textContent, /risk.json/);
        q('.lc-risk-actions button').click();
        await tick();
        assert.deepEqual(sent, []);
        q('footer .batch').click();
        await tick();
        q('.lc-risk-actions .primary').click();
        await tick();
        assert.deepEqual(sent, ['themes/ok.json']);
        chat = true;
        q('.check').click();
        await tick();
        q('nav button').click();
        await tick();
        q('.lc-chat-diff button').click();
        await tick();
        assert.match(q('.lc-chat-diff').textContent, /第 1 条/);
        assert(!q('.lc-chat-diff script'));
        assert.deepEqual(sent, ['themes/ok.json']);
        console.log('PASS warnings cancel, batch skip and read-only chat diff');
    }
    {
        const person = { id: 'personas', path: 'personas/p.png', name: '同名', art: 'img', hash: 'p' };
        const world = { id: 'worlds', path: 'worlds/甲.json', size: 200, hash: 'w' };
        const source = [card, person, world, { ...item, bindings: { persona: 'p.png', world: '甲' }, size: 50 }];
        let reverse = false,
            conflict = false,
            fail = false;
        const writes = [];
        globalThis.fetch = async (_, req) => {
            const x = JSON.parse(req.body);
            const catalog = (items) => ({ items, details43: true, features44: true, chunkSize: 5242880 });
            const dest = [card, conflict ? { ...person, hash: 'q' } : { ...person, path: 'personas/other.png' }];
            if (x.op === 'catalog4')
                return Response.json({
                    local: catalog(reverse ? dest : source),
                    other: catalog(reverse ? source : dest),
                });
            if (x.op === 'preview41')
                return Response.json({ state: reverse ? 'receive' : 'send', left: [], right: [] });
            if (x.op === 'details43')
                return Response.json({
                    left: { fields: { 'ext.world': '甲' } },
                    right: { fields: { 'ext.world': '甲' } },
                });
            if (x.op === 'personDetails44')
                return Response.json({
                    left: { fields: { description: '电脑', lorebook: '甲' } },
                    right: { fields: { description: '手机', lorebook: '甲' } },
                });
            if (x.op === 'step41') {
                writes.push(x.rel);
                return Response.json({ rel: x.rel, offset: x.size, size: x.size, message: '已保存' });
            }
            if (x.op === 'personSave44') {
                writes.push([x.mode, x.picture]);
                if (fail) throw Error('保存失败');
                return Response.json({ rel: person.path });
            }
            return Response.json({});
        };
        const begin = async () => {
            q('.check').click();
            await tick();
            q('nav button').click();
            await tick();
            q('footer .primary').click();
            await tick();
            assert(q('.lc-links'), q('article').textContent);
        };
        await begin();
        assert.match(q('.lc-links').textContent, /同名但/);
        assert.equal(document.querySelectorAll('.lc-links input').length, 2);
        q('.lc-link-actions button').click();
        await tick();
        assert.deepEqual(writes, []);
        await begin();
        q('.lc-links .primary').click();
        await tick();
        assert.deepEqual(writes, [world.path, ['push', true], item.path]);
        writes.length = 0;
        reverse = true;
        conflict = true;
        await begin();
        assert.equal(q('.lc-links input').checked, false);
        assert.match(q('.lc-links details').textContent, /电脑.*手机/);
        q('.lc-links .primary').click();
        await tick();
        assert.deepEqual(writes, [world.path, item.path]);
        writes.length = 0;
        fail = true;
        await begin();
        q('.lc-links input').click();
        q('.lc-links .primary').click();
        await tick();
        assert.deepEqual(writes, [world.path, ['pull', true]]);
        console.log('PASS linked persona, cancel, same-name isolation, dedup, conflict default, stop on failure');
    }

    const { watchUpdates } = await import('./public/scripts/extensions/third-party/lan-chat/index.js');
    document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="extensions-settings-button"><div class="drawer-toggle"></div></div>',
    );
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    for (const [type, current] of [
        ['local', true],
        ['global', false],
        ['local', true],
        ['local', false],
    ]) {
        let body;
        globalThis.fetch = async (_, req) => {
            body = JSON.parse(req.body);
            return Response.json({ isUpToDate: current });
        };
        await watchUpdates(
            () => ({ getRequestHeaders: () => ({}) }),
            'http://localhost/scripts/extensions/third-party/Custom/public/scripts/extensions/third-party/lan-chat/index.js',
            async () => ({ extensionTypes: { 'third-party/Custom': type } }),
        );
        assert.deepEqual(body, { extensionName: 'Custom', global: type === 'global' });
        assert.equal(document.querySelectorAll('.lc-update-dot').length, current ? 0 : 2);
    }
    const { promptAfterUpdate } = await import('./public/scripts/extensions/third-party/lan-chat/index.js');
    const messages = [];
    globalThis.SillyTavern = {
        getContext: () => ({
            getRequestHeaders: () => ({}),
            Popup: {
                show: {
                    confirm: async (_, message) => {
                        messages.push(message);
                        return 0;
                    },
                },
            },
            POPUP_RESULT: { NEGATIVE: 0, AFFIRMATIVE: 1 },
        }),
    };
    for (const state of ['current', 'updated', 'restart', 'failed', 'legacy']) {
        globalThis.fetch = async (_, options) => {
            assert.deepEqual(JSON.parse(options.body), { op: 'installService441' });
            return ['failed', 'legacy'].includes(state)
                ? Response.json({ error: state === 'legacy' ? '未知操作' : '校验失败' }, { status: 400 })
                : Response.json({ state });
        };
        await Promise.all([promptAfterUpdate(), promptAfterUpdate()]);
        assert(!q('.lc-update-dot'));
    }
    assert.equal(messages.length, 5);
    assert.equal(messages[0], '请刷新网页以应用更新。');
    assert.equal(messages[1], '本次更新涉及服务端插件，服务端文件已更新，请重启酒馆。');
    assert.equal(messages[2], messages[1]);
    assert.match(messages[3], /未能确认/);
    assert.match(messages[4], /还不支持自动更新/);
    console.log('PASS update prompts for UI-only, restart, failure and first migration');
}

{
    const { comparePanel } = await import('./public/scripts/extensions/third-party/lan-chat/compare.mjs');
    const a = document.createElement('article'),
        foot = document.createElement('footer');
    a.innerHTML = '<div class="hero"><div></div></div>';
    document.body.append(a, foot);
    const left = { fields: {} },
        right = { fields: {} };
    const base = {
        enabled: false,
        comment: '条目',
        extensions: { position: 1, probability: 100 },
        insertion_order: 0,
    };
    for (let i = 0; i <= 5; i++) {
        left.fields[i] = base;
        right.fields[i] = {
            ...base,
            enabled: true,
            insertion_order: i ? 10 : 0,
            constant: i >= 3,
            extensions: {
                probability: i >= 2 ? 0 : 100,
                position: i >= 4 ? 4 : 1,
                depth: i === 5 ? 0 : undefined,
            },
        };
    }
    left.fields[6] = base;
    await comparePanel({
        a,
        foot,
        other: '手机',
        request: { rel: 'worlds/test.json' },
        api: async () => ({ left, right }),
        valid: () => true,
        rows: [],
        full: [],
    });
    const entries = a.querySelectorAll('.lc-world');
    assert.equal(entries.length, 7);
    for (let i = 0; i <= 5; i++) {
        assert(entries[i].querySelector('.off'));
        assert(entries[i].querySelector('.on'));
        if (i < 3) assert.equal(entries[i].querySelectorAll('.lc-book-line mark').length, i * 2);
        else assert.equal(entries[i].querySelectorAll('.lc-book-table>span').length, 18);
    }
    assert.equal(entries[6].querySelectorAll('.lc-book-status span').length, 1);
    assert.equal(entries[3].querySelectorAll('.lc-shared').length, 4);
    assert.match(entries[5].textContent, /0%/);
    a.remove();
    foot.remove();
    console.log('PASS worldbook summary thresholds 0–5, status, single side and zero values');
}
