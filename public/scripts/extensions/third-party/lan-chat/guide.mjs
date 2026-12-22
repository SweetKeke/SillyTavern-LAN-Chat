import { drawer, disclosure } from './native-ui.mjs';
const el = (tag, text = '') => Object.assign(document.createElement(tag), { textContent: text });
const source = 'SillyTavern-LAN-Chat/plugins/lan-chat/index.mjs';
const windows = String.raw`$ErrorActionPreference='Stop'
$src=@(Get-ChildItem -Path 'public/scripts/extensions/third-party/*/plugins/lan-chat/index.mjs','data/*/extensions/*/plugins/lan-chat/index.mjs' -File -ErrorAction SilentlyContinue)
if ($src.Count -ne 1 -or !(Test-Path 'config.yaml') -or !(Test-Path 'server.js')) { throw '请在酒馆根目录运行，并确认只安装了一份同步扩展' }
$cfg=Get-Content config.yaml -Raw -Encoding UTF8
if ($cfg -notmatch '(?m)^enableServerPlugins:[ \t]*(true|false)\b') { throw '请手动检查 config.yaml 里的 enableServerPlugins' }
$stamp=Get-Date -Format yyyyMMddHHmmss
Copy-Item config.yaml "config.yaml.$stamp.bak"
New-Item -ItemType Directory -Force plugins/lan-chat | Out-Null
if (Test-Path plugins/lan-chat/index.mjs) { Copy-Item plugins/lan-chat/index.mjs "plugins/lan-chat/index.mjs.$stamp.bak" }
Copy-Item -LiteralPath $src[0].FullName -Destination plugins/lan-chat/index.mjs -Force
[IO.File]::WriteAllText((Resolve-Path config.yaml).Path,($cfg -replace '(?m)^enableServerPlugins:[ \t]*false\b','enableServerPlugins: true'),[Text.UTF8Encoding]::new($false))`;
const mobile = String.raw`(
set -e
test -f server.js && test -f config.yaml || { echo '请先进入酒馆根目录'; exit 1; }
shopt -s nullglob
set -- public/scripts/extensions/third-party/*/plugins/lan-chat/index.mjs data/*/extensions/*/plugins/lan-chat/index.mjs
[ "$#" = 1 ] && [ -f "$1" ] || { echo '请确认只有一份扩展，或手动复制'; exit 1; }
grep -Eq '^enableServerPlugins:[[:space:]]*(true|false)\b' config.yaml || { echo '请手动检查 config.yaml'; exit 1; }
stamp=$(date +%s)
cp config.yaml "config.yaml.$stamp.bak"
mkdir -p plugins/lan-chat
if [ -f plugins/lan-chat/index.mjs ]; then cp plugins/lan-chat/index.mjs "plugins/lan-chat/index.mjs.$stamp.bak"; fi
cp "$1" plugins/lan-chat/index.mjs
sed -i -E 's/^enableServerPlugins:[[:space:]]*false\b/enableServerPlugins: true/' config.yaml
echo '已完成，重启酒馆后刷新网页'
)`;
export const pages = [
    {
        tab: '部署',
        title: '检查本机同步服务',
        steps: [
            [
                '找到酒馆根目录',
                '打开包含 server.js 和 config.yaml 的目录。电脑在这里打开 PowerShell，手机在 Termux 的 Bash 中进入该目录，例如 cd ~/SillyTavern。',
            ],
            [
                '开启服务端插件',
                '下方命令会备份配置和旧服务文件，开启 enableServerPlugins，并复制同步服务。只在信任已安装的服务端插件时开启。',
            ],
            [
                '重启并检查',
                '首次部署或从 4.4.0 及更早版本升级时，两台都要安装一次并重启。此后更新扩展时会自动安装签名有效的新版服务，按提示重启即可。仅更新界面时刷新网页。',
            ],
        ],
        faq: [
            '手动设置',
            '在 config.yaml 设置 enableServerPlugins: true，将扩展目录中的 ' +
                source +
                ' 复制为酒馆根目录的 plugins/lan-chat/index.mjs，再重启。',
        ],
    },
    {
        tab: '配对',
        title: '连接手机和电脑',
        steps: [
            ['同一网络', '两边都运行酒馆，连同一台路由器。电脑可以用网线。'],
            ['手机显示配对码', '打开设备管理，点「这台允许配对」。'],
            ['电脑输入配对码', '点「发现设备」，选中手机，在两分钟内输入六位数字。'],
        ],
        faq: [
            '开着 VPN 找不到设备？',
            '在 FlClash 检查局域网是否直连，避免访客网络隔离。在设备管理中手动填写对方配对页面显示的地址和端口。',
        ],
    },
    {
        tab: '同步与恢复',
        title: '接着上次的进度',
        steps: [
            ['检查差异', '两端保持在线。点检查更新，选择资源，点顶部差异标签定位。'],
            [
                '确认方向',
                '箭头指向接收端。只勾选需要替换的项目，整份传输在「更多操作」中。聊天先选发送或导入，再选另存为新聊天或覆盖。',
            ],
            ['恢复备份', '在接收端打开同步历史，找到覆盖记录并点恢复。文件再次变化后请先核对，避免覆盖新内容。'],
        ],
        faq: [
            '用户设定同名怎么办？',
            '按头像文件匹配，核对副标题和描述。也可以手动匹配，或选择另存为新人设。绑定世界书可单独传输。',
        ],
    },
];
export function commands(body) {
    const sel = el('select');
    sel.setAttribute('aria-label', '选择部署环境');
    sel.add(new Option('Windows · PowerShell', 'win'));
    sel.add(new Option('Android · Termux', 'mobile'));
    sel.value = /Android/i.test(navigator.userAgent) ? 'mobile' : 'win';
    const code = el('textarea'),
        copy = el('button', '复制命令');
    code.readOnly = true;
    code.rows = 4;
    sel.onchange = () => {
        code.value = sel.value === 'win' ? windows : mobile;
        copy.textContent = '复制命令';
    };
    sel.onchange();
    copy.onclick = async () => {
        try {
            await navigator.clipboard.writeText(code.value);
            copy.textContent = '已复制';
        } catch {
            code.focus();
            code.select();
            copy.textContent = '已选中，请手动复制';
        }
    };
    body.append(sel, code, copy);
}
export function mount(launch, help) {
    const add = () => {
        const menu = document.querySelector('#extensionsMenu');
        if (!menu) return false;
        menu.append(launch);
        return true;
    };
    if (!add()) {
        const observer = new MutationObserver(() => {
            if (add()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }
    const { content, title } = drawer(document.querySelector('#extensions_settings'), '同步');
    title.classList.add('lc-extension-title');
    const tutorial = el('button', '使用教程');
    tutorial.type = 'button';
    tutorial.className = 'menu_button lc-tutorial';
    tutorial.onclick = help;
    const log = el('button', '更新日志 · 4.9.1');
    log.type = 'button';
    log.className = 'menu_button lc-tutorial';
    function showLog() {
        const d = el('dialog');
        d.className = 'lc4 lc-sub lc-log';
        const close = el('button', '知道了');
        close.onclick = () => d.close();
        d.onclose = () => d.remove();
        d.append(el('strong', '同步 · 4.9.1'));
        for (const [title, ...lines] of [
            [
                '新增',
                '同步聊天前可选择一起传输绑定的人设、头像和关联世界书。',
                '逐条对比聊天正文、备选回复和聊天设置。',
            ],
            ['优化', '同步前提示已检测到的异常，批量导入可跳过异常项。'],
        ]) {
            const list = el('ul');
            for (const line of lines) list.append(el('li', line));
            d.append(el('b', title), list);
        }
        d.append(close);
        document.body.append(d);
        d.showModal();
    }
    log.onclick = showLog;
    const tip = el('span', '同步有新版本，请在「管理扩展程序」中更新。');
    tip.className = 'lc-update-tip';
    tip.hidden = true;
    content.append(tutorial, tip, log);
    try {
        const key = 'lan-chat:release';
        if (localStorage.getItem(key) !== '4.9.1') {
            showLog();
            localStorage.setItem(key, '4.9.1');
        }
    } catch {}
    const faq = disclosure(content, '常见问题与连接排查').content;
    for (const p of pages) faq.append(el('b', p.faq[0]), el('p', p.faq[1]));
    const link = el('a', 'GitHub 项目地址');
    link.href = 'https://github.com/SweetKeke/SillyTavern-LAN-Chat';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    content.append(link);
}
