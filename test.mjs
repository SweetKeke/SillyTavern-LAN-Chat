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
        let a = device('A', 49331),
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
        const unit = 5 * 1024 * 1024;
        const large = 'characters/test.png',
            src = path.join(rootB, large),
            dest = path.join(rootA, large);
        const payload = Buffer.concat([Buffer.alloc(unit, 1), Buffer.alloc(unit, 2), Buffer.from('最后一块')]);
        fs.writeFileSync(src, payload);
        const inspect = async (rel) => {
            const { local, other } = await a('catalog4', { peer });
            const x = local.items.find((i) => i.path === rel),
                y = other.items.find((i) => i.path === rel);
            return {
                peer,
                rel,
                mine: x?.hash ?? null,
                theirs: y?.hash ?? null,
                size: y?.size,
                mode: 'pull',
                confirm: true,
            };
        };
        const req = await inspect(large);
        const send = (r) => a('step41', r);
        const first = await send(req);
        assert.equal(first.offset, unit, JSON.stringify(first));
        assert.ok(!fs.existsSync(dest));
        const second = await send(req);
        assert.equal(second.offset, 2 * unit);
        assert.equal((await send(req)).rel, large);
        assert.deepEqual(fs.readFileSync(dest), payload);
        fs.writeFileSync(dest, Buffer.alloc(unit * 2, 7));
        const push = { ...(await inspect(large)), mode: 'push' };
        assert.equal((await send(push)).offset, unit);
        assert.deepEqual(fs.readFileSync(src), payload);
        assert.equal((await send(push)).rel, large);
        assert.deepEqual(fs.readFileSync(src), fs.readFileSync(dest));
        const [log] = await b('history4');
        assert.equal((await b('restore4', { id: log.id, confirm: true })).rel, large);
        assert.deepEqual(fs.readFileSync(src), payload);
        const stale = await inspect(large);
        assert.equal((await send(stale)).offset, unit);
        fs.writeFileSync(dest, 'changed');
        assert.ok((await send(stale)).error);
        assert.equal(fs.readFileSync(dest, 'utf8'), 'changed');
        const req2 = await inspect(large);
        assert.equal((await send(req2)).offset, unit);
        const folder = path.join(rootA, '.lan-chat-parts');
        for (const f of fs.readdirSync(folder)) {
            const fd = fs.openSync(path.join(folder, f), 'r+');
            fs.writeSync(fd, Buffer.from([4]), 0, 1, 0);
            fs.closeSync(fd);
        }
        assert.equal((await send(req2)).offset, 2 * unit);
        assert.match((await send(req2)).error, /完整性/);
        assert.equal(fs.readFileSync(dest, 'utf8'), 'changed');
        const chatFile = 'chats/Card/long.jsonl';
        const long = base + ('\n' + JSON.stringify({ mes: '续'.repeat(50000) })).repeat(62);
        fs.writeFileSync(path.join(rootA, chatFile), base);
        fs.writeFileSync(path.join(rootB, chatFile), long);
        const req3 = await inspect(chatFile);
        assert.equal((await a('preview41', req3)).state, 'ahead');
        const auto = { ...req3, mode: 'auto', baseline: req3.mine };
        assert.equal((await send(auto)).offset, unit);
        assert.equal((await send(auto)).rel, chatFile);
        assert.equal(fs.readFileSync(path.join(rootA, chatFile), 'utf8'), long);
        const huge = 'worlds/test.json';
        fs.mkdirSync(path.join(rootB, 'worlds'), { recursive: true });
        fs.writeFileSync(
            path.join(rootB, huge),
            JSON.stringify({ text: '汉'.repeat(3000000), items: [1, true, null, {}, []] }),
        );
        const world = await inspect(huge);
        assert.equal((await send(world)).offset, unit);
        assert.equal((await send(world)).rel, huge);
        assert.ok((await send({ ...req, size: 512 * 1024 * 1024 + 1 })).error);
        console.log(
            'PASS 4.1: 5 MiB blocks, resume both directions, final short block, exact multiple, restore, stale target, corruption, large JSONL and JSON',
        );

        if (process.env.LAN_BOUNDARY === '1') {
            const rel = 'characters/boundary.png',
                size = 512 * 1024 * 1024;
            const f = path.join(rootB, rel);
            const fd = fs.openSync(f, 'w');
            for (let n = 0; n < 512; n++) fs.writeSync(fd, Buffer.alloc(1024 * 1024, n % 251));
            fs.closeSync(fd);
            const req = await inspect(rel);
            assert.equal(req.size, size);
            let pos = 0,
                calls = 0;
            let receiver = a;
            const started = Date.now();
            while (pos < size) {
                const res = await receiver('step41', { ...req, offset: pos || undefined });
                assert.equal(res.offset, Math.min(pos + unit, size), JSON.stringify(res));
                pos = res.offset;
                calls++;
                if (calls === 3) {
                    const proc = children[0];
                    const exited = once(proc, 'exit');
                    proc.kill();
                    await exited;
                    receiver = device('A', 49331);
                    a = receiver;
                    const continued = await receiver('step41', req);
                    assert.equal(continued.offset, pos + unit, JSON.stringify(continued));
                    pos = continued.offset;
                    calls++;
                    console.log('restarted at 15 MiB, resumed to 20 MiB');
                }
                if (calls % 25 === 0) console.log('progress', pos / 1048576, 'MiB');
            }
            assert.equal(calls, 103);
            const { local } = await receiver('catalog4', { peer });
            assert.equal(local.items.find((x) => x.path === rel).hash, req.theirs);
            fs.appendFileSync(f, 'x');
            const { other } = await receiver('catalog4', { peer });
            assert.equal(other.items.find((x) => x.path === rel).blocked, true);
            console.log(
                'PASS 512 MiB round trip verification, 103 blocks, 512 MiB + 1 rejected',
                Date.now() - started,
                'ms',
            );
        }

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
