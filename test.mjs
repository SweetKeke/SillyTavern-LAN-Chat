import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
if (process.argv[2]) {
    if (process.env.ST_TEST_ROOT) await import(pathToFileURL(path.resolve('src/fetch-patch.js')).href);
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
            cwd: process.env.ST_TEST_ROOT || process.cwd(),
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
        {
            const name = 'chats/Card/开头...结尾.jsonl';
            const target = path.join(rootA, name),
                src = path.join(rootB, name);
            fs.writeFileSync(target, more);
            fs.writeFileSync(src, base);
            const versions = async () => {
                const { local, other } = await a('catalog4', { peer });
                return [local, other].map((c) => c.items.find((r) => r.path === name));
            };
            let [pc, phone] = await versions();
            assert.ok(phone.bodyHash);
            assert.notEqual(pc.bodyHash, phone.bodyHash);
            const cursor = (await a('status')).revision;
            const received = await a('step41', {
                peer,
                rel: name,
                mine: pc.hash,
                theirs: phone.hash,
                mode: 'pull',
                size: phone.size,
                confirm: true,
            });
            assert.equal(received.rel, name);
            assert.equal(fs.readFileSync(target, 'utf8'), base);
            assert.ok((await a('watch4', { tab: 'pc', cursor })).changes.includes(name));
            [pc, phone] = await versions();
            assert.equal(pc.hash, phone.hash);
            fs.writeFileSync(target, base.replace('{}', '{"flag":true}').replace('\n', '\r\n'));
            [pc, phone] = await versions();
            assert.notEqual(pc.hash, phone.hash);
            assert.equal(pc.bodyHash, phone.bodyHash);
            fs.writeFileSync(target, base + '\nnot-json');
            [pc] = await versions();
            assert.equal(pc.reason, '聊天第 3 行格式无效');
            fs.writeFileSync(target, base);
            console.log('PASS dotted chat, phone overwrite, receiver notification, metadata-only, malformed line');
        }
        {
            const header = JSON.stringify({
                    chat_metadata: { note: '已改', persona: 'user.png', world_info: '关联书' },
                }),
                text = '长'.repeat(500);
            const file = path.join(rootB, rel);
            fs.writeFileSync(
                file,
                [
                    header,
                    JSON.stringify({ mes: text + '尾', swipes: ['另一个回复'] }),
                    ...Array.from({ length: 21 }, () => JSON.stringify({ mes: '更多' })),
                ].join('\n'),
            );
            const info = await lookup(),
                d = await a('chatDiff491', info);
            assert.deepEqual((await a('catalog4', { peer })).other.items.find((x) => x.path === rel).bindings, {
                persona: 'user.png',
                world: '关联书',
            });
            assert.equal(d.total, 23, JSON.stringify(d).slice(0, 200));
            assert.equal(d.rows.length, 20);
            assert.equal(d.firstMessage, 1);
            assert.match(d.rows[0].fields[0].key, /聊天设置/);
            assert.equal(d.rows[1].fields[0].key, '正文');
            assert.equal(d.rows[1].fields[1].key, '备选回复');
            assert.equal(d.rows[2].only, 'remote');
            assert.equal((await a('chatDiff491', { ...info, skip: 20 })).rows.length, 3);
            fs.writeFileSync(file, base + '\r\n');
            assert.ok((await a('chatDiff491', info)).error);
            assert.equal((await a('chatDiff491', await lookup())).total, 0);
            fs.writeFileSync(file, more);
            console.log('PASS read-only chat details, pagination, extra, swipes, stale and newline-only');
        }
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
        const branch = await a('step41', { ...forked, mode: 'pushCopy', confirm: true });
        assert.match(branch.rel, /-分支-/);
        assert.equal(fs.readFileSync(path.join(rootB, branch.rel), 'utf8'), base.replace('你好', '晚安'));
        assert.equal(fs.readFileSync(path.join(rootB, rel), 'utf8'), more);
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
        const send = (r) => a('step41', r);
        const cursor = (await a('status')).revision;
        const preset = 'OpenAI Settings/test.json';
        fs.mkdirSync(path.dirname(path.join(rootB, preset)), { recursive: true });
        fs.writeFileSync(path.join(rootB, preset), JSON.stringify({ name: 'Test', temperature: 0.8 }));
        assert.equal((await send(await inspect(preset))).rel, preset);
        const pulse = await a('watch4', { tab: 'preset', cursor });
        assert.deepEqual(pulse.changes, [preset]);
        assert.equal((await a('preset42', { rel: preset })).temperature, 0.8);
        assert.ok((await a('preset42', { rel: 'settings.json' })).error);
        assert.deepEqual((await a('watch4', { tab: 'preset', cursor: pulse.revision })).changes, []);
        const before = (await b('status')).revision;
        fs.writeFileSync(path.join(rootA, preset), JSON.stringify({ temperature: 0.4 }));
        assert.equal((await send({ ...(await inspect(preset)), mode: 'push' })).rel, preset);
        assert.deepEqual((await b('watch4', { tab: 'phone', cursor: before })).changes, [preset]);
        assert.equal((await b('preset42', { rel: preset })).temperature, 0.4);
        const card42 = 'characters/Portrait.png',
            story = 'chats/Portrait/1.jsonl';
        const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64',
        );
        const { crc32 } = await import('node:zlib');
        const text = Buffer.from(
            'chara\0' + Buffer.from(JSON.stringify({ name: 'Portrait', description: 'demo' })).toString('base64'),
        );
        const chunk = Buffer.alloc(text.length + 12);
        chunk.writeUInt32BE(text.length);
        chunk.write('tEXt', 4);
        text.copy(chunk, 8);
        chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
        const original = Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
        fs.writeFileSync(path.join(rootB, card42), original);
        fs.mkdirSync(path.dirname(path.join(rootB, story)), { recursive: true });
        fs.writeFileSync(path.join(rootB, story), base);
        const spec = await inspect(card42);
        assert.ok((await a('thumbnail42', { peer, rel: preset, hash: spec.theirs })).error);
        if (process.env.ST_TEST_ROOT) {
            const t = await a('thumbnail42', { peer, rel: card42, hash: spec.theirs });
            assert(t.jpeg?.startsWith('/9j/'), t.error);
            console.log('PASS PNG to JPEG thumbnail with real SillyTavern Jimp', t.jpeg.length);
        }
        assert.equal((await send(spec)).rel, card42);
        assert.deepEqual(fs.readFileSync(path.join(rootA, card42)), original);
        assert.equal((await send(await inspect(story))).rel, story);
        assert.equal(fs.readFileSync(path.join(rootA, story), 'utf8'), base);
        console.log('PASS PNG metadata + chat and receiving preset notifications in both directions');

        const req = await inspect(large);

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
        {
            const book = 'worlds/Example.json';
            const writeBook = (dir, data) => {
                fs.mkdirSync(path.join(dir, 'worlds'), { recursive: true });
                fs.writeFileSync(path.join(dir, book), JSON.stringify({ entries: data, custom: 'keep' }));
            };
            const entry = (uid, content) => ({ uid, content, comment: '条目' + uid, key: ['示例'] });
            writeBook(rootA, { 0: entry(0, '电脑'), 1: entry(1, '保留') });
            writeBook(rootB, { 0: entry(0, '手机'), 2: entry(2, '新增') });
            const bookRequest = await inspect(book);
            const sides = await a('details43', bookRequest);
            assert.equal(sides.right.fields[0].content, '手机');
            assert.ok((await a('merge43', { ...bookRequest, keys: ['1'] })).error);
            assert.ok((await a('merge43', { ...bookRequest, keys: ['0'], confirm: false })).error);
            assert.equal((await a('merge43', { ...bookRequest, keys: ['2'] })).rel, book);
            assert.ok((await a('merge43', { ...bookRequest, keys: ['0'] })).error);
            const readBook = (dir) => JSON.parse(fs.readFileSync(path.join(dir, book), 'utf8'));
            assert.deepEqual(readBook(rootA), {
                entries: { 0: entry(0, '电脑'), 1: entry(1, '保留'), 2: entry(2, '新增') },
                custom: 'keep',
            });
            assert.equal((await a('merge43', { ...(await inspect(book)), mode: 'push', keys: ['0'] })).rel, book);
            assert.equal(readBook(rootB).entries[0].content, '电脑');
            assert.equal(readBook(rootB).entries[2].content, '新增');
            console.log('PASS world entry selection, push/pull, stale refusal and preserved siblings');
            if (process.env.ST_TEST_ROOT) {
                const st = process.env.ST_TEST_ROOT;
                const codec = await import(pathToFileURL(path.join(st, 'src/character-card-parser.js')).href);
                const rel = 'characters/Default.png';
                const file = path.join(rootA, rel);
                const def = fs.readFileSync(path.join(st, 'public/img/ai4.png'));
                const cardData = (first_mes, description) =>
                    JSON.stringify({
                        first_mes,
                        data: { name: 'Example', first_mes, description, extensions: { world: description } },
                    });
                const localPng = codec.write(def, cardData('旧开场', '保留'));
                fs.writeFileSync(file, localPng);
                fs.writeFileSync(path.join(rootB, rel), codec.write(png, cardData('新开场', '对方')));
                const params = await inspect(rel);
                const thumb = await a('thumbnail42', { peer, rel, localHash: params.mine, hash: params.theirs });
                assert.ok(thumb.jpeg?.startsWith('/9j/'), thumb.error);
                assert.equal(
                    (
                        await b('thumbnail42', {
                            peer: (await b('status')).devices[0].id,
                            rel,
                            localHash: params.theirs,
                            hash: params.mine,
                        })
                    ).local,
                    true,
                );
                const beforeCard = await a('details43', params);
                assert.notEqual(beforeCard.left.art, beforeCard.right.art);
                assert.equal((await a('merge43', { ...params, keys: ['first_mes'] })).rel, rel);
                const afterCard = JSON.parse(codec.read(fs.readFileSync(file)));
                assert.equal(afterCard.first_mes, '新开场');
                assert.equal(afterCard.data.first_mes, '新开场');
                assert.equal(afterCard.data.description, '保留');
                assert.equal(afterCard.data.extensions.world, '保留');
                assert.equal((await a('details43', await inspect(rel))).left.art, beforeCard.left.art);
                const log = (await a('history4')).find((x) => x.rel === rel);
                await a('restore4', { id: log.id, confirm: true });
                assert.deepEqual(fs.readFileSync(file), localPng);
                const photo = { ...(await inspect(rel)), keys: [] };
                assert.ok((await a('picture431', { ...photo, confirm: false })).error);
                const swapped = await a('picture431', photo);
                assert.equal(swapped.rel, rel, swapped.error);
                assert.equal(codec.read(fs.readFileSync(file)), codec.read(localPng));
                assert.equal((await a('details43', await inspect(rel))).left.art, beforeCard.right.art);
                assert.ok((await a('picture431', photo)).error);
                await a('restore4', { id: (await a('history4'))[0].id, confirm: true });
                assert.deepEqual(fs.readFileSync(file), localPng);
                const pushed = await a('picture431', {
                    ...(await inspect(rel)),
                    mode: 'push',
                    keys: ['first_mes'],
                });
                assert.equal(pushed.rel, rel, pushed.error);
                const received = await a('details43', await inspect(rel));
                assert.equal(received.right.art, beforeCard.left.art);
                assert.equal(received.right.fields.first_mes, '旧开场');
                assert.equal(received.right.fields.description, '对方');
                assert.deepEqual(fs.readFileSync(file), localPng);
                const {
                    default: { PNG },
                } = await import(pathToFileURL(path.join(st, 'node_modules/pngjs/lib/png.js')).href);
                const largeImage = PNG.sync.write({
                    width: 1200,
                    height: 1200,
                    data: (await import('node:crypto')).randomBytes(1200 * 1200 * 4),
                });
                assert(largeImage.length > unit);
                fs.writeFileSync(file, codec.write(largeImage, cardData('大图', '本机')));
                const originalData = codec.read(fs.readFileSync(path.join(rootB, rel)));
                const big = await a('picture431', { ...(await inspect(rel)), mode: 'push', keys: [] });
                assert.equal(big.rel, rel, big.error);
                const verified = await a('details43', await inspect(rel));
                assert.equal(verified.left.art, verified.right.art);
                assert.equal(codec.read(fs.readFileSync(path.join(rootB, rel))), originalData);
                console.log('PASS multi-block original PNG and exact destination character data');
                console.log(
                    'PASS picture-only pull, unchanged destination data, rollback, stale refusal, picture + field push',
                );
                console.log(
                    'PASS default artwork fallback, local priority, selective PNG data, preserved art and rollback',
                );
            }
        }
        {
            const setup = (dir, file, title) => {
                const folder = path.join(dir, 'User Avatars');
                fs.mkdirSync(folder, { recursive: true });
                fs.writeFileSync(path.join(folder, file), png);
                const power_user = {
                    personas: { [file]: '同名' },
                    persona_descriptions: {
                        [file]: {
                            title,
                            description: title,
                            position: 4,
                            depth: 7,
                            role: 1,
                            lorebook: 'Example',
                            connections: [{ id: title, type: 'character' }],
                        },
                    },
                    default_persona: file,
                };
                fs.writeFileSync(
                    path.join(dir, 'settings.json'),
                    JSON.stringify({ power_user, unrelated: '保留设置' }),
                );
            };
            setup(rootA, 'a.png', '电脑');
            setup(rootB, 'b.png', '手机');
            const people = async () => {
                const res = await a('catalog4', { peer, features44: true });
                return [res.local, res.other].map((t) => t.items.filter((x) => x.id === 'personas'));
            };
            const [[local], [remote]] = await people();
            assert.equal(local.name, remote.name);
            assert.notEqual(local.path, remote.path);
            assert.equal(local.title, '电脑');
            const spec = { peer, a: local, b: remote, mode: 'pull', keys: ['description'], confirm: true };
            const detail = await a('personDetails44', spec);
            assert.equal(detail.right.fields.lorebook, 'Example');
            assert.equal(detail.right.fields.connections, undefined);
            assert.ok((await a('personSave44', { ...spec, keys: ['connections'] })).error);
            assert.ok((await a('personSave44', { ...spec, confirm: false })).error);
            assert.equal((await a('personSave44', spec)).rel, local.path);
            const readPower = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
            const saved = readPower(rootA);
            assert.equal(saved.unrelated, '保留设置');
            assert.equal(saved.power_user.default_persona, 'a.png');
            const meta = saved.power_user.persona_descriptions['a.png'];
            assert.equal(meta.description, '手机');
            assert.equal(meta.title, '电脑');
            assert.equal(meta.connections[0].id, '电脑');
            assert.ok((await a('personSave44', spec)).error);
            const log = (await a('history4'))[0];
            assert.equal((await a('restore4', { id: log.id, confirm: true })).rel, local.path);
            assert.equal(readPower(rootA).power_user.persona_descriptions['a.png'].description, '电脑');
            const clone = await a('personSave44', {
                ...spec,
                keys: ['name', 'title', 'description', 'lorebook'],
                picture: true,
                copy: true,
            });
            assert.notEqual(clone.rel, local.path);
            assert.equal((await people())[0].length, 2);
            assert.equal(
                readPower(rootA).power_user.persona_descriptions[clone.rel.slice(9)].connections,
                undefined,
            );
            assert.equal((await a('personSave44', { ...spec, mode: 'push', keys: ['title'] })).rel, remote.path);
            assert.equal(readPower(rootB).power_user.persona_descriptions['b.png'].title, '电脑');
            assert.equal((await a('personLocal44', { rel: local.path })).title, '电脑');
            assert.ok((await a('personLocal44', { rel: '../settings.json' })).error);
            const missing = readPower(rootA);
            missing.power_user.personas['missing.png'] = '缺图';
            fs.writeFileSync(path.join(rootA, 'settings.json'), JSON.stringify(missing));
            const lost = (await people())[0].find((x) => x.path === 'personas/missing.png');
            assert.ok(lost.hash && !lost.blocked && lost.missingArt);
            assert.match(lost.artIssue, /缺少头像/);
            const findLost = async () => (await people())[0].find((x) => x.path === lost.path);
            const currentRemote = (await people())[1][0];
            const pair = {
                peer,
                a: lost,
                b: currentRemote,
                mode: 'pull',
                confirm: true,
                keys: ['description', 'lorebook'],
            };
            const avatar = path.join(rootA, 'User Avatars', 'missing.png');
            const details = await a('personDetails44', pair);
            assert.equal(details.left.fields.name, '缺图');
            assert.equal((await a('personSave44', pair)).rel, lost.path);
            assert(!fs.existsSync(avatar));
            const received = readPower(rootA).power_user.persona_descriptions['missing.png'];
            assert.equal(received.lorebook, 'Example');
            assert.equal(received.description, '手机');
            const now = await findLost();
            assert.equal(
                (await a('personSave44', { ...pair, a: now, mode: 'push', keys: ['name'] })).rel,
                currentRemote.path,
            );
            assert.deepEqual(fs.readFileSync(path.join(rootB, 'User Avatars', 'b.png')), png);
            const fill = { ...pair, a: now, b: (await people())[1][0], keys: [], picture: true };
            assert.equal((await a('personSave44', fill)).rel, lost.path);
            assert.deepEqual(fs.readFileSync(avatar), png);
            assert.deepEqual(readPower(rootA).power_user.persona_descriptions['missing.png'], received);
            const undo = async () => a('restore4', { id: (await a('history4'))[0].id, confirm: true });
            assert.equal((await undo()).rel, lost.path);
            assert(!fs.existsSync(avatar));
            if (process.env.ST_TEST_ROOT) {
                const made = await a('personSave44', {
                    ...pair,
                    a: now,
                    mode: 'push',
                    b: null,
                    keys: ['name', 'description', 'lorebook'],
                });
                assert.equal(made.rel, lost.path, JSON.stringify(made));
                assert.deepEqual(
                    fs.readFileSync(path.join(rootB, 'User Avatars', 'missing.png')),
                    fs.readFileSync(path.join(process.env.ST_TEST_ROOT, 'public/img/user-default.png')),
                );
            }
            fs.writeFileSync(avatar, 'broken');
            const bad = await findLost();
            assert.ok(bad.artIssue && !bad.blocked);
            assert.equal(
                (await a('personSave44', { ...fill, a: bad, keys: ['title'], picture: false })).rel,
                lost.path,
            );
            assert.equal(fs.readFileSync(avatar, 'utf8'), 'broken');
            assert.equal((await undo()).rel, lost.path);
            assert.equal(fs.readFileSync(avatar, 'utf8'), 'broken');
            console.log('PASS missing avatar, text + lorebook, remote default, fill and undo, corrupt PNG intact');
            const settings = await inspect(preset);
            const presetCompare = await a('details43', settings);
            assert.equal(presetCompare.right.fields.temperature, 0.4);
            if (process.env.ST_TEST_ROOT) {
                const codec = await import(
                    pathToFileURL(path.join(process.env.ST_TEST_ROOT, 'src/character-card-parser.js')).href
                );
                const rel = 'characters/Book.png';
                for (const [dir, value] of [
                    [rootA, '电脑'],
                    [rootB, '手机'],
                ]) {
                    const image = codec.write(
                        png,
                        JSON.stringify({
                            data: {
                                name: 'book',
                                character_book: {
                                    name: 'book',
                                    entries: [
                                        { id: 0, content: value },
                                        { id: 1, content: value },
                                    ],
                                },
                            },
                        }),
                    );
                    fs.writeFileSync(path.join(dir, rel), image);
                }
                const req = await inspect(rel);
                assert.equal((await a('merge43', { ...req, keys: ['book:1'] })).rel, rel);
                const entries = JSON.parse(codec.read(fs.readFileSync(path.join(rootA, rel)))).data.character_book
                    .entries;
                assert.equal(entries[0].content, '电脑');
                assert.equal(entries[1].content, '手机');
            }
            console.log(
                'PASS 4.4 persona isolation, manual matching, copy, push/pull, stale checks, rollback, presets and embedded books',
            );
        }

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
