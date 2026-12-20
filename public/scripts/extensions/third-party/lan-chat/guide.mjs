export const pages = [
    [
        '在两台设备上安装',
        '<p>电脑和手机各自运行酒馆，连上同一个家庭 Wi-Fi。电脑也可以用网线接到同一路由器。无需另外租服务器。</p><p>两端都打开「扩展 → 安装扩展」，粘贴 <code>https://github.com/SweetKeke/SillyTavern-LAN-Chat</code>并安装。已装好扩展的设备可以跳过这一步。</p><details><summary>已经能看到「同步」了？</summary>还要确认两端的酒馆都加载了同步服务。下一步会告诉你怎么检查。</details>',
    ],
    [
        '让酒馆加载同步服务',
        '<p>在两台设备上，把插件包内的 <code>plugins/lan-chat</code> 文件夹复制到酒馆根目录的 <code>plugins</code> 里。确认最终路径是 <code>plugins/lan-chat/index.mjs</code>。</p><p>打开根目录的 <code>config.yaml</code>，把已有的对应设置改为 <code>enableServerPlugins: true</code>，保存后完全重启两端酒馆。只刷新网页不会生效。</p><details><summary>怎么找到酒馆根目录？</summary>电脑上找包含 Start.bat 的文件夹。安卓 Termux 上找你平时运行 start.sh 的文件夹。已装好同步服务时无需重复覆盖文件。</details>',
    ],
    [
        '用 6 位数字配对',
        '<p><b>手机上</b>　打开「同步 → 顶部设备菜单」，点「这台允许配对」，保持页面打开。</p><p><b>电脑上</b>　点「发现设备」，选中自己的手机，在两分钟内输入手机显示的 6 位数字。</p><details><summary>找不到手机？</summary>确认两端都打开了同步插件，且没有连接访客网络。点「发现不到？手动填地址」，照抄手机配对页显示的 IP 和端口。使用 FlClash 时检查是否允许局域网直连，插件不会改动 VPN。配对码过期后重新生成即可。</details>',
    ],
    [
        '先试着同步一条聊天',
        '<p>在<b>接收进度的设备</b>上点「检查更新」。比如想在电脑续聊，就在电脑上选中手机里的聊天，核对角色、存档和方向，再点「导入到本机」。</p><p>第一次建议选一条本机还没有的聊天。导入后打开对应角色，确认最后一条消息一致。</p><details><summary>以后每次都要配对吗？</summary>通常只配对一次。传输时两台设备都要在线，完成后就可以关掉另一台。两边都续写过时，先分别备份，避免覆盖。</details>',
    ],
];
