// Publisher utility only. Never invoked by the plugin or an install hook.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw Error('发布签名需要原发布者 Windows 用户。');
const vault = path.join(process.env.LOCALAPPDATA, 'SillyTavern-LAN-Chat', 'publisher-v1.dpapi');
const script = String.raw`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$data=[Console]::OpenStandardInput()
$m=New-Object IO.MemoryStream
$data.CopyTo($m)
$bytes=$m.ToArray()
$result=[Security.Cryptography.ProtectedData]::METHOD($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::OpenStandardOutput().Write($result,0,$result.Length)`;
function dpapi(method, input) {
    return execFileSync(
        path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command', script.replace('METHOD', method)],
        { input, windowsHide: true },
    );
}
if (process.argv[2] === '--init') {
    if (fs.existsSync(vault)) throw Error('已有签名文件，不可覆盖。');
    const { privateKey } = generateKeyPairSync('ed25519');
    const encrypted = dpapi('Protect', privateKey.export({ type: 'pkcs8', format: 'der' }));
    fs.mkdirSync(path.dirname(vault), { recursive: true });
    fs.writeFileSync(vault, encrypted, { flag: 'wx' });
}
const key = createPrivateKey({ key: dpapi('Unprotect', fs.readFileSync(vault)), type: 'pkcs8', format: 'der' });
const pub = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
if (process.argv[2] === '--init' || process.argv[2] === '--public') console.log(pub);
else {
    const file = fileURLToPath(new URL('../plugins/lan-chat/index.mjs', import.meta.url));
    const source =
        fs
            .readFileSync(file, 'utf8')
            .replace(/\r\n/g, '\n')
            .replace(/\n\/\/ lan-chat-signature: [A-Za-z0-9+/=]+\s*$/, '')
            .trimEnd() + '\n';
    if (!source.includes("'" + pub + "'")) throw Error('签名公钥不匹配');
    const sig = sign(null, Buffer.from(source), key);
    if (!verify(null, Buffer.from(source), createPublicKey(key), sig)) throw Error('校验失败');
    fs.writeFileSync(file, source + '// lan-chat-signature: ' + sig.toString('base64') + '\n');
}
