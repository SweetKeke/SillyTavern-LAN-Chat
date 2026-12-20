import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
const { window: w } = new JSDOM('<div id="extensions_settings"></div>', { url: 'http://localhost' });
Object.assign(globalThis, {
    document: w.document,
    localStorage: w.localStorage,
    Option: w.Option,
    CustomEvent: w.CustomEvent,
    jQuery: (f) => f(),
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
            catalog4: { local: { items: [item] }, other: { items: [{ ...item, count: 3, hash: 'b' }] } },
            transfer4: { state: 'ahead', left: [], right: [{ name: 'A', mes: '<i>Hi</i>' }] },
            history4: [],
        }[op],
    );
};
await import('./public/scripts/extensions/third-party/lan-chat/index.js');
const tick = () => new Promise((r) => setTimeout(r, 20)),
    q = (s) => document.querySelector(s);
await tick();
q('.lc-launch').click();
await tick();
assert.match(q('.lc-sub').textContent, /安装插件|在两台设备/);
for (let i = 0; i < 3; i++) q('.lc-sub .primary').click();
paired = true;
q('.lc-sub .primary').click();
await tick();
assert.match(q('.lc-sub').textContent, /配对/);
q('.lc-sub header button').click();
assert.match(q('article').textContent, /新增 1/);
assert.equal(q('article i'), null);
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
