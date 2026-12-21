import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';

const source = fs
    .readFileSync(new URL('./plugins/lan-chat/index.mjs', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n');
const here = process.cwd(),
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-update-'));
const target = path.join(tmp, 'plugins/lan-chat/index.mjs');
const bundle = path.join(
    tmp,
    'public/scripts/extensions/third-party/SillyTavern-LAN-Chat/plugins/lan-chat/index.mjs',
);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
function build(n) {
    const script = source
        .slice(0, source.lastIndexOf('// lan-chat-signature: '))
        .replace(/const SERVICE_BUILD = \d+;/, 'const SERVICE_BUILD = ' + n + ';')
        .replace(/const publisher = '[^']+';/, "const publisher = '" + pub + "';");
    return (
        script + '// lan-chat-signature: ' + sign(null, Buffer.from(script), privateKey).toString('base64') + '\n'
    );
}
async function simulate(id) {
    const { init } = await import(pathToFileURL(target).href + '?test=' + id);
    let handle;
    init({
        post(_, handler) {
            handle = handler;
        },
    });
    return async (admin = true) => {
        let result;
        await handle(
            {
                user: { profile: { admin }, directories: { root: path.join(tmp, 'data/default-user') } },
                body: { op: 'installService441' },
            },
            {
                status() {
                    return this;
                },
                json(value) {
                    result = value;
                },
            },
        );
        return result;
    };
}
try {
    process.chdir(tmp);
    for (const loc of [target, bundle]) {
        fs.mkdirSync(path.dirname(loc), { recursive: true });
        fs.writeFileSync(loc, source);
    }
    assert.equal((await (await simulate('published'))()).state, 'current');
    const first = build(11),
        second = build(12);
    fs.writeFileSync(target, first);
    const run = await simulate('old');
    fs.writeFileSync(bundle, first.replaceAll('\n', '\r\n'));
    assert.equal((await run()).state, 'current');
    fs.writeFileSync(bundle, second.replace('const SERVICE_BUILD = 12;', 'const SERVICE_BUILD = 15;'));
    assert.match((await run()).error, /签名/);
    assert.equal(fs.readFileSync(target, 'utf8'), first);
    fs.writeFileSync(bundle, second);
    assert.match((await run(false)).error, /管理员/);
    assert.deepEqual(await run(), { state: 'updated', build: 12 });
    assert.equal(fs.readFileSync(target, 'utf8'), second);
    assert.equal((await run()).state, 'restart');
    const backups = fs.readdirSync(path.dirname(target)).filter((x) => x.endsWith('.bak'));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(target), backups[0]), 'utf8'), first);
    const reboot = await simulate('new');
    assert.equal((await reboot()).state, 'current');
    fs.writeFileSync(bundle, first);
    assert.match((await reboot()).error, /版本较旧/);
    assert.equal(fs.readFileSync(target, 'utf8'), second);
    fs.writeFileSync(target, second + '// local change\n');
    assert.match((await reboot()).error, /手动修改/);
    console.log(
        'PASS published signature, line endings, admin check, replacement, single backup, restart, downgrade and custom file protection',
    );
} finally {
    process.chdir(here);
    fs.rmSync(tmp, { recursive: true, force: true });
}
