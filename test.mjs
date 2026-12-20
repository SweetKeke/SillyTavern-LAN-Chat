import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
if (process.argv[2]) {
    const { init } = await import('./plugins/lan-chat/index.mjs');
    const root = process.argv[2],
        directories = { root };
    for (const name of ['chats', 'characters', 'backups']) directories[name] = path.join(root, name);
    init({
        post(_, handler) {
            process.on('message', (body) =>
                handler(
                    { body, user: { profile: { handle: 'test', admin: true }, directories } },
                    {
                        status() {
                            return this;
                        },
                        json: (x) => process.send(x),
                    },
                ),
            );
        },
    });
} else {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-chat-')),
        children = [];
    const data = JSON.stringify({ chat_metadata: {} }) + '\n' + JSON.stringify({ mes: '你好' });
    function device(name, p) {
        const dir = path.join(root, name);
        for (const sub of ['characters', 'chats/Card', 'backups'])
            fs.mkdirSync(path.join(dir, sub), { recursive: true });
        fs.writeFileSync(path.join(dir, 'characters/Card.png'), '');
        fs.writeFileSync(path.join(dir, 'chats/Card/old.jsonl'), data + name.replace(/./g, ' '));
        const proc = fork(fileURLToPath(import.meta.url), [dir], {
            env: { ...process.env, ST_LAN_CHAT_PORT: String(p) },
        });
        children.push(proc);
        return async (op, params = {}) => {
            const result = once(proc, 'message');
            proc.send({ op, ...params });
            return (await result)[0];
        };
    }
    try {
        const a = device('A', 49331),
            b = device('BB', 49332);
        const code = await b('invite'),
            pair = { ip: '127.0.0.1', port: 49332, code };
        assert.equal((await a('pair', pair)).message, '已配对');
        assert.ok((await a('pair', pair)).error);
        const peer = (await a('status')).devices[0].id;
        const [chat] = await a('remote', { peer });
        assert.equal(chat.file, 'old.jsonl');
        assert.ok((await a('pull', { peer, ...chat })).message);
        const id = (await a('status')).inbox[0].id;
        assert.ok((await a('commit', { id, card: 'Card', replace: chat.file })).error);
        assert.ok((await a('commit', { id, card: 'Card', replace: chat.file, confirm: true })).message);
        const [backup] = fs.readdirSync(path.join(root, 'A/backups'));
        assert.equal(fs.readFileSync(path.join(root, 'A/backups', backup), 'utf8'), data + ' ');
        assert.equal(fs.readFileSync(path.join(root, 'A/chats/Card/old.jsonl'), 'utf8'), data + '  ');
        assert.ok((await a('send', { peer, ...chat })).message);
        const item = (await b('status')).inbox[0];
        assert.ok((await b('commit', { id: item.id, card: 'Card' })).message);
        assert.equal((await b('status')).chats.length, 2);
        const rootA = path.join(root, 'A'),
            rootB = path.join(root, 'BB'),
            rel = 'chats/Card/new.jsonl';
        const base = data,
            more = data + '\n' + JSON.stringify({ mes: '续写' });
        fs.writeFileSync(path.join(rootA, rel), base);
        fs.writeFileSync(path.join(rootB, rel), more);
        const lookup = async () => {
            const { local, other } = await a('catalog4', { peer });
            return {
                peer,
                rel,
                mine: local.items.find((x) => x.path === rel).hash,
                theirs: other.items.find((x) => x.path === rel).hash,
            };
        };
        const info = await lookup();
        assert.equal((await a('transfer4', { ...info, mode: 'preview' })).state, 'ahead');
        assert.ok((await a('transfer4', { ...info, mode: 'auto' })).error);
        await a('watch4', { tab: 'test', active: rel });
        assert.ok((await a('transfer4', { ...info, mode: 'auto', baseline: info.mine })).error);
        await a('watch4', { tab: 'test', active: '' });
        assert.equal((await a('transfer4', { ...info, mode: 'auto', baseline: info.mine })).rel, rel);
        assert.equal(fs.readFileSync(path.join(rootA, rel), 'utf8'), more);
        assert.ok((await a('transfer4', { ...info, mode: 'pull', confirm: true })).error);
        const [entry] = await a('history4');
        assert.equal((await a('restore4', { id: entry.id, confirm: true })).rel, rel);
        assert.equal(fs.readFileSync(path.join(rootA, rel), 'utf8'), base);
        fs.writeFileSync(path.join(rootA, rel), base.replace('你好', '晚安'));
        assert.ok((await a('restore4', { id: entry.id, confirm: true })).error);
        const forked = await lookup();
        assert.equal((await a('transfer4', { ...forked, mode: 'preview' })).state, 'fork');
        assert.ok((await a('transfer4', { ...forked, mode: 'auto', baseline: forked.mine })).error);
        const copy = await a('transfer4', { ...forked, mode: 'copy', confirm: true });
        assert.equal(fs.readFileSync(path.join(rootA, copy.rel), 'utf8'), more);
        assert.equal((await a('transfer4', { ...forked, mode: 'push', confirm: true })).rel, rel);
        assert.equal(fs.readFileSync(path.join(rootB, rel), 'utf8'), base.replace('你好', '晚安'));
        const pin = await b('pin-start');
        assert.equal((await a('pin-pair', { ip: pair.ip, port: pair.port, code: pin.code })).message, '已配对');
        console.log('PASS 4.0 PIN, compare, auto, active guard, stale file, restore, fork, copy, push');

        console.log(
            'PASS pairing, replay rejection, list, pull, push, new copy, overwrite confirmation and backup',
        );
    } finally {
        for (const child of children) child.kill();
        fs.rmSync(root, { recursive: true, force: true });
    }
}
