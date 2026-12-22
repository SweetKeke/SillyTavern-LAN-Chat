import { verify } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import https from 'node:https';
import tls from 'node:tls';
import dgram from 'node:dgram';
import { randomInt, randomBytes, randomUUID, constants, createHash } from 'node:crypto';

export const info = { id: 'lan-chat', name: '同步', description: '局域网内容同步与聊天收发' };
const port = Number(process.env.ST_LAN_CHAT_PORT || 47321);
const limit = 8 * 1024 * 1024;
const wireLimit = limit * 3 + 65536;
const options = {
    minVersion: 'TLSv1.2',
    maxVersion: 'TLSv1.2',
    ciphers: 'PSK-AES256-GCM-SHA384',
    secureOptions: constants.SSL_OP_NO_TICKET,
};
let dirs, owner, storeFile, devices, server, udp, invitation;
const inbox = new Map(),
    found = new Map();
const reconnecting = new Map();
let discovery;

// 6 位配对码：一方点「允许配对」显示，另一方手输
let pin = null;
const pinKey = (code) =>
    createHash('sha256')
        .update('st-sync-pin:' + code)
        .digest();

/* ---------------- 内容同步 ---------------- */

// 每一类：相对用户目录的路径 + 文件匹配 + 是否递归
const CONTENT = [
    { id: 'characters', label: '角色卡', dirs: ['characters'], match: /\.(png|json)$/i, deep: true },
    { id: 'worlds', label: '世界书', dirs: ['worlds'], match: /\.json$/i },
    { id: 'presets', label: '对话预设', dirs: ['OpenAI Settings'], match: /\.json$/i, deep: true },
    {
        id: 'presets-other',
        label: '其他预设',
        dirs: ['TextGen Settings', 'KoboldAI Settings', 'NovelAI Settings'],
        match: /\.json$/i,
    },
    { id: 'prompts', label: '提示词', dirs: ['sysprompt', 'instruct', 'context', 'reasoning'], match: /\.json$/i },
    { id: 'quickreplies', label: '快速回复', dirs: ['QuickReplies'], match: /\.json$/i },
    { id: 'themes', label: '主题', dirs: ['themes'], match: /\.json$/i },
    { id: 'regex', label: '正则脚本', settings: 'extension_settings.regex' },
    { id: 'chats', label: '聊天进度', dirs: ['chats'], match: /\.jsonl$/i, deep: true },
    { id: 'groups', label: '群聊', dirs: ['groups', 'group chats'], match: /\.(jsonl|json)$/i },
];
const FILE_LIMIT = 8 * 1024 * 1024;

function walkContent(base, rel, cat, depth = 0, out = []) {
    if (depth > 4) return out;
    let rows;
    try {
        rows = fs.readdirSync(path.join(base, rel), { withFileTypes: true });
    } catch {
        return out;
    }
    for (const row of rows) {
        const next = path.posix.join(rel, row.name);
        if (row.isDirectory()) {
            if (cat.deep) walkContent(base, next, cat, depth + 1, out);
            continue;
        }
        if (!cat.match.test(row.name)) continue;
        try {
            const stat = fs.statSync(path.join(base, next));
            out.push({ path: next, name: row.name, size: stat.size, mtime: Math.round(stat.mtimeMs) });
        } catch {
            /* 扫描时消失 */
        }
    }
    return out;
}

function scanSettings(base, dotted) {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(path.join(base, 'settings.json'), 'utf8'));
    } catch {
        return [];
    }
    let node = data;
    for (const key of dotted.split('.')) {
        if (!node || typeof node !== 'object') return [];
        node = node[key];
    }
    return (Array.isArray(node) ? node : []).map((item, i) => {
        const body = JSON.stringify(item);
        return {
            path: dotted + '#' + (item?.id ?? item?.name ?? i),
            name: item?.name || item?.scriptName || '条目 ' + (i + 1),
            size: Buffer.byteLength(body),
            hash: createHash('sha1').update(body).digest('hex').slice(0, 12),
        };
    });
}

export function scanContent(base) {
    const out = {};
    for (const cat of CONTENT) {
        const items = [];
        if (cat.settings) items.push(...scanSettings(base, cat.settings));
        else for (const dir of cat.dirs) walkContent(base, dir, cat, 0, items);
        out[cat.id] = { label: cat.label, items };
    }
    return out;
}

// 只允许写进上面这些目录
function safeTarget(base, rel) {
    const clean = String(rel).replace(/\\/g, '/');
    requireValue(
        clean &&
            !/[:\0]/.test(clean) &&
            clean.split('/').every((part) => part && part !== '.' && part !== '..' && !/[. ]$/.test(part)),
        '路径无效',
    );
    const allowed = CONTENT.flatMap((c) => c.dirs || []).some(
        (dir) => clean === dir || clean.startsWith(dir + '/'),
    );
    requireValue(allowed, '不允许写入该路径');
    return path.join(base, clean);
}

function writeWithBackup(base, rel, buffer) {
    const dest = safeTarget(base, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) {
        fs.mkdirSync(dirs.backups, { recursive: true });
        fs.copyFileSync(
            dest,
            path.join(dirs.backups, 'porter-' + randomUUID() + path.extname(dest)),
            fs.constants.COPYFILE_EXCL,
        );
    }
    const tmp = dest + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, buffer, { flag: 'wx' });
    fs.renameSync(tmp, dest);
}

export function compareTrees(local, remote) {
    const out = [];
    for (const [id, remoteCat] of Object.entries(remote)) {
        const localCat = local[id] || { label: remoteCat.label, items: [] };
        const mine = new Map(localCat.items.map((item) => [item.path, item]));
        const seen = new Set();
        const rows = [];
        for (const item of remoteCat.items) {
            seen.add(item.path);
            const own = mine.get(item.path);
            if (!own) rows.push({ ...item, status: 'add' });
            else if (item.hash && own.hash && item.hash !== own.hash) rows.push({ ...item, status: 'mod' });
            else if (item.size !== own.size || Math.abs((item.mtime || 0) - (own.mtime || 0)) > 1000)
                rows.push({ ...item, status: 'mod' });
        }
        const gone = localCat.items.filter((item) => !seen.has(item.path));
        if (rows.length || gone.length) {
            out.push({
                id,
                label: remoteCat.label,
                add: rows.filter((r) => r.status === 'add').length,
                mod: rows.filter((r) => r.status === 'mod').length,
                del: gone.length,
                items: rows,
                deleted: gone,
            });
        }
    }
    return out.sort((a, b) => b.add + b.mod - (a.add + a.mod));
}
function requireValue(ok, message) {
    if (!ok) throw Error(message);
}
function local(ip) {
    return net.isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip);
}
function endpoint(ip, p) {
    requireValue(local(ip) && Number.isInteger(p) && p > 0 && p <= 65535, '请输入私有 IPv4 地址和有效端口');
    return { ip, port: p };
}
function save(next) {
    const tmp = storeFile + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, storeFile);
    devices = next;
}
function entries(dir) {
    return fs.readdirSync(dir, { withFileTypes: true });
}
function cards() {
    return entries(dirs.characters)
        .filter((x) => x.isFile() && x.name.endsWith('.png'))
        .map((x) => x.name.slice(0, -4));
}
function folder(card, create = false) {
    requireValue(cards().includes(card) && card !== '.' && card !== '..' && card, '请选择本机角色');
    const dir = path.join(dirs.chats, card);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir);
    if (fs.existsSync(dir)) requireValue(fs.lstatSync(dir).isDirectory(), '角色目录无效');
    return dir;
}
function list() {
    return cards().flatMap((card) => {
        const dir = folder(card);
        return fs.existsSync(dir)
            ? entries(dir)
                  .filter((x) => x.isFile() && x.name.endsWith('.jsonl'))
                  .map((x) => ({ card, file: x.name }))
            : [];
    });
}
function readChat({ card, file }) {
    requireValue(
        list().some((x) => x.card === card && x.file === file),
        '存档不存在',
    );
    const f = path.join(folder(card), file);
    requireValue(fs.statSync(f).size <= limit, '超过 8 MiB');
    return { card, file, data: fs.readFileSync(f, 'utf8') };
}
function receive(x) {
    requireValue(inbox.size < 4, '收件箱已满');
    requireValue(
        typeof x.card === 'string' &&
            typeof x.file === 'string' &&
            typeof x.data === 'string' &&
            Buffer.byteLength(x.data) <= limit,
        '无效存档',
    );
    const lines = x.data
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    requireValue(
        lines.length &&
            lines.every((row) => row && typeof row === 'object' && !Array.isArray(row)) &&
            lines.slice(1).every((row) => typeof row.mes === 'string'),
        '无效 JSONL',
    );
    inbox.set(randomUUID(), { card: x.card, file: x.file, data: x.data });
    return { message: '已进入接收端收件箱' };
}
function commit(b) {
    const x = inbox.get(b.id);
    requireValue(x, '请选择待接收项');
    const dir = folder(b.card, true);
    let name = '快传-' + randomUUID() + '.jsonl';
    if (b.replace) {
        requireValue(
            b.confirm === true && list().some((y) => y.card === b.card && y.file === b.replace),
            '覆盖需要确认已有存档',
        );
        name = b.replace;
    }
    const dest = path.join(dir, name),
        tmp = path.join(dir, randomUUID() + '.tmp');
    fs.writeFileSync(tmp, x.data, { flag: 'wx' });
    try {
        if (b.replace)
            fs.copyFileSync(
                dest,
                path.join(dirs.backups, 'lan-chat-' + randomUUID() + '.jsonl'),
                fs.constants.COPYFILE_EXCL,
            );
        fs.renameSync(tmp, dest);
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    inbox.delete(b.id);
    return { message: '已保存 ' + name };
}
async function body(stream) {
    let n = 0;
    const chunks = [];
    for await (const chunk of stream) {
        n += chunk.length;
        requireValue(n <= wireLimit, '数据过大');
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// One revision per changed resource, shared by all open browser tabs.
const changes = new Map();
let revision = 0;
const presetPath = /^(OpenAI Settings|TextGen Settings|KoboldAI Settings|NovelAI Settings)\/[^/]+\.json$/i;
const cardPath = /^characters\/[^/]+\.png$/i;
function changedResource(rel) {
    if (!presetPath.test(rel) && !cardPath.test(rel) && !personRecord.test(rel) && !rel.startsWith('chats/'))
        return;
    changes.set(rel, ++revision);
}
function changesSince(cursor) {
    return { revision, changes: [...changes].filter(([, n]) => n > cursor).map(([rel]) => rel) };
}
function localPreset(rel) {
    requireValue(typeof rel === 'string' && presetPath.test(rel), '请选择预设');
    const f = allowedFile(rel);
    requireValue(fs.statSync(f).size <= limit, '超大预设请刷新页面加载');
    return JSON.parse(fs.readFileSync(f, 'utf8'));
}

// Decode only image chunks. Large character metadata must never enter the thumbnail.
function artwork(file, full = false) {
    const fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    function read(pos, n) {
        const buf = Buffer.alloc(n);
        requireValue(fs.readSync(fd, buf, 0, n, pos) === n, '图片不完整');
        return buf;
    }
    try {
        const signature = read(0, 8);
        requireValue(signature.toString('hex') === '89504e470d0a1a0a', '不是 PNG');
        const parts = [signature];
        let pos = 8,
            used = 0;
        for (let i = 0; i < 16384 && pos + 12 <= size; i++) {
            const header = read(pos, 8),
                length = header.readUInt32BE(),
                type = header.toString('latin1', 4);
            requireValue(pos + 12 + length <= size, '图片不完整');
            if (i === 0) {
                requireValue(type === 'IHDR' && length === 13, '无效的 PNG 文件头');
                const dims = read(pos + 8, 8),
                    w = dims.readUInt32BE(),
                    h = dims.readUInt32BE(4);
                requireValue(w && h && w <= 8192 && h <= 8192 && w * h <= 12000000, '图片尺寸超出预览限制');
            }
            if (
                ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(type) ||
                (full &&
                    ['gAMA', 'cHRM', 'iCCP', 'sRGB', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT'].includes(
                        type,
                    ))
            ) {
                requireValue(type !== 'IHDR' || i === 0, '重复图片头');
                used += length + 12;
                requireValue(used <= 24 * 1024 * 1024, '图片过大，暂不预览');
                parts.push(read(pos, length + 12));
            }
            if (type === 'IEND') return Buffer.concat(parts);
            pos += length + 12;
        }
        throw Error('图片缺少结束标记');
    } finally {
        fs.closeSync(fd);
    }
}
const worldPath = /^worlds\/[^/]+\.json$/i;
const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const fieldNames = [
    'name',
    'description',
    'personality',
    'scenario',
    'first_mes',
    'alternate_greetings',
    'mes_example',
    'creator_notes',
    'system_prompt',
    'post_history_instructions',
    'tags',
    'creator',
    'character_version',
    'character_book',
    'group_only_greetings',
    'nickname',
    'creator_notes_multilingual',
    'source',
    'assets',
];
const safeKey = (key) => !['__proto__', 'prototype', 'constructor'].includes(key);
const validUid = (key) => /^(0|[1-9]\d{0,14})$/.test(key);
function checkEntry(key, value) {
    requireValue(validUid(key) && plain(value) && String(value.uid) === key, '世界书条目编号异常，无法安全合并');
}
async function readResource(rel, hash) {
    requireValue(
        typeof rel === 'string' &&
            (cardPath.test(rel) || worldPath.test(rel) || presetPath.test(rel)) &&
            typeof hash === 'string' &&
            hash.length === 64,
        '请选择角色卡或世界书',
    );
    const card = cardPath.test(rel);
    const codec = card ? await import(pathToFileURL(path.resolve('src/character-card-parser.js')).href) : null;
    const info = sourceInfo(rel, hash);
    requireValue(
        info.size <= (card ? 32 : 8) * 1024 * 1024,
        '详情支持 32 MiB 以内的 PNG 或 8 MiB 以内的世界书，仍可整份同步',
    );
    const file = allowedFile(rel),
        bytes = fs.readFileSync(file);
    requireValue(digest(bytes) === hash, '文件已变化，请重新检查');
    const root = JSON.parse(card ? codec.read(bytes) : bytes.toString('utf8'));
    requireValue(plain(root), '资源格式异常');
    const fields = Object.create(null);
    let art, artSize;
    if (card) {
        const data = root.data ?? root;
        requireValue(plain(data) && typeof data.name === 'string', '无法识别角色卡');
        for (const key of fieldNames) if (Object.hasOwn(data, key)) fields[key] = data[key];
        if (plain(data.extensions))
            for (const [key, value] of Object.entries(data.extensions))
                if (safeKey(key)) fields['ext.' + key] = value;
        const image = artwork(file, true);
        art = digest(image);
        artSize = image.length;
    } else if (presetPath.test(rel)) {
        for (const [key, value] of Object.entries(root)) if (safeKey(key)) fields[key] = value;
    } else {
        requireValue(plain(root.entries), '仅支持酒馆标准世界书');
        for (const [key, value] of Object.entries(root.entries)) {
            checkEntry(key, value);
            fields[key] = value;
        }
    }
    requireValue(Buffer.byteLength(JSON.stringify(fields)) <= FILE_LIMIT, '详情文本超过 8 MiB，请使用整份同步');
    return { root, bytes, codec, view: { fields, art, artSize } };
}
// Preserve the receiving PNG's text chunks verbatim for picture-only transfers.
// The incoming image was filtered before sending and is filtered again on receipt.
function replacePicture(image, original) {
    const chunks = [image.subarray(0, -12)];
    for (let pos = 8; pos + 12 <= original.length;) {
        const end = pos + 12 + original.readUInt32BE(pos);
        requireValue(end <= original.length, '角色卡数据不完整');
        const type = original.toString('ascii', pos + 4, pos + 8);
        if (['tEXt', 'iTXt', 'zTXt'].includes(type)) chunks.push(original.subarray(pos, end));
        if (type === 'IEND') break;
        pos = end;
    }
    chunks.push(image.subarray(-12));
    return Buffer.concat(chunks);
}
function picturePart({ rel, source, offset, hash, size }) {
    requireValue(typeof rel === 'string' && cardPath.test(rel) && source, '请选择角色 PNG');
    sourceInfo(rel, source);
    const image = artwork(allowedFile(rel), true);
    requireValue(digest(image) === hash && image.length === size, '卡面已变化，请重新检查');
    requireValue(
        Number.isSafeInteger(offset) && offset >= 0 && offset < size && offset % BLOCK === 0,
        '分块位置无效',
    );
    const bytes = image.subarray(offset, offset + BLOCK);
    return { offset, size, sum: digest(bytes), data: bytes.toString('base64') };
}
async function receivePicture(peer, spec, part, patch) {
    const { rel, expected, size, hash } = spec;
    requireValue(
        typeof rel === 'string' &&
            cardPath.test(rel) &&
            expected &&
            typeof spec.session === 'string' &&
            spec.session.length === 36 &&
            size <= 24 * 1024 * 1024,
        '无效卡面',
    );
    verifyTarget(rel, expected);
    const { file, offset } = storePart(peer, { ...spec, mode: 'picture431:' + spec.session }, part);
    if (offset < size) return { offset };
    try {
        const image = artwork(file, true);
        requireValue(image.length === size && digest(image) === hash, '卡面校验失败');
        return await mergeResource(rel, expected, patch, image);
    } finally {
        if (fs.existsSync(file)) fs.unlinkSync(file);
    }
}
async function transferPicture(peer, b, source, patch) {
    const { rel, mine, theirs, mode } = b,
        push = mode === 'push';
    const spec = {
        rel,
        session: randomUUID(),
        expected: push ? theirs : mine,
        source: push ? mine : theirs,
        hash: source.art,
        size: source.artSize,
    };
    requireValue(
        cardPath.test(rel) &&
            typeof spec.hash === 'string' &&
            Number.isSafeInteger(spec.size) &&
            spec.size > 0 &&
            spec.size <= 24 * 1024 * 1024,
        '请两端更新同步服务至 4.3.1',
    );
    for (let offset = 0; offset < spec.size; offset += BLOCK) {
        const args = { ...spec, offset };
        const part = push ? picturePart(args) : await call(currentPeer(peer), { op: 'readArt431', ...args });
        const result = push
            ? await call(currentPeer(peer), {
                  op: 'writeArt431',
                  ...spec,
                  part,
                  patch: offset + BLOCK >= spec.size ? patch : null,
              })
            : await receivePicture(currentPeer(peer), spec, part, patch);
        if (result.rel === rel) return result;
        requireValue(result.offset === offset + BLOCK, '卡面传输进度异常');
    }
    throw Error('未收到卡面保存确认，请重新检查');
}

async function mergeResource(rel, hash, patch, image) {
    requireValue(
        plain(patch) &&
            (image || Object.keys(patch).length > 0) &&
            Buffer.byteLength(JSON.stringify(patch)) <= FILE_LIMIT,
        '请选择要同步的内容，最多 8 MiB',
    );
    const { root, bytes, codec } = await readResource(rel, hash);
    for (const [key, value] of Object.entries(patch)) {
        if (presetPath.test(rel)) {
            requireValue(safeKey(key), '预设字段无效');
            root[key] = value;
        } else if (!codec) {
            checkEntry(key, value);
            root.entries[key] = value;
        } else {
            const data = root.data ?? root;
            if (key.startsWith('book:')) {
                const uid = key.slice(5);
                requireValue(
                    validUid(uid) &&
                        plain(value) &&
                        String(value.id) === uid &&
                        !Object.hasOwn(patch, 'character_book'),
                    '内嵌条目编号无效',
                );
                data.character_book ??= { entries: [] };
                const entries = data.character_book.entries;
                requireValue(
                    Array.isArray(entries) &&
                        entries.every((e) => validUid(String(e.id))) &&
                        new Set(entries.map((e) => String(e.id))).size === entries.length,
                    '内嵌条目编号不唯一',
                );
                const i = entries.findIndex((e) => String(e.id) === uid);
                if (i < 0) entries.push(value);
                else entries[i] = value;
            } else if (key.startsWith('ext.')) {
                const prop = key.slice(4);
                requireValue(safeKey(prop), '扩展字段无效');
                data.extensions ??= {};
                requireValue(plain(data.extensions), '扩展格式不兼容');
                data.extensions[prop] = value;
            } else {
                requireValue(fieldNames.includes(key), '未知角色字段');
                data[key] = value;
                if (
                    Object.hasOwn(root, key) ||
                    ['name', 'description', 'personality', 'first_mes', 'mes_example', 'scenario'].includes(key)
                )
                    root[key] = value;
                if (key === 'creator_notes' && Object.hasOwn(root, 'creatorcomment')) root.creatorcomment = value;
            }
        }
    }
    const json = JSON.stringify(root);
    let output = codec ? (Object.keys(patch).length ? codec.write(bytes, json) : bytes) : Buffer.from(json);
    if (image) {
        requireValue(codec, '请选择角色 PNG');
        const next = replacePicture(image, output);
        requireValue(codec.read(next) === codec.read(output), '角色设定校验失败');
        output = next;
    }
    requireValue(output.length <= (codec ? 32 : 8) * 1024 * 1024, '合并后文件超出详情限制');
    const tmp = allowedFile(rel) + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, output, { flag: 'wx', mode: 0o600 });
    try {
        return finishFile(tmp, rel, hash, digest(output), image ? '同步卡面及所选内容' : '同步所选内容');
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
}
async function compareResource(peer, b) {
    const { rel, mine, theirs, keys, mode } = b;
    const local = b.op === 'details43' && mine === null ? { fields: {} } : (await readResource(rel, mine)).view;
    if (b.op === 'details43') {
        const remote = theirs === null ? { fields: {} } : await call(peer, { op: 'fields43', rel, hash: theirs });
        requireValue(plain(remote.fields), '请更新对方同步服务');
        return { left: local, right: remote };
    }
    requireValue(
        b.confirm === true &&
            ['push', 'pull'].includes(mode) &&
            Array.isArray(keys) &&
            (keys.length > 0 || b.op === 'picture431'),
        '请确认同步方向和内容',
    );
    const source = mode === 'push' ? local : await call(peer, { op: 'fields43', rel, hash: theirs });
    const patch = Object.create(null);
    for (const key of keys) {
        if (cardPath.test(rel) && typeof key === 'string' && key.startsWith('book:')) {
            const found = source.fields.character_book?.entries?.filter((e) => String(e.id) === key.slice(5));
            requireValue(found?.length === 1, '内嵌条目无法匹配');
            patch[key] = found[0];
            continue;
        }
        requireValue(typeof key === 'string' && Object.hasOwn(source.fields, key), '所选内容已变化');
        patch[key] = source.fields[key];
    }
    if (b.op === 'picture431') return transferPicture(peer, b, source, patch);
    if (mode === 'push') {
        verifyTarget(rel, mine);
        return call(peer, { op: 'merge43', rel, hash: theirs, patch });
    }
    return mergeResource(rel, mine, patch);
}
const personaPath = /^personas\/[^/\\:\0]+\.png$/i;
const personRecord = /^personas\/[^/\\:\0]+\.[a-z0-9]{1,12}$/i;
const personKeys = ['name', 'title', 'description', 'position', 'depth', 'role', 'lorebook'];
const emptyPerson = { name: '', title: '', description: '', position: 0, depth: 2, role: 0, lorebook: '' };
function personFile(rel) {
    requireValue(typeof rel === 'string' && personaPath.test(rel), '请选择 PNG 用户头像');
    const name = rel.slice(9);
    const folder = path.join(dirs.root, 'User Avatars'),
        file = path.join(folder, name);
    requireValue(
        fs.lstatSync(folder).isDirectory() && !/^(con|nul|prn|aux|com\d|lpt\d)\./i.test(name),
        '头像目录或文件名无效',
    );
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat) requireValue(stat.isFile(), '不支持链接头像');
    return file;
}
function readPeople() {
    const file = path.join(dirs.root, 'settings.json');
    requireValue(fs.lstatSync(file).isFile(), '设置文件不可用');
    const bytes = fs.readFileSync(file),
        data = JSON.parse(bytes.toString('utf8')),
        power = data.power_user;
    requireValue(plain(power) && plain(power.personas) && plain(power.persona_descriptions), '用户设定未初始化');
    return { file, bytes, data, power };
}
function personState(rel, power) {
    requireValue(typeof rel === 'string' && personRecord.test(rel), '用户设定标识无效');
    const name = rel.slice(9);
    if (!Object.hasOwn(power.personas, name)) return null;
    const meta = power.persona_descriptions[name] ?? {};
    const fields = { ...emptyPerson, name: power.personas[name] };
    for (const k of personKeys.slice(1)) fields[k] = meta[k] ?? emptyPerson[k];
    let metaArt;
    try {
        const file = personFile(rel),
            stat = fs.statSync(file);
        requireValue(stat.size > 0, '头像文件为空');
        requireValue(stat.size <= FILE_LIMIT, '头像超过 8 MiB');
        const key = [stat.size, stat.ctimeMs, stat.mtimeMs, stat.ino].join('/');
        if (cache.get(rel)?.key !== key) {
            let art, artIssue;
            try {
                artwork(file);
                art = fileHash(file);
            } catch (e) {
                artIssue = e.code ? readIssue(e, true) : '头像 PNG 损坏或尺寸超限';
            }
            cache.set(rel, { key, art, artIssue });
        }
        const { art, artIssue } = cache.get(rel);
        metaArt = { art, artIssue, size: stat.size, mtime: stat.mtimeMs };
    } catch (err) {
        metaArt = { artIssue: readIssue(err, true), missingArt: err.code === 'ENOENT', size: 0, mtime: 0 };
    }
    return { fields, ...metaArt, hash: digest(JSON.stringify([fields, metaArt.art ?? metaArt.artIssue])) };
}
// Only expose known diagnostic strings, never OS paths or chat excerpts.
function readIssue(err, person = false) {
    if (err.code === 'ENOENT') return person ? '缺少头像文件，用户设定仍在' : '文件已移动或删除';
    if (['EPERM', 'EACCES'].includes(err.code)) return '没有读取权限';
    if (err.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return '聊天不是有效的 UTF-8';
    if (
        [
            '头像文件为空',
            '头像超过 8 MiB',
            '头像目录或文件名无效',
            '不支持链接头像',
            '文件路径无效',
            '不支持链接文件',
            '文件类型不支持',
            '空聊天',
            '文件为空',
            '文件超过 512 MiB',
            '聊天格式无效',
            '单条消息过大',
        ].includes(err.message)
    )
        return err.message;
    if (err.message === '请选择 PNG 用户头像') return '头像文件名或格式不受支持，需要 PNG';
    if (/^聊天第 [0-9]+ 行(格式无效|过长)$/.test(err.message)) return err.message;
    return person ? '头像暂时无法读取' : '文件暂时无法读取';
}
function listPeople() {
    const items = [];
    if (!fs.existsSync(path.join(dirs.root, 'settings.json'))) return items;
    const { power } = readPeople();
    for (const [name, label] of Object.entries(power.personas)) {
        const rel = 'personas/' + name;
        const row = {
            id: 'personas',
            path: rel,
            name: label,
            title: power.persona_descriptions[name]?.title || '',
        };
        try {
            const { fields, ...meta } = personState(rel, power);
            items.push({ ...row, ...meta });
        } catch (e) {
            items.push({ ...row, blocked: true, reason: readIssue(e, true) });
        }
    }
    return items;
}
function getPerson(rel, hash, picture = false) {
    const p = personState(rel, readPeople().power);
    requireValue(p && p.hash === hash, '用户设定已变化，请重新检查');
    if (picture) {
        requireValue(p.art, '来源头像不可用，可以单独同步设定');
        const image = fs.readFileSync(personFile(rel));
        requireValue(digest(image) === p.art, '头像已变化');
        p.png = image.toString('base64');
    }
    return p;
}
function atomicReplace(file, bytes) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
    try {
        fs.renameSync(tmp, file);
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
}
function savePerson({ rel, expected, patch, png, copy }, missing = null, removeArt = false) {
    const settings = readPeople(),
        { power } = settings;
    requireValue(
        plain(patch) &&
            Object.keys(patch).every((k) => personKeys.includes(k) && typeof patch[k] === typeof emptyPerson[k]) &&
            (png || Object.keys(patch).length),
        '人设字段无效',
    );
    if (copy) {
        rel = 'personas/' + randomUUID() + '.png';
        expected = null;
    }
    const old = personState(rel, power),
        name = rel.slice(9);
    requireValue((old?.hash ?? null) === expected, '目标人设已变化，请重新检查');
    const useDefault = !old && !png;
    if (useDefault) png = fs.readFileSync(path.resolve('public/img/user-default.png')).toString('base64');
    const touchArt = !!png || removeArt;
    if (touchArt && old)
        requireValue(
            old.art || old.missingArt,
            '目标头像不可读取，为保护原图请先在酒馆中重新上传。文字设定可以单独同步。',
        );
    const file = touchArt ? personFile(rel) : null;
    requireValue(
        old ||
            (!fs.existsSync(file) &&
                !Object.hasOwn(power.persona_descriptions, name) &&
                png &&
                patch.name?.trim()),
        '新建人设需要名称和头像，重名文件请另存',
    );
    const previous = touchArt && old?.art ? fs.readFileSync(file) : null;
    const image = png ? Buffer.from(png, 'base64') : null;
    if (png)
        requireValue(
            image.length <= FILE_LIMIT &&
                image.length >= 33 &&
                image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
                image.readUInt32BE(16) * image.readUInt32BE(20) <= 12000000,
            '需要有效的 PNG 头像，最大 8 MiB、1200 万像素',
        );
    const id = randomUUID();
    const previousMeta = power.persona_descriptions[name] ?? {};
    const absent = personKeys.slice(1).filter((k) => !Object.hasOwn(previousMeta, k));
    const { name: label, ...meta } = { ...(old ? { name: old.fields.name } : emptyPerson), ...patch };
    requireValue(label.trim(), '用户名称不能为空');
    power.personas[name] = label;
    power.persona_descriptions[name] = { ...previousMeta, ...meta };
    if (missing) for (const k of missing) if (personKeys.includes(k)) delete power.persona_descriptions[name][k];
    if (png) {
        const verifyFile = path.join(dirs.root, '.lan-check-' + randomUUID() + '.tmp');
        fs.writeFileSync(verifyFile, image, { mode: 0o600, flag: 'wx' });
        try {
            artwork(verifyFile);
        } finally {
            fs.unlinkSync(verifyFile);
        }
    }
    if (old) {
        fs.mkdirSync(dirs.backups, { recursive: true });
        fs.writeFileSync(
            path.join(dirs.backups, 'sync-' + id + '.bak'),
            JSON.stringify({
                patch: old.fields,
                missing: absent,
                png: previous?.toString('base64'),
                removeArt: touchArt && old.missingArt === true,
            }),
            { flag: 'wx', mode: 0o600 },
        );
    }
    const next = Buffer.from(JSON.stringify(settings.data, null, 4));
    requireValue(
        settings.bytes.equals(fs.readFileSync(settings.file)) &&
            (!touchArt ||
                (old?.art
                    ? fileHash(file) === old.art && digest(previous) === old.art
                    : !fs.lstatSync(file, { throwIfNoEntry: false }))),
        '设置正在更新，请重新检查',
    );
    if (removeArt) {
        requireValue(previous && !png, '不能恢复此头像');
        fs.unlinkSync(file);
    } else if (png) atomicReplace(file, image);
    try {
        requireValue(settings.bytes.equals(fs.readFileSync(settings.file)), '设置正在更新，请重试');
        if (Object.keys(patch).length) atomicReplace(settings.file, next);
    } catch (e) {
        if (touchArt) {
            if (previous) atomicReplace(file, previous);
            else fs.unlinkSync(file);
        }
        throw e;
    }
    cache.delete(rel);
    const after = personState(rel, power).hash;
    try {
        record({
            id,
            rel,
            action: missing ? '恢复用户设定' : '同步用户设定',
            time: Date.now(),
            before: expected,
            after,
        });
    } catch {
        return { rel, message: '人设已保存，但历史记录写入失败' };
    }
    return {
        rel,
        message: useDefault
            ? '已新建用户设定，使用默认头像'
            : png && !Object.keys(patch).length
              ? '已保存头像'
              : '已保存用户设定',
    };
}
function restorePerson(item) {
    const { patch, png, missing, removeArt } = JSON.parse(
        fs.readFileSync(path.join(dirs.backups, 'sync-' + item.id + '.bak'), 'utf8'),
    );
    return savePerson({ rel: item.rel, expected: item.after, patch, png }, missing ?? [], removeArt === true);
}
async function personAction(peer, b) {
    const { a, b: remote, mode, keys, picture, copy } = b;
    const read = (item, other, image = false) =>
        !item
            ? { fields: {} }
            : other
              ? call(currentPeer(peer), { op: 'getPerson44', rel: item.path, hash: item.hash, picture: image })
              : getPerson(item.path, item.hash, image);
    if (b.op === 'personDetails44') return { left: await read(a, false), right: await read(remote, true) };
    requireValue(b.confirm === true && ['push', 'pull'].includes(mode) && Array.isArray(keys), '请确认同步方向');
    const push = mode === 'push',
        target = push ? remote : a,
        source = push ? a : remote;
    requireValue(source, '来源人设不存在');
    const data = await read(source, !push, picture);
    const patch = {};
    for (const k of keys) {
        requireValue(personKeys.includes(k), '不支持的字段');
        patch[k] = data.fields[k];
    }
    const spec = {
        rel: target?.path ?? source.path,
        expected: target?.hash ?? null,
        copy: !!copy || (!target && !personaPath.test(source.path)),
        patch,
        png: picture ? data.png : undefined,
    };
    return push ? call(currentPeer(peer), { ...spec, op: 'savePerson44' }) : savePerson(spec);
}
function portraitFile(rel, hash) {
    if (personaPath.test(rel)) {
        const file = personFile(rel);
        requireValue(hash && fileHash(file) === hash, '头像已变化');
        return file;
    }
    requireValue(cardPath.test(rel), '请选择卡面');
    sourceInfo(rel, hash);
    return allowedFile(rel);
}

const defaults = new Map();
let defaultPixels;
function pixels(image) {
    const { width, height, data } = image.bitmap;
    return width + 'x' + height + ':' + digest(data);
}
async function isDefault(rel, hash) {
    requireValue(
        (cardPath.test(rel) || personaPath.test(rel)) && typeof hash === 'string' && hash.length === 64,
        '请选择角色卡',
    );
    portraitFile(rel, hash);
    if (defaults.has(hash)) return defaults.get(hash);
    const { Jimp } = await import(pathToFileURL(path.resolve('src/jimp.js')).href);
    defaultPixels ??= new Map();
    const ref = personaPath.test(rel) ? 'user-default.png' : 'ai4.png';
    if (!defaultPixels.has(ref))
        defaultPixels.set(ref, pixels(await Jimp.read(artwork(path.resolve('public/img', ref)))));
    const fp = defaultPixels.get(ref);
    const bytes = artwork(portraitFile(rel, hash));
    const dims = bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20) + ':';
    const match = fp.startsWith(dims) && pixels(await Jimp.read(bytes)) === fp;
    portraitFile(rel, hash);
    if (defaults.size >= 4096) defaults.delete(defaults.keys().next().value);
    defaults.set(hash, match);
    return match;
}

let thumbnailQueue = Promise.resolve();
const thumbnails = new Map();
async function thumbnail(rel, hash) {
    requireValue(
        typeof rel === 'string' &&
            (cardPath.test(rel) || personaPath.test(rel)) &&
            typeof hash === 'string' &&
            hash.length === 64,
        '无效的角色卡',
    );
    portraitFile(rel, hash);
    if (thumbnails.has(hash)) return thumbnails.get(hash);
    const { Jimp, JimpMime } = await import(pathToFileURL(path.join(process.cwd(), 'src', 'jimp.js')).href);
    const image = await Jimp.read(artwork(portraitFile(rel, hash)));
    image.scaleToFit({ w: 240, h: 320 });
    const bytes = await image.getBuffer(JimpMime.jpeg, { quality: 82, jpegColorSpace: 'ycbcr' });
    requireValue(bytes.length <= 256 * 1024, '缩略图太大');
    portraitFile(rel, hash);
    const result = { jpeg: bytes.toString('base64') };
    if (thumbnails.size >= 64) thumbnails.delete(thumbnails.keys().next().value);
    thumbnails.set(hash, result);
    return result;
}
function queuedThumb(rel, hash) {
    const job = thumbnailQueue.then(() => thumbnail(rel, hash));
    thumbnailQueue = job.catch(() => {});
    return job;
}

const readers = new Map();
function watch(b) {
    for (const [key, entry] of readers) if (Date.now() - entry.time > 45000) readers.delete(key);
    readers.set(String(b.tab), { time: Date.now(), active: b.active, busy: b.busy });
    return changesSince(Number.isSafeInteger(b.cursor) ? b.cursor : revision);
}
function occupied(rel) {
    return [...readers.values()].some((x) => Date.now() - x.time < 45000 && (x.busy || x.active === rel));
}
function storage() {
    return path.join(dirs.root, 'lan-chat-history.json');
}
function history() {
    return fs.existsSync(storage()) ? JSON.parse(fs.readFileSync(storage(), 'utf8')) : [];
}
function record(item) {
    changedResource(item.rel);
    const tmp = storage() + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify([item, ...history()].slice(0, 200)), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, storage());
}
function allowedFile(rel) {
    requireValue(
        typeof rel === 'string' &&
            !/[\\:\0]/.test(rel) &&
            rel.split('/').every((s) => s && s !== '.' && s !== '..' && !/[. ]$/.test(s)),
        '文件路径无效',
    );
    const parts = rel.split('/');
    const cat = CONTENT.find(
        (c) => c.dirs?.includes(parts[0]) && c.match.test(rel) && (c.deep || parts.length === 2),
    );
    requireValue(cat && parts.length >= 2 && parts.length <= 6, '文件类型不支持');
    let f = dirs.root;
    for (const s of parts) {
        f = path.join(f, s);
        if (fs.existsSync(f)) requireValue(!fs.lstatSync(f).isSymbolicLink(), '不支持链接文件');
    }
    return safeTarget(dirs.root, rel);
}
function readBytes(rel) {
    const f = allowedFile(rel);
    if (!fs.existsSync(f)) return null;
    requireValue(fs.statSync(f).size <= FILE_LIMIT, '文件超过 8 MiB');
    return fs.readFileSync(f);
}
function parseChat(buf) {
    const lines = buf
        .toString('utf8')
        .trim()
        .split(/\r?\n/)
        .map((x) => JSON.parse(x));
    requireValue(
        lines[0] &&
            typeof lines[0] === 'object' &&
            !Array.isArray(lines[0]) &&
            lines.slice(1).every((x) => typeof x?.mes === 'string'),
        '聊天格式无效',
    );
    return lines;
}
const cache = new Map();
function catalog(includePeople = false) {
    const result = [];
    if (cache.size > 20000) cache.clear();
    for (const [id, cat] of Object.entries(scanContent(dirs.root))) {
        if (id === 'regex') continue;
        for (const item of cat.items) {
            const rel = item.path;
            try {
                const value = sourceInfo(rel);
                result.push({ ...value, id, active: occupied(rel) });
            } catch (e) {
                result.push({ ...item, id, blocked: true, reason: readIssue(e) });
            }
        }
    }
    let peopleError;
    if (includePeople) {
        try {
            result.push(...listPeople());
        } catch {
            peopleError = '用户设定暂不可用';
        }
    }
    return {
        version: 4,
        features44: true,
        pushCopy: true,
        peopleError,
        resources42: true,
        details43: true,
        picture431: true,
        chunkSize: BLOCK,
        items: result,
    };
}
function snapshot(rel, expected) {
    const buf = readBytes(rel);
    requireValue((buf ? digest(buf) : null) === expected, '存档已变化，请重新检查');
    return buf;
}
function packet(rel, hash) {
    const bytes = snapshot(rel, hash);
    requireValue(bytes, '文件不存在');
    return { data: bytes.toString('base64') };
}
export function relationship(left, right) {
    if (!left) return 'receive';
    if (!right) return 'send';
    if (left.equals(right)) return 'same';
    const a = parseChat(left),
        b = parseChat(right);
    if (
        a.length === b.length ||
        !a.slice(0, Math.min(a.length, b.length)).every((v, i) => JSON.stringify(v) === JSON.stringify(b[i]))
    )
        return 'fork';
    return a.length < b.length ? 'ahead' : 'behind';
}
function preview(buf) {
    return buf
        ? parseChat(buf)
              .slice(1)
              .slice(-3)
              .map((x) => ({ name: String(x.name || '').slice(0, 40), mes: x.mes.slice(0, 220) }))
        : [];
}
function writeChecked(rel, bytes, expected, action) {
    const dest = allowedFile(rel);
    requireValue(bytes.length && bytes.length <= FILE_LIMIT, '文件为空或太大');
    if (rel.startsWith('chats/')) {
        requireValue(rel.split('/').length === 3 && cards().includes(rel.split('/')[1]), '请先导入对应角色卡');
        parseChat(bytes);
        requireValue(!occupied(rel), '该聊天正打开或生成中，请切换到其他聊天再试');
    }
    if (rel.endsWith('.json')) JSON.parse(bytes.toString('utf8'));
    const old = snapshot(rel, expected);
    const id = randomUUID();
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (old) {
        fs.mkdirSync(dirs.backups, { recursive: true });
        fs.writeFileSync(path.join(dirs.backups, 'sync-' + id + '.bak'), old, { flag: 'wx', mode: 0o600 });
    }
    const tmp = dest + '.' + id + '.tmp';
    try {
        fs.writeFileSync(tmp, bytes, { flag: 'wx' });
        snapshot(rel, expected);
        fs.renameSync(tmp, dest);
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    const result = { id, rel, action, time: Date.now(), before: expected, after: digest(bytes) };
    try {
        record(result);
    } catch {
        return { message: '文件已保存，但历史记录写入失败', rel };
    }
    return { message: '已保存', rel };
}
async function transfer(peer, b) {
    const rel = b.rel;
    const local = snapshot(rel, b.mine);
    const chat = rel.startsWith('chats/');
    if (b.mode === 'push') {
        requireValue(local && b.confirm === true, '发送前请确认');
        return call(peer, { op: 'put4', rel, mine: b.theirs, data: local.toString('base64') });
    }
    const other = b.theirs
        ? Buffer.from(
              (await call(peer, { op: 'file4', rel, hash: b.theirs, automatic: b.mode === 'auto' })).data,
              'base64',
          )
        : null;
    currentPeer(peer);
    requireValue(!other || digest(other) === b.theirs, '接收内容不一致');
    const state = chat ? relationship(local, other) : 'resource';
    if (b.mode === 'preview')
        return { state, left: chat ? preview(local) : [], right: chat ? preview(other) : [] };
    requireValue(other, '对方没有该文件');
    if (b.mode === 'auto') {
        requireValue(
            chat && state === 'ahead' && b.mine && b.mine === b.baseline && !occupied(rel),
            '不符合自动续聊条件',
        );
        return writeChecked(rel, other, b.mine, '自动导入');
    }
    requireValue(b.confirm === true, '导入前请确认');
    if (b.mode === 'copy' && chat) {
        const target = rel.slice(0, -6) + '-分支-' + randomUUID().slice(0, 8) + '.jsonl';
        return writeChecked(target, other, null, '保留分支');
    }
    requireValue(b.mode === 'pull', '操作无效');
    return writeChecked(rel, other, b.mine, '导入');
}

// 4.1: one authenticated request per block. Only offsets and progress reach the browser.
const BLOCK = 5 * 1024 * 1024,
    MAX_FILE = 512 * 1024 * 1024;
function* blocks(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const buf = Buffer.allocUnsafe(256 * 1024);
        let n,
            total = 0;
        while ((n = fs.readSync(fd, buf, 0, buf.length, null))) {
            total += n;
            requireValue(total <= MAX_FILE, '文件超过 512 MiB');
            yield buf.subarray(0, n);
        }
    } finally {
        fs.closeSync(fd);
    }
}
function fileHash(file) {
    const hash = createHash('sha256');
    for (const bytes of blocks(file)) hash.update(bytes);
    return hash.digest('hex');
}
function verifyTarget(rel, expected) {
    const f = allowedFile(rel);
    requireValue((fs.existsSync(f) ? fileHash(f) : null) === expected, '存档已变化，请重新检查');
    return f;
}
// Compare canonical JSONL records including metadata without materializing the chat.
function chatSummary(file, prefix = Infinity) {
    const bindings = {};
    const hash = createHash('sha256'),
        body = createHash('sha256'),
        tail = [];
    let lineNumber = 0;
    let pending = '',
        count = -1;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    function line(s) {
        lineNumber++;
        if (!s.trim()) return;
        requireValue(s.length <= limit, '聊天第 ' + lineNumber + ' 行过长');
        let obj;
        try {
            obj = JSON.parse(s);
        } catch {
            throw Error('聊天第 ' + lineNumber + ' 行格式无效');
        }
        requireValue(
            obj && typeof obj === 'object' && !Array.isArray(obj) && (count < 0 || typeof obj.mes === 'string'),
            '聊天第 ' + lineNumber + ' 行格式无效',
        );
        count++;
        if (!count && obj.chat_metadata != null) {
            if (!plain(obj.chat_metadata)) bindings.invalid = true;
            for (const [field, key] of [
                ['persona', 'persona'],
                ['world_info', 'world'],
            ]) {
                const value = obj.chat_metadata[field];
                if (value == null || value === '') continue;
                if (typeof value === 'string' && value.length <= 255 && !/[/\\\x00-\x1f]/.test(value))
                    bindings[key] = value;
                else bindings.invalid = true;
            }
        }
        if (count <= prefix) hash.update(JSON.stringify(obj) + '\n');
        if (count > 0 || typeof obj.mes === 'string') {
            body.update(JSON.stringify([obj.name ?? '', !!obj.is_user, !!obj.is_system, obj.mes]) + '\n');
            tail.push({ name: String(obj.name || '').slice(0, 40), mes: obj.mes.slice(0, 220) });
            if (tail.length > 3) tail.shift();
        }
    }
    for (const bytes of blocks(file)) {
        const rows = (pending + decoder.decode(bytes, { stream: true })).split('\n');
        pending = rows.pop();
        requireValue(pending.length <= limit, '单条消息过大');
        for (const s of rows) line(s);
    }
    pending += decoder.decode();
    if (pending.trim()) line(pending);
    requireValue(count >= 0, '空聊天');
    return { count, tail, bindings, prefix: hash.digest('hex'), bodyHash: body.digest('hex') };
}
// Read only on explicit request. Keep a single network block and two current records.
async function* peerChatBlocks(peer, rel, hash) {
    let offset = 0,
        size;
    const checksum = createHash('sha256');
    do {
        const part = await call(currentPeer(peer), { op: 'read41', rel, hash, offset });
        size ??= part.size;
        requireValue(
            Number.isSafeInteger(size) &&
                size > 0 &&
                size <= MAX_FILE &&
                size === part.size &&
                part.offset === offset,
            '对端文件已变化',
        );
        const data = Buffer.from(part.data, 'base64');
        requireValue(
            data.length === Math.min(BLOCK, size - offset) && digest(data) === part.sum,
            '读取聊天时分块校验失败',
        );
        checksum.update(data);
        offset += data.length;
        yield data;
    } while (offset < size);
    requireValue(checksum.digest('hex') === hash, '对端聊天已变化，请重新检查');
}
async function* chatRecords(chunks) {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let rest = '';
    for await (const chunk of chunks) {
        const rows = (rest + decoder.decode(chunk, { stream: true })).split('\n');
        rest = rows.pop();
        requireValue(rest.length <= limit, '聊天行过长');
        for (const row of rows) {
            requireValue(row.length <= limit, '聊天行过长');
            if (row.trim()) yield JSON.parse(row);
        }
    }
    rest += decoder.decode();
    if (rest.trim()) yield JSON.parse(rest);
}
function recordDiff(a, b, index) {
    const labels = {
        mes: '正文',
        name: '发言人',
        is_user: '用户身份',
        is_system: '系统消息',
        swipes: '备选回复',
        swipe_id: '当前回复序号',
        swipe_info: '备选回复信息',
        send_date: '发送时间',
        chat_metadata: '聊天设置',
        extra: '附加信息',
        create_date: '创建时间',
        gen_started: '生成开始时间',
        gen_finished: '生成结束时间',
    };
    const fields = [];
    let total = 0;
    function visit(x, y, key, depth) {
        if (x === y) return;
        if (
            depth < 5 &&
            x &&
            y &&
            typeof x === 'object' &&
            typeof y === 'object' &&
            Array.isArray(x) === Array.isArray(y)
        ) {
            const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
            if (!depth && keys.delete('mes')) visit(x.mes, y.mes, '正文', 1);
            for (const k of keys) {
                const part = Array.isArray(x)
                    ? '第 ' + (Number(k) + 1) + ' 项'
                    : Object.hasOwn(labels, k)
                      ? labels[k]
                      : k.slice(0, 70);
                visit(
                    Object.hasOwn(x, k) ? x[k] : undefined,
                    Object.hasOwn(y, k) ? y[k] : undefined,
                    key ? key + ' · ' + part : part,
                    depth + 1,
                );
            }
            return;
        }
        const str = (v) => (v === undefined ? '（无）' : typeof v === 'string' ? v : JSON.stringify(v));
        const l = str(x),
            r = str(y);
        if (l === r && typeof x === typeof y) return;
        if (++total > 12) return;
        let i = 0;
        while (i < Math.min(l.length, r.length) && l[i] === r[i]) i++;
        const start = Math.max(0, i - 75);
        function excerpt(text) {
            return (start ? '…' : '') + text.slice(start, start + 250) + (text.length > start + 250 ? '…' : '');
        }
        fields.push({ key, left: excerpt(l), right: excerpt(r), at: i + 1 });
    }
    if (!a || !b) {
        const v = a ?? b;
        return {
            index,
            only: a ? 'local' : 'remote',
            text: String(v.name || '').slice(0, 60) + ' ' + String(v.mes ?? '').slice(0, 240),
        };
    }
    visit(a, b, '', 0);
    return total ? { index, fields, total } : null;
}
async function chatDifferences(peer, { rel, mine, theirs, skip = 0 }) {
    requireValue(
        typeof rel === 'string' &&
            rel.startsWith('chats/') &&
            rel.endsWith('.jsonl') &&
            mine &&
            theirs &&
            Number.isSafeInteger(skip) &&
            skip >= 0,
        '请选择两端都有的聊天',
    );
    const file = verifyTarget(rel, mine),
        left = chatRecords(blocks(file)),
        right = chatRecords(peerChatBlocks(peer, rel, theirs));
    let index = 0,
        total = 0,
        firstMessage;
    const rows = [];
    try {
        for (;;) {
            const x = await left.next(),
                y = await right.next();
            if (x.done && y.done) break;
            const diff = recordDiff(x.value, y.value, index);
            if (diff) {
                if (index > 0) firstMessage ??= index;
                if (total++ >= skip && rows.length < 20) rows.push(diff);
            }
            index++;
        }
    } finally {
        await left.return();
        await right.return();
    }
    verifyTarget(rel, mine);
    return { rows, total, firstMessage };
}

function brief(rel, hash, prefix) {
    requireValue(rel.startsWith('chats/') && hash, '请选择聊天');
    return chatSummary(verifyTarget(rel, hash), prefix);
}
async function compareLarge(peer, b) {
    const { rel, mine, theirs } = b;
    let left = mine ? brief(rel, mine) : null;
    const right = theirs ? await call(peer, { op: 'brief41', rel, hash: theirs, prefix: left?.count }) : null;
    if (left && right && left.count > right.count) left = brief(rel, mine, right.count);
    const state = !left
        ? 'receive'
        : !right
          ? 'send'
          : left.prefix !== right.prefix || left.count === right.count
            ? 'fork'
            : left.count < right.count
              ? 'ahead'
              : 'behind';
    return { state, left: left?.tail || [], right: right?.tail || [] };
}
function sourceInfo(rel, hash) {
    const f = allowedFile(rel),
        stat = fs.statSync(f);
    requireValue(stat.isFile() && stat.size > 0, '文件为空');
    requireValue(stat.size <= MAX_FILE, '文件超过 512 MiB');
    const key = JSON.stringify([stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino]);
    const row = cache.get(rel);
    if (row?.key !== key) {
        const value = { path: rel, size: stat.size, mtime: Math.round(stat.mtimeMs), hash: fileHash(f) };
        if (rel.startsWith('chats/')) {
            const { count, bodyHash, bindings } = chatSummary(f);
            Object.assign(value, { count, bodyHash, bindings });
        }
        cache.set(rel, { key, value });
    }
    const item = cache.get(rel).value;
    if (hash !== undefined) requireValue(hash && hash === item.hash, '源文件已变化，请重新检查');
    return item;
}
function readPart(b) {
    const { rel, hash, offset } = b;
    if (b.automatic) requireValue(!occupied(rel), '对方正在聊天');
    const { size } = sourceInfo(rel, hash);
    requireValue(
        hash && Number.isSafeInteger(offset) && offset >= 0 && offset < size && offset % BLOCK === 0,
        '分块位置无效',
    );
    const data = Buffer.alloc(Math.min(size - offset, BLOCK)),
        fd = fs.openSync(allowedFile(rel), 'r');
    try {
        let n = 0;
        while (n < data.length) {
            const got = fs.readSync(fd, data, n, data.length - n, offset + n);
            requireValue(got > 0, '源文件已变化');
            n += got;
        }
    } finally {
        fs.closeSync(fd);
    }
    return { offset, size, sum: digest(data), data: data.toString('base64') };
}
let lastSweep = 0;
function expireParts(dir) {
    const now = Date.now();
    if (now - lastSweep < 3600000) return;
    lastSweep = now;
    for (const name of fs.readdirSync(dir)) {
        if (!/^[0-9a-f]{64}\.part$/.test(name)) continue;
        const file = path.join(dir, name);
        try {
            const stat = fs.lstatSync(file);
            if (stat.isFile() && now - stat.mtimeMs > 7 * 86400000) fs.unlinkSync(file);
        } catch {
            /* A locked temporary file can wait for the next sweep. */
        }
    }
}
function stage(peer, b) {
    const { hash, rel, size, expected } = b;
    requireValue(
        expected === null || (typeof expected === 'string' && /^[0-9a-f]{64}$/.test(expected)),
        '目标版本无效',
    );
    allowedFile(rel);
    requireValue(
        typeof hash === 'string' &&
            /^[a-f0-9]{64}$/.test(hash) &&
            Number.isSafeInteger(size) &&
            size > 0 &&
            size <= MAX_FILE,
        '传输参数无效',
    );
    const id = digest(JSON.stringify([peer.id, rel, hash, expected, b.mode]));
    const dir = path.join(dirs.root, '.lan-chat-parts');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    requireValue(fs.lstatSync(dir).isDirectory(), '临时目录无效');
    expireParts(dir);
    const file = path.join(dir, id + '.part');
    let offset = 0;
    if (fs.existsSync(file)) {
        const stat = fs.lstatSync(file);
        requireValue(stat.isFile() && stat.nlink === 1 && stat.size <= size, '临时文件异常');
        offset = stat.size === size ? size : stat.size - (stat.size % BLOCK);
        if (offset !== stat.size) fs.truncateSync(file, offset);
    }
    return { file, offset };
}
function finishFile(file, rel, expected, hash, action, automatic = false) {
    const dest = allowedFile(rel);
    if (fileHash(file) !== hash) {
        fs.unlinkSync(file);
        throw Error('完整性校验失败，请重新传输');
    }
    if (rel.startsWith('chats/')) {
        requireValue(rel.split('/').length === 3 && cards().includes(rel.split('/')[1]), '请先导入对应角色卡');
        requireValue(!occupied(rel), '聊天正在使用，请切换后重试');
        const next = chatSummary(file);
        if (automatic) {
            const old = chatSummary(dest);
            requireValue(
                next.count > old.count && old.prefix === chatSummary(file, old.count).prefix,
                '聊天已分叉，请手动处理',
            );
        }
    }
    if (/\.json$/i.test(rel)) validateJson(file);
    verifyTarget(rel, expected);
    const id = randomUUID();
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (expected) {
        fs.mkdirSync(dirs.backups, { recursive: true });
        const backup = path.join(dirs.backups, 'sync-' + id + '.bak');
        fs.copyFileSync(dest, backup, fs.constants.COPYFILE_EXCL);
        requireValue(fileHash(backup) === expected, '备份校验失败');
        verifyTarget(rel, expected);
    }
    fs.renameSync(file, dest);
    cache.delete(rel);
    try {
        record({ id, rel, action, time: Date.now(), before: expected, after: hash });
    } catch {
        return { message: '文件已保存，但历史记录写入失败', rel };
    }
    return { message: '已保存', rel };
}
function storePart(peer, b, part) {
    const { file, offset } = stage(peer, b);
    const { size } = b;
    if (offset !== size) {
        requireValue(part?.size === size && part.offset === offset, '分块进度已变化，请重试');
        const bytes = Buffer.from(part.data, 'base64');
        requireValue(
            bytes.length === Math.min(BLOCK, size - offset) && digest(bytes) === part.sum,
            '分块校验失败',
        );
        fs.writeFileSync(file, bytes, { flag: offset ? 'a' : 'wx', mode: 0o600 });
        return { file, offset: offset + bytes.length };
    }
    return { file, offset };
}
function receivePart(peer, b, part) {
    const { size, rel, expected, mode, hash } = b;
    const { file, offset } = storePart(peer, b, part);
    if (offset < size) return { offset, size };
    const branch = mode === 'copy' || mode === 'pushCopy';
    const target = branch ? rel.slice(0, -6) + '-分支-' + randomUUID().slice(0, 8) + '.jsonl' : rel;
    const result = finishFile(
        file,
        target,
        branch ? null : expected,
        hash,
        { pushCopy: '接收为新聊天', copy: '保留分支', auto: '自动导入', push: '来自配对设备', pull: '导入' }[mode],
        mode === 'auto',
    );
    return { ...result, offset: size, size };
}
function remotePart(peer, b) {
    requireValue(b.mode === 'push' || (b.mode === 'pushCopy' && b.rel.startsWith('chats/')), '无效发送请求');
    if (b.op === 'offset41') {
        verifyTarget(b.rel, b.expected);
        return { offset: stage(peer, b).offset };
    }
    return receivePart(peer, b, b.part);
}
async function step(peer, b) {
    const { rel, mode, mine, theirs } = b,
        push = mode === 'push' || mode === 'pushCopy';
    requireValue(['push', 'pushCopy', 'pull', 'copy', 'auto'].includes(mode), '无效传输方式');
    if (mode === 'auto')
        requireValue(
            rel.startsWith('chats/') && mine && mine === b.baseline && !occupied(rel),
            '不符合自动续聊条件',
        );
    else requireValue(b.confirm === true, '请确认传输');
    if (mode === 'copy' || mode === 'pushCopy') requireValue(rel.startsWith('chats/'), '只能另存聊天');
    const hash = push ? mine : theirs,
        expected = push ? theirs : mine;
    const size = push ? sourceInfo(rel, hash).size : b.size;
    const spec = { rel, hash, expected, size, mode };
    requireValue(hash && Number.isSafeInteger(size) && size > 0 && size <= MAX_FILE, '文件为空或超过 512 MiB');
    if (push) {
        const offset = b.offset ?? (await call(peer, { op: 'offset41', ...spec })).offset;
        const part = offset === size ? null : readPart({ ...spec, offset });
        return call(currentPeer(peer), { op: 'write41', ...spec, part });
    }
    if (b.offset == null) verifyTarget(rel, mine);
    const { offset } = stage(peer, spec);
    const part =
        offset === size ? null : await call(peer, { op: 'read41', rel, hash, offset, automatic: mode === 'auto' });
    return receivePart(currentPeer(peer), spec, part);
}
function restoreBackup(item) {
    const src = path.join(dirs.backups, 'sync-' + item.id + '.bak');
    const tmp = path.join(dirs.root, '.restore-' + randomUUID());
    fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
    try {
        return finishFile(tmp, item.rel, item.after, item.before, '恢复');
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
}

// Large worlds and presets must not require one enormous UTF-16 string.
function validateJson(file) {
    if (fs.statSync(file).size <= limit) {
        JSON.parse(fs.readFileSync(file, 'utf8'));
        return;
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const stack = [];
    let next = 'value',
        quoted = false,
        escape = false,
        unicode = 0,
        word = '';
    const check = (ok) => requireValue(ok, 'JSON 格式无效');
    function done() {
        next = stack.length ? 'comma' : 'end';
    }
    function scalar() {
        if (!word) return;
        check(next === 'value' || next === 'array');
        check(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(word));
        word = '';
        done();
    }
    for (const bytes of blocks(file)) {
        const chunk = decoder.decode(bytes, { stream: true });
        for (let i = 0; i < chunk.length; i++) {
            const c = chunk[i];
            if (quoted) {
                if (unicode) {
                    check(/[a-fA-F0-9]/.test(c));
                    unicode--;
                } else if (escape) {
                    check('"\\/bfnrtu'.includes(c));
                    if (c === 'u') unicode = 4;
                    escape = false;
                } else if (c === '\\') escape = true;
                else if (c === '"') {
                    quoted = false;
                    if (next === 'key' || next === 'object') next = 'colon';
                    else done();
                } else check(c >= '\x20');
                continue;
            }
            if (!' \t\r\n{}[]":,'.includes(c)) {
                word += c;
                check(word.length < 1024);
                continue;
            }
            scalar();
            if (' \t\r\n'.includes(c)) continue;
            const top = stack.at(-1);
            if (c === '"') {
                check(['key', 'object', 'array', 'value'].includes(next));
                quoted = true;
            } else if (c === ':') {
                check(next === 'colon');
                next = 'value';
            } else if (c === ',') {
                check(next === 'comma');
                next = top === '{' ? 'key' : 'value';
            } else if (c === '[' || c === '{') {
                check(next === 'value' || next === 'array');
                stack.push(c);
                check(stack.length < 65536);
                next = c === '[' ? 'array' : 'object';
            } else {
                check(
                    c === ']'
                        ? top === '[' && (next === 'array' || next === 'comma')
                        : top === '{' && (next === 'object' || next === 'comma'),
                );
                stack.pop();
                done();
            }
        }
    }
    decoder.decode();
    scalar();
    check(!quoted && next === 'end' && !stack.length);
}

function activeInvite() {
    return invitation && Date.now() < invitation.until;
}
async function remote(req, res) {
    try {
        requireValue(local(req.socket.remoteAddress) && req.method === 'POST', '拒绝连接');
        const b = await body(req);
        let result;
        if (b.op === 'pair') {
            requireValue(activeInvite() && b.secret === invitation.secret, '配对码已失效');
            const address = endpoint(req.socket.remoteAddress, b.port);
            invitation = null;
            const key = randomBytes(32).toString('hex'),
                id = randomUUID();
            save([...devices, { id, key, ...address }]);
            result = { id, key };
        } else if (b.op === 'pin') {
            requireValue(pin && Date.now() < pin.until, '配对码已失效，请让对方重新生成');
            pin.attempts++;
            requireValue(pin.attempts <= 5, '尝试次数过多，请重新生成');
            requireValue(b.code === pin.code, '配对码不对');
            const address = endpoint(req.socket.remoteAddress, b.port);
            const key = randomBytes(32).toString('hex'),
                id = randomUUID();
            save([...devices, { id, key, ...address }]);
            pin = null;
            result = { id, key };
        } else {
            const peer = devices.find((x) => x.id === b.id && x.key === b.secret);
            requireValue(peer, '设备未配对');
            // 旧版手机主动发起已认证请求时，也能学到它的新地址。来源端口是临时端口。
            if (
                peer.ip !== req.socket.remoteAddress &&
                !req.socket.remoteAddress.startsWith('127.') &&
                !req.socket.isSessionReused()
            ) {
                try {
                    remember(peer, { ip: req.socket.remoteAddress, port: peer.port });
                } catch {
                    console.warn('[同步] 未能保存来访设备的新地址，保留原记录');
                }
            }
            if (b.op === 'catalog4') result = catalog(b.features44 === true);
            else if (b.op === 'getPerson44') result = getPerson(b.rel, b.hash, b.picture);
            else if (b.op === 'savePerson44') result = savePerson(b);
            else if (b.op === 'readArt431') result = picturePart(b);
            else if (b.op === 'writeArt431') result = await receivePicture(peer, b, b.part, b.patch);
            else if (b.op === 'fields43') result = (await readResource(b.rel, b.hash)).view;
            else if (b.op === 'merge43') result = await mergeResource(b.rel, b.hash, b.patch);
            else if (b.op === 'thumb42') result = await queuedThumb(b.rel, b.hash);
            else if (b.op === 'read41') result = readPart(b);
            else if (b.op === 'brief41') result = brief(b.rel, b.hash, b.prefix);
            else if (b.op === 'offset41' || b.op === 'write41') result = remotePart(peer, b);
            else if (b.op === 'file4') {
                if (b.automatic) requireValue(!occupied(b.rel), '对方正在聊天');
                result = packet(b.rel, b.hash);
            } else if (b.op === 'put4')
                result = writeChecked(b.rel, Buffer.from(b.data, 'base64'), b.mine, '来自配对设备');
            else if (b.op === 'list') result = list();
            else if (b.op === 'get') result = readChat(b);
            else if (b.op === 'put') result = receive(b);
            else if (b.op === 'tree') result = scanContent(dirs.root);
            else if (b.op === 'file') {
                const target = allowedFile(b.path),
                    stat = fs.statSync(target);
                requireValue(stat.isFile() && stat.size <= FILE_LIMIT, '文件过大或不是文件');
                result = { path: b.path, data: fs.readFileSync(target).toString('base64') };
            } else if (b.op === 'apply') {
                const buf = Buffer.from(String(b.data || ''), 'base64');
                requireValue(buf.length > 0 && buf.length <= FILE_LIMIT, '文件过大或为空');
                allowedFile(b.path);
                writeWithBackup(dirs.root, b.path, buf);
                result = { message: '已接收' };
            } else throw Error('未知操作');
        }
        res.end(JSON.stringify(result));
    } catch (e) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: e.message }));
    }
}
// 仅在 TLS 握手前失败时重连。发出操作后即使连接中断也不重放，避免重复写入。
const beforeHandshake = new WeakSet();
function connectionOptions(peer) {
    return {
        ...options,
        host: peer.ip,
        port: peer.port,
        rejectUnauthorized: false,
        pskCallback: () => ({ identity: peer.id, psk: Buffer.from(peer.key, 'hex') }),
    };
}
function callOnce(peer, b) {
    return new Promise((resolve, reject) => {
        let connected = false;
        const req = https.request({ ...connectionOptions(peer), method: 'POST', agent: false }, async (res) => {
            try {
                const value = await body(res);
                requireValue(res.statusCode === 200, value.error);
                resolve(value);
            } catch (e) {
                reject(e);
            }
        });
        const timer = setTimeout(() => req.destroy(Error('连接握手超时')), 3500);
        req.once('socket', (s) =>
            s.once('secureConnect', () => {
                connected = true;
                clearTimeout(timer);
            }),
        );
        req.once('close', () => clearTimeout(timer));
        req.on('error', (e) => {
            clearTimeout(timer);
            if (!connected) beforeHandshake.add(e);
            reject(e);
        });
        req.setTimeout(15000, () => req.destroy(Error('连接超时')));
        req.end(JSON.stringify({ ...b, id: peer.id, secret: peer.key }));
    });
}

function currentPeer(peer) {
    const current = devices.find((d) => d.id === peer?.id && d.key === peer.key);
    requireValue(current, '配对记录已变更，请刷新设备列表');
    return current;
}
function remember(peer, address) {
    const current = currentPeer(peer);
    const next = { ...current, ...endpoint(address.ip, address.port) };
    if (next.ip === current.ip && next.port === current.port) return current;
    save(devices.map((d) => (d === current ? next : d)));
    console.info('[同步] 已验证配对设备并更新局域网地址：' + next.ip + ':' + next.port);
    return next;
}
function discoverNearby() {
    if (!discovery) {
        found.clear();
        const send = () => {
            try {
                udp.send('st-lan-chat?', 47322, '239.255.47.32', () => {});
            } catch {
                /* 允许使用手动地址 */
            }
        };
        send();
        setTimeout(send, 350);
        discovery = new Promise((resolve) => setTimeout(() => resolve([...found.keys()]), 950)).finally(() => {
            discovery = null;
        });
    }
    return discovery;
}
// 广播回复只是线索。用原配对密钥完成 TLS-PSK 握手，不发送文件、清单或配对码。
function verifyAddress(peer, address) {
    return new Promise((resolve) => {
        let socket,
            timer,
            finished = false;
        const finish = (ok) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            socket?.destroy();
            resolve(ok);
        };
        try {
            socket = tls.connect(connectionOptions({ ...peer, ...address }));
            timer = setTimeout(() => finish(false), 2000);
            socket.once('secureConnect', () => finish(socket.getCipher()?.name === options.ciphers));
            socket.once('error', () => finish(false));
            socket.once('close', () => finish(false));
        } catch {
            finish(false);
        }
    });
}
async function relocate(peer) {
    const self = new Set(
        Object.values(os.networkInterfaces())
            .flat()
            .map((x) => x.address),
    );
    const candidates = new Map();
    function add(raw) {
        const [ip, p, extra] = raw.trim().split(':');
        if (extra !== undefined || !local(ip) || ip.startsWith('127.') || self.has(ip)) return;
        const destPort = Number(p || peer.port);
        if (!Number.isInteger(destPort) || destPort < 1 || destPort > 65535) return;
        if (ip === peer.ip && destPort === peer.port) return;
        candidates.set(ip + ':' + destPort, { ip, port: destPort });
    }
    // 可选的本机提示文件用于路由器屏蔽组播的情况，绝不直接改配对记录。
    try {
        add(fs.readFileSync(new URL('./reconnect-address.txt', import.meta.url), 'utf8'));
    } catch {}
    for (const raw of await discoverNearby()) add(raw);
    const changed = () => {
        const now = currentPeer(peer);
        return now.ip !== peer.ip || now.port !== peer.port ? now : null;
    };
    const list = [...candidates.values()].slice(0, 12);
    for (let i = 0; i < list.length; i += 4) {
        const live = changed();
        if (live) return live;
        const group = list.slice(i, i + 4);
        const verified = await Promise.any(
            group.map(async (address) => {
                if (await verifyAddress(peer, address)) return address;
                throw Error('未通过配对验证');
            }),
        ).catch(() => null);
        if (verified) return changed() || remember(peer, verified);
    }
    const live = changed();
    if (live) return live;
    throw Object.assign(
        Error(
            '未找到能通过原配对验证的设备。请打开手机酒馆、确认连接同一局域网，再从手机点一次「检查更新」。原配对已保留。',
        ),
        { code: 'PEER_OFFLINE' },
    );
}
async function call(peer, b) {
    if (b.op === 'pair') return callOnce(peer, b);
    const current = currentPeer(peer);
    try {
        return await callOnce(current, b);
    } catch (error) {
        if (!beforeHandshake.has(error)) throw error;
        const latest = currentPeer(current);
        if (latest.ip !== current.ip || latest.port !== current.port) return callOnce(latest, b);
        if (!reconnecting.has(current.id)) {
            reconnecting.set(
                current.id,
                relocate(current).finally(() => reconnecting.delete(current.id)),
            );
        }
        const moved = await reconnecting.get(current.id);
        return callOnce(currentPeer(moved), b);
    }
}

// 带 6 位码去连对方，握手完成后对方会返回长期密钥
function callPin(address, code, payload) {
    return new Promise((resolve, reject) => {
        const req = https.request(
            {
                ...options,
                host: address.ip,
                port: address.port,
                method: 'POST',
                agent: false,
                rejectUnauthorized: false,
                pskCallback: () => ({ identity: 'pin', psk: pinKey(String(code)) }),
            },
            async (res) => {
                try {
                    const value = await body(res);
                    requireValue(res.statusCode === 200, value.error);
                    resolve(value);
                } catch (e) {
                    reject(e);
                }
            },
        );
        req.on('error', reject);
        req.setTimeout(15000, () =>
            req.destroy(Error('连不上对方，检查两台是否在同一个 WiFi、对方防火墙是否放行 47321')),
        );
        req.end(JSON.stringify({ ...payload, code: String(code) }));
    });
}
function discover() {
    udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('error', () => {});
    udp.on('message', (msg, r) => {
        if (!local(r.address)) return;
        if (msg.toString() === 'st-lan-chat?') udp.send('st-lan-chat!' + port, r.port, r.address);
        const m = /^st-lan-chat!(\d{1,5})$/.exec(msg.toString());
        if (m && found.size < 128) found.set(r.address + ':' + m[1], Date.now());
    });
    udp.bind(47322, () => {
        try {
            udp.addMembership('239.255.47.32');
            udp.setMulticastTTL(1);
        } catch {}
    });
}
let starting;
async function start(user) {
    if (owner) {
        requireValue(owner === user.profile.handle, '此实例已绑定另一用户');
        return starting;
    }
    requireValue(user.profile.admin, '需要本机管理员启用');
    owner = user.profile.handle;
    dirs = user.directories;
    try {
        storeFile = path.join(dirs.root, 'lan-chat-devices.json');
        devices = fs.existsSync(storeFile) ? JSON.parse(fs.readFileSync(storeFile, 'utf8')) : [];
        server = https.createServer(
            {
                ...options,
                handshakeTimeout: 5000,
                pskCallback: (_socket, id) => {
                    if (id === 'pin' && pin && Date.now() < pin.until) return pinKey(pin.code);
                    const key =
                        id === 'invite' && activeInvite()
                            ? invitation.secret
                            : devices.find((x) => x.id === id)?.key;
                    return key ? Buffer.from(key, 'hex') : null;
                },
            },
            remote,
        );
        server.maxConnections = 12;
        server.requestTimeout = 20000;
        starting = new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, '0.0.0.0', resolve);
        });
        await starting;
        discover();
    } catch (e) {
        owner = null;
        throw e;
    }
}
// Signed release counter, independent of the web extension version.
const SERVICE_BUILD = 5;
const publisher = 'MCowBQYDK2VwAyEAri+CygUKY+WjVcTWqS6Xl5teo4b+HDSz5wU+Nq70Y0w=';
const runningFile = fileURLToPath(import.meta.url);
const runningDigest = digest(fs.readFileSync(runningFile, 'utf8').replace(/\r\n/g, '\n'));

function readService(file) {
    const stat = fs.lstatSync(file);
    requireValue(stat.isFile() && stat.size > 0 && stat.size <= 2 * 1024 * 1024, '同步服务文件异常');
    const bytes = fs.readFileSync(file);
    const text = bytes.toString('utf8').replace(/\r\n/g, '\n');
    const sig = /^\/\/ lan-chat-signature: ([A-Za-z0-9+/=]+)\n$/.exec(
        text.slice(text.lastIndexOf('// lan-chat-signature: ')),
    );
    const build = Number(/^const SERVICE_BUILD = (\d+);$/m.exec(text)?.[1]);
    requireValue(
        sig &&
            Number.isSafeInteger(build) &&
            build > 0 &&
            verify(
                null,
                Buffer.from(text.slice(0, text.lastIndexOf('// lan-chat-signature: '))),
                { key: Buffer.from(publisher, 'base64'), format: 'der', type: 'spki' },
                Buffer.from(sig[1], 'base64'),
            ),
        '同步服务的签名无效或文件曾被手动修改',
    );
    return { build, hash: digest(text), bytes };
}

// All locations come from the running installation, never a browser or a paired device.
function installService(user) {
    requireValue(user?.profile?.admin === true, '请用管理员账户更新同步服务');
    const installed = readService(runningFile);
    const pending = installed.hash !== runningDigest;
    requireValue(
        installed.build >= SERVICE_BUILD && (!pending || installed.build > SERVICE_BUILD),
        '磁盘文件与运行版本不符，请手动检查',
    );
    const roots = [
        path.resolve('public/scripts/extensions/third-party'),
        user.directories.extensions || path.join(user.directories.root, 'extensions'),
    ];
    const files = [];
    for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        for (const d of fs.readdirSync(root, { withFileTypes: true })) {
            if (!d.isDirectory() || !/^SillyTavern-LAN-Chat(?:-main)?$/i.test(d.name)) continue;
            const src = path.join(root, d.name, 'plugins', 'lan-chat', 'index.mjs');
            if (fs.existsSync(src)) files.push(src);
        }
    }
    requireValue(
        files.length === 1,
        files.length ? '检测到多份同步扩展，请检查安装目录' : '找不到同步扩展中的服务端文件',
    );
    const next = readService(files[0]);
    if (next.hash === installed.hash) return { state: pending ? 'restart' : 'current', build: installed.build };
    requireValue(next.build > installed.build, '随包版本较旧或发布编号冲突，未替换现有服务');
    requireValue(
        path.resolve('plugins/lan-chat/index.mjs') === path.resolve(runningFile) &&
            !fs.existsSync(path.join(path.dirname(runningFile), '.git')),
        '当前为独立仓库或自定义安装，请在原目录更新',
    );
    const backup = runningFile + '.before-build-' + installed.build + '-' + randomUUID() + '.bak';
    const tmp = runningFile + '.' + randomUUID() + '.tmp';
    let written = false;
    try {
        fs.writeFileSync(tmp, next.bytes, { flag: 'wx', mode: 0o600 });
        requireValue(readService(tmp).hash === next.hash, '临时文件校验失败');
        fs.copyFileSync(runningFile, backup, fs.constants.COPYFILE_EXCL);
        requireValue(
            readService(backup).hash === installed.hash && readService(runningFile).hash === installed.hash,
            '服务文件已变化，更新已中止',
        );
        fs.renameSync(tmp, runningFile);
        written = true;
        requireValue(readService(runningFile).hash === next.hash, '更新后校验失败');
        return { state: 'updated', build: next.build };
    } catch (err) {
        if (written) atomicReplace(runningFile, installed.bytes);
        throw err;
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
}

export function init(router) {
    router.post('/action', async (req, res) => {
        try {
            if (req.body?.op === 'installService441') return res.json(installService(req.user));
            await start(req.user);
            const b = req.body,
                peer = devices.find((x) => x.id === b.peer);
            let result;
            switch (b.op) {
                case 'status':
                    result = {
                        serviceBuild: SERVICE_BUILD,
                        features44: true,
                        resources42: true,
                        details43: true,
                        picture431: true,
                        revision,
                        version: 4,
                        addresses: Object.values(os.networkInterfaces())
                            .flat()
                            .filter((x) => local(x.address) && !x.internal)
                            .map((x) => x.address + ':' + port),
                        devices: devices.map(({ id, ip, port, name }) => ({ id, ip, port, name })),
                        cards: cards(),
                        chats: list(),
                        inbox: [...inbox].map(([id, { card, file }]) => ({ id, card, file })),
                    };
                    break;
                case 'discover':
                    result = await discoverNearby();
                    break;
                case 'invite':
                    invitation = { secret: randomBytes(24).toString('hex'), until: Date.now() + 120000 };
                    result = invitation.secret;
                    break;
                case 'pin-start': {
                    pin = { code: String(randomInt(100000, 1000000)), until: Date.now() + 120000, attempts: 0 };
                    result = {
                        code: pin.code,
                        addresses: Object.values(os.networkInterfaces())
                            .flat()
                            .filter((x) => local(x.address) && !x.internal)
                            .map((x) => x.address + ':' + port),
                    };
                    break;
                }
                case 'pin-pair': {
                    const address = endpoint(b.ip, b.port);
                    const link = await callPin(address, b.code, { op: 'pin', port });
                    save([...devices, { ...link, ...address }]);
                    result = { message: '已配对' };
                    break;
                }
                case 'pair': {
                    requireValue(/^[0-9a-f]{48}$/.test(b.code), '配对码格式错误');
                    const address = endpoint(b.ip, b.port);
                    const link = await call({ ...address, id: 'invite', key: b.code }, { op: 'pair', port });
                    save([...devices, { ...link, ...address }]);
                    result = { message: '已配对' };
                    break;
                }
                case 'forget':
                    save(devices.filter((x) => x.id !== b.peer));
                    result = { message: '已解除' };
                    break;
                case 'rename': {
                    const target = devices.find((x) => x.id === b.peer);
                    requireValue(target, '设备不存在');
                    const name = String(b.name || '')
                        .trim()
                        .slice(0, 40);
                    target.name = name;
                    save([...devices]);
                    result = { message: name ? '备注已改为「' + name + '」' : '已清除备注' };
                    break;
                }
                case 'watch4':
                    result = watch(b);
                    break;
                case 'catalog4': {
                    const other = await call(peer, { op: 'catalog4', features44: b.features44 === true });
                    result = { local: catalog(!!other.features44 && b.features44 === true), other };
                    break;
                }
                case 'personLocal44':
                    result = personState(b.rel, readPeople().power)?.fields;
                    break;
                case 'personDetails44':
                case 'personSave44':
                    result = await personAction(currentPeer(peer), b);
                    break;
                case 'preset42':
                    result = localPreset(b.rel);
                    break;
                case 'picture431':
                case 'details43':
                case 'merge43':
                    result = await compareResource(currentPeer(peer), b);
                    break;
                case 'thumbnail42': {
                    if (b.localHash) {
                        const task = thumbnailQueue.then(() => isDefault(b.localRel ?? b.rel, b.localHash));
                        thumbnailQueue = task.catch(() => {});
                        if (!(await task)) {
                            result = { local: true };
                            break;
                        }
                    }
                    requireValue(cardPath.test(b.rel) || personaPath.test(b.rel), '请选择 PNG 头像');
                    const { jpeg } = await call(currentPeer(peer), { op: 'thumb42', rel: b.rel, hash: b.hash });
                    requireValue(
                        typeof jpeg === 'string' && jpeg.startsWith('/9j/') && jpeg.length <= 350000,
                        '缩略图无效',
                    );
                    result = { jpeg };
                    break;
                }
                case 'step41':
                    result = await step(currentPeer(peer), b);
                    break;
                case 'chatDiff491':
                    result = await chatDifferences(currentPeer(peer), b);
                    break;
                case 'preview41':
                    result = await compareLarge(currentPeer(peer), b);
                    break;
                case 'transfer4':
                    result = await transfer(currentPeer(peer), b);
                    break;
                case 'history4':
                    result = history();
                    break;
                case 'restore4': {
                    const item = history().find((x) => x.id === b.id);
                    requireValue(item?.before && b.confirm === true, '没有可恢复的备份');
                    result = personRecord.test(item.rel) ? restorePerson(item) : restoreBackup(item);
                    break;
                }
                case 'remote':
                    result = await call(peer, { op: 'list' });
                    break;
                case 'tree':
                    result = scanContent(dirs.root);
                    break;
                case 'compare': {
                    const remote = await call(peer, { op: 'tree' });
                    result = { peer: peer.id, categories: compareTrees(scanContent(dirs.root), remote) };
                    break;
                }
                case 'pull': {
                    if (!Array.isArray(b.paths)) {
                        result = receive(await call(peer, { op: 'get', card: b.card, file: b.file }));
                        break;
                    }
                    const done = [],
                        failed = [];
                    let offline;
                    for (const item of b.paths || []) {
                        try {
                            if (offline) throw offline;
                            allowedFile(item);
                            const got = await call(peer, { op: 'file', path: item });
                            writeWithBackup(dirs.root, item, Buffer.from(got.data, 'base64'));
                            done.push(item);
                        } catch (e) {
                            if (e.code === 'PEER_OFFLINE') offline = e;
                            failed.push({ path: item, error: e.message });
                        }
                    }
                    result = { done, failed };
                    break;
                }
                case 'push': {
                    const done = [],
                        failed = [];
                    let offline;
                    for (const item of b.paths || []) {
                        try {
                            if (offline) throw offline;
                            const buf = fs.readFileSync(allowedFile(item));
                            requireValue(buf.length <= FILE_LIMIT, '文件过大');
                            await call(peer, { op: 'apply', path: item, data: buf.toString('base64') });
                            done.push(item);
                        } catch (e) {
                            if (e.code === 'PEER_OFFLINE') offline = e;
                            failed.push({ path: item, error: e.message });
                        }
                    }
                    result = { done, failed };
                    break;
                }

                case 'send':
                    result = await call(peer, { op: 'put', ...readChat(b) });
                    break;
                case 'discard':
                    inbox.delete(b.id);
                    result = { message: '已丢弃' };
                    break;
                case 'commit':
                    result = commit(b);
                    break;
                default:
                    throw Error('未知操作');
            }
            res.json(result);
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    });
}
export function exit() {
    server?.close();
    udp?.close();
}
// lan-chat-signature: VnFpd83OwU2AZCuhpNgY6IAW6xcAcgyeWxR6zJQcAs16fFUKiNDS5w7a1rg0QqOXRMPeo/kfG7a1gUCXt6RYAw==
