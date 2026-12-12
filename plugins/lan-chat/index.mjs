import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import https from 'node:https';
import dgram from 'node:dgram';
import {randomBytes, randomUUID, constants, createHash} from 'node:crypto';

export const info = {id:'lan-chat', name:'同步', description:'局域网内容同步与聊天收发'};
const port = Number(process.env.ST_LAN_CHAT_PORT || 47321);
const limit = 8 * 1024 * 1024;
const wireLimit = limit * 3 + 65536;
const options = {minVersion:'TLSv1.2', maxVersion:'TLSv1.2', ciphers:'PSK-AES256-GCM-SHA384', secureOptions:constants.SSL_OP_NO_TICKET};
let dirs, owner, storeFile, devices, server, udp, invitation;
const inbox = new Map(), found = new Map();

// 6 位配对码：一方点「允许配对」显示，另一方手输
let pin = null;
const pinKey = code => createHash('sha256').update('st-sync-pin:' + code).digest();

/* ---------------- 内容同步 ---------------- */

// 每一类：相对用户目录的路径 + 文件匹配 + 是否递归
const CONTENT = [
    { id: 'characters', label: '角色卡', dirs: ['characters'], match: /\.(png|json)$/i, deep: true },
    { id: 'worlds', label: '世界书', dirs: ['worlds'], match: /\.json$/i },
    { id: 'presets', label: '对话预设', dirs: ['OpenAI Settings'], match: /\.json$/i, deep: true },
    { id: 'presets-other', label: '其他预设', dirs: ['TextGen Settings', 'KoboldAI Settings', 'NovelAI Settings'], match: /\.json$/i },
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
    try { rows = fs.readdirSync(path.join(base, rel), { withFileTypes: true }); } catch { return out; }
    for (const row of rows) {
        const next = path.posix.join(rel, row.name);
        if (row.isDirectory()) { if (cat.deep) walkContent(base, next, cat, depth + 1, out); continue; }
        if (!cat.match.test(row.name)) continue;
        try {
            const stat = fs.statSync(path.join(base, next));
            out.push({ path: next, name: row.name, size: stat.size, mtime: Math.round(stat.mtimeMs) });
        } catch { /* 扫描时消失 */ }
    }
    return out;
}

function scanSettings(base, dotted) {
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(base, 'settings.json'), 'utf8')); } catch { return []; }
    let node = data;
    for (const key of dotted.split('.')) { if (!node || typeof node !== 'object') return []; node = node[key]; }
    return (Array.isArray(node) ? node : []).map((item, i) => {
        const body = JSON.stringify(item);
        return {
            path: dotted + '#' + (item?.id ?? item?.name ?? i),
            name: item?.name || item?.scriptName || ('条目 ' + (i + 1)),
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
    requireValue(clean && !clean.includes('..') && !clean.startsWith('/'), '路径无效');
    const allowed = CONTENT.flatMap(c => c.dirs || []).some(dir => clean === dir || clean.startsWith(dir + '/'));
    requireValue(allowed, '不允许写入该路径');
    return path.join(base, clean);
}

function writeWithBackup(base, rel, buffer) {
    const dest = safeTarget(base, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) {
        fs.mkdirSync(dirs.backups, { recursive: true });
        fs.copyFileSync(dest, path.join(dirs.backups, 'porter-' + randomUUID() + path.extname(dest)), fs.constants.COPYFILE_EXCL);
    }
    const tmp = dest + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, buffer, { flag: 'wx' });
    fs.renameSync(tmp, dest);
}

export function compareTrees(local, remote) {
    const out = [];
    for (const [id, remoteCat] of Object.entries(remote)) {
        const localCat = local[id] || { label: remoteCat.label, items: [] };
        const mine = new Map(localCat.items.map(item => [item.path, item]));
        const seen = new Set();
        const rows = [];
        for (const item of remoteCat.items) {
            seen.add(item.path);
            const own = mine.get(item.path);
            if (!own) rows.push({ ...item, status: 'add' });
            else if (item.hash && own.hash && item.hash !== own.hash) rows.push({ ...item, status: 'mod' });
            else if (item.size !== own.size || Math.abs((item.mtime || 0) - (own.mtime || 0)) > 1000) rows.push({ ...item, status: 'mod' });
        }
        const gone = localCat.items.filter(item => !seen.has(item.path));
        if (rows.length || gone.length) {
            out.push({
                id, label: remoteCat.label,
                add: rows.filter(r => r.status === 'add').length,
                mod: rows.filter(r => r.status === 'mod').length,
                del: gone.length,
                items: rows, deleted: gone,
            });
        }
    }
    return out.sort((a, b) => (b.add + b.mod) - (a.add + a.mod));
}
function requireValue(ok, message) { if (!ok) throw Error(message); }
function local(ip) {
    return net.isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip);
}
function endpoint(ip,p) {
    requireValue(local(ip) && Number.isInteger(p) && p>0 && p<=65535,'请输入私有 IPv4 地址和有效端口');
    return {ip,port:p};
}
function save(next) {
    const tmp = storeFile + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(next), {mode:0o600,flag:'wx'});
    fs.renameSync(tmp,storeFile);
    devices = next;
}
function entries(dir) { return fs.readdirSync(dir,{withFileTypes:true}); }
function cards() { return entries(dirs.characters).filter(x=>x.isFile() && x.name.endsWith('.png')).map(x=>x.name.slice(0,-4)); }
function folder(card,create=false) {
    requireValue(cards().includes(card) && card!=='.' && card!=='..' && card,'请选择本机角色');
    const dir = path.join(dirs.chats,card);
    if(create && !fs.existsSync(dir)) fs.mkdirSync(dir);
    if(fs.existsSync(dir)) requireValue(fs.lstatSync(dir).isDirectory(),'角色目录无效');
    return dir;
}
function list() {
    return cards().flatMap(card=>{
        const dir=folder(card);
        return fs.existsSync(dir)?entries(dir).filter(x=>x.isFile() && x.name.endsWith('.jsonl')).map(x=>({card,file:x.name})):[];
    });
}
function readChat({card,file}) {
    requireValue(list().some(x=>x.card===card && x.file===file),'存档不存在');
    const f=path.join(folder(card),file);
    requireValue(fs.statSync(f).size<=limit,'超过 8 MiB');
    return {card,file,data:fs.readFileSync(f,'utf8')};
}
function receive(x) {
    requireValue(inbox.size<4,'收件箱已满');
    requireValue(typeof x.card==='string' && typeof x.file==='string' && typeof x.data==='string' && Buffer.byteLength(x.data)<=limit,'无效存档');
    const lines=x.data.trim().split('\n').map(line=>JSON.parse(line));
    requireValue(lines.length && lines.every(row=>row && typeof row==='object' && !Array.isArray(row)) && lines.slice(1).every(row=>typeof row.mes==='string'),'无效 JSONL');
    inbox.set(randomUUID(),{card:x.card,file:x.file,data:x.data});
    return {message:'已进入接收端收件箱'};
}
function commit(b) {
    const x=inbox.get(b.id);
    requireValue(x,'请选择待接收项');
    const dir=folder(b.card,true);
    let name='快传-'+randomUUID()+'.jsonl';
    if(b.replace) {
        requireValue(b.confirm===true && list().some(y=>y.card===b.card && y.file===b.replace),'覆盖需要确认已有存档');
        name=b.replace;
    }
    const dest=path.join(dir,name), tmp=path.join(dir,randomUUID()+'.tmp');
    fs.writeFileSync(tmp,x.data,{flag:'wx'});
    try {
        if(b.replace) fs.copyFileSync(dest,path.join(dirs.backups,'lan-chat-'+randomUUID()+'.jsonl'),fs.constants.COPYFILE_EXCL);
        fs.renameSync(tmp,dest);
    } finally { if(fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    inbox.delete(b.id);
    return {message:'已保存 '+name};
}
async function body(stream) {
    let n=0; const chunks=[];
    for await(const chunk of stream) {
        n+=chunk.length; requireValue(n<=wireLimit,'数据过大'); chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
}
function activeInvite() {return invitation && Date.now()<invitation.until;}
async function remote(req,res) {
    try {
        requireValue(local(req.socket.remoteAddress) && req.method==='POST','拒绝连接');
        const b=await body(req);
        let result;
        if(b.op==='pair') {
            requireValue(activeInvite() && b.secret===invitation.secret,'配对码已失效');
            const address=endpoint(req.socket.remoteAddress,b.port);
            invitation=null;
            const key=randomBytes(32).toString('hex'), id=randomUUID();
            save([...devices,{id,key,...address}]); result={id,key};
        } else if(b.op==='pin') {
            requireValue(pin && Date.now()<pin.until,'配对码已失效，请让对方重新生成');
            pin.attempts++;
            requireValue(pin.attempts<=5,'尝试次数过多，请重新生成');
            requireValue(b.code===pin.code,'配对码不对');
            const address=endpoint(req.socket.remoteAddress,b.port);
            const key=randomBytes(32).toString('hex'), id=randomUUID();
            save([...devices,{id,key,...address}]); pin=null; result={id,key};
        } else {
            const peer=devices.find(x=>x.id===b.id && x.key===b.secret);
            requireValue(peer,'设备未配对');
            if(b.op==='list') result=list();
            else if(b.op==='get') result=readChat(b);
            else if(b.op==='put') result=receive(b);
            else if(b.op==='tree') result=scanContent(dirs.root);
            else if(b.op==='file') {
                const target=safeTarget(dirs.root,b.path), stat=fs.statSync(target);
                requireValue(stat.isFile() && stat.size<=FILE_LIMIT,'文件过大或不是文件');
                result={path:b.path,data:fs.readFileSync(target).toString('base64')};
            }
            else if(b.op==='apply') {
                const buf=Buffer.from(String(b.data||''),'base64');
                requireValue(buf.length>0 && buf.length<=FILE_LIMIT,'文件过大或为空');
                writeWithBackup(dirs.root,b.path,buf); result={message:'已接收'};
            }
            else throw Error('未知操作');
        }
        res.end(JSON.stringify(result));
    } catch(e) {res.statusCode=400;res.end(JSON.stringify({error:e.message}));}
}
function call(peer,b) {
    return new Promise((resolve,reject)=>{
        const req=https.request({...options,host:peer.ip,port:peer.port,method:'POST',agent:false,rejectUnauthorized:false,
            pskCallback:()=>({identity:peer.id,psk:Buffer.from(peer.key,'hex')})},async res=>{
            try {const value=await body(res); requireValue(res.statusCode===200,value.error); resolve(value);} catch(e){reject(e);}
        });
        req.on('error',reject); req.setTimeout(15000,()=>req.destroy(Error('连接超时')));
        req.end(JSON.stringify({...b,id:peer.id,secret:peer.key}));
    });
}

// 带 6 位码去连对方，握手完成后对方会返回长期密钥
function callPin(address,code,payload) {
    return new Promise((resolve,reject)=>{
        const req=https.request({...options,host:address.ip,port:address.port,method:'POST',agent:false,rejectUnauthorized:false,
            pskCallback:()=>({identity:'pin',psk:pinKey(String(code))})},async res=>{
            try {const value=await body(res); requireValue(res.statusCode===200,value.error); resolve(value);} catch(e){reject(e);}
        });
        req.on('error',reject); req.setTimeout(15000,()=>req.destroy(Error('连不上对方，检查两台是否在同一个 WiFi、对方防火墙是否放行 47321')));
        req.end(JSON.stringify({...payload,code:String(code)}));
    });
}
function discover() {
    udp=dgram.createSocket({type:'udp4',reuseAddr:true});
    udp.on('error',()=>{});
    udp.on('message',(msg,r)=>{
        if(!local(r.address)) return;
        if(msg.toString()==='st-lan-chat?') udp.send('st-lan-chat!'+port,r.port,r.address);
        const m=/^st-lan-chat!(\d{1,5})$/.exec(msg.toString());
        if(m && found.size<128) found.set(r.address+':'+m[1],Date.now());
    });
    udp.bind(47322,()=>{try{udp.addMembership('239.255.47.32');udp.setMulticastTTL(1);}catch{}});
}
let starting;
async function start(user) {
    if(owner) {requireValue(owner===user.profile.handle,'此实例已绑定另一用户');return starting;}
    requireValue(user.profile.admin,'需要本机管理员启用');
    owner=user.profile.handle; dirs=user.directories;
    try {
        storeFile=path.join(dirs.root,'lan-chat-devices.json');
        devices=fs.existsSync(storeFile)?JSON.parse(fs.readFileSync(storeFile,'utf8')):[];
        server=https.createServer({...options,handshakeTimeout:5000,pskCallback:(_socket,id)=>{
            if(id==='pin' && pin && Date.now()<pin.until) return pinKey(pin.code);
            const key=id==='invite' && activeInvite()?invitation.secret:devices.find(x=>x.id===id)?.key;
            return key?Buffer.from(key,'hex'):null;
        }},remote);
        server.maxConnections=12;server.requestTimeout=20000;
        starting=new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'0.0.0.0',resolve);});
        await starting; discover();
    } catch(e){owner=null;throw e;}
}
export function init(router) {
    router.post('/action',async(req,res)=>{
        try {
            await start(req.user);
            const b=req.body, peer=devices.find(x=>x.id===b.peer);
            let result;
            switch(b.op) {
                case 'status': result={addresses:Object.values(os.networkInterfaces()).flat().filter(x=>local(x.address)&&!x.internal).map(x=>x.address+':'+port),
                    devices:devices.map(({id,ip,port,name})=>({id,ip,port,name})),cards:cards(),chats:list(),inbox:[...inbox].map(([id,{card,file}])=>({id,card,file}))};break;
                case 'discover': found.clear();udp.send('st-lan-chat?',47322,'239.255.47.32');await new Promise(r=>setTimeout(r,850));result=[...found.keys()];break;
                case 'invite': invitation={secret:randomBytes(24).toString('hex'),until:Date.now()+120000};result=invitation.secret;break;
                case 'pin-start': {
                    pin={code:String(Math.floor(100000+Math.random()*900000)),until:Date.now()+120000,attempts:0};
                    result={code:pin.code,addresses:Object.values(os.networkInterfaces()).flat()
                        .filter(x=>local(x.address)&&!x.internal).map(x=>x.address+':'+port)};
                    break;
                }
                case 'pin-pair': {
                    const address=endpoint(b.ip,b.port);
                    const link=await callPin(address,b.code,{op:'pin',port});
                    save([...devices,{...link,...address}]); result={message:'已配对'};
                    break;
                }
                case 'pair': {
                    requireValue(/^[0-9a-f]{48}$/.test(b.code),'配对码格式错误');
                    const address=endpoint(b.ip,b.port);
                    const link=await call({...address,id:'invite',key:b.code},{op:'pair',port});
                    save([...devices,{...link,...address}]); result={message:'已配对'};break;
                }
                case 'forget': save(devices.filter(x=>x.id!==b.peer));result={message:'已解除'};break;
                case 'rename': {
                    const target=devices.find(x=>x.id===b.peer);
                    requireValue(target,'设备不存在');
                    const name=String(b.name||'').trim().slice(0,40);
                    target.name=name;
                    save([...devices]);
                    result={message:name?('备注已改为「'+name+'」'):'已清除备注'};
                    break;
                }
                case 'remote': result=await call(peer,{op:'list'});break;
                case 'tree': result=scanContent(dirs.root);break;
                case 'compare': {
                    const remote=await call(peer,{op:'tree'});
                    result={peer:peer.id,categories:compareTrees(scanContent(dirs.root),remote)};
                    break;
                }
                case 'pull': {
                    const done=[],failed=[];
                    for(const item of b.paths||[]) {
                        try {
                            const got=await call(peer,{op:'file',path:item});
                            writeWithBackup(dirs.root,item,Buffer.from(got.data,'base64'));
                            done.push(item);
                        } catch(e) { failed.push({path:item,error:e.message}); }
                    }
                    result={done,failed};
                    break;
                }
                case 'push': {
                    const done=[],failed=[];
                    for(const item of b.paths||[]) {
                        try {
                            const buf=fs.readFileSync(safeTarget(dirs.root,item));
                            requireValue(buf.length<=FILE_LIMIT,'文件过大');
                            await call(peer,{op:'apply',path:item,data:buf.toString('base64')});
                            done.push(item);
                        } catch(e) { failed.push({path:item,error:e.message}); }
                    }
                    result={done,failed};
                    break;
                }
                case 'pull': result=receive(await call(peer,{op:'get',card:b.card,file:b.file}));break;
                case 'send': result=await call(peer,{op:'put',...readChat(b)});break;
                case 'discard': inbox.delete(b.id);result={message:'已丢弃'};break;
                case 'commit': result=commit(b);break;
                default: throw Error('未知操作');
            }
            res.json(result);
        } catch(e){res.status(400).json({error:e.message});}
    });
}
export function exit(){server?.close();udp?.close();}
