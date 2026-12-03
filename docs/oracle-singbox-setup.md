# Oracle 免费实例 + sing-box + Clash Verge Rev 搭建配置清单

> 适用场景：家庭环境，稳定访问 GitHub 等站点，同时提升链路安全性。
> 服务端基于 sing-box 1.11.x（Linux ARM64 / AMD64），客户端基于 Clash Verge Rev + Mihomo 内核。
> 文中 `YOUR_IP`、`YOUR_UUID`、`YOUR_PRIVATE_KEY` 等占位符需替换为实际值。

整体链路：

```
家里设备 → Clash Verge Rev(Mihomo) → [VLESS-Reality 443 / Hysteria2 8443] → Oracle 免费实例 → 互联网
                     └─ 分流：GitHub 系域名走代理，国内站点直连
```

---

## 一、开实例

1. 注册 Oracle Cloud Free Tier（需信用卡做 $1 预授权验证，不会真扣）。
2. 创建实例时选 **Always Free** 规格：
   - 首选 `VM.Standard.A1.Flex`（Ampere ARM），最高 4 OCPU / 24 GB，Ubuntu 22.04 或 24.04 镜像，架构选 **aarch64**。
   - 区域优先选离家近的：**日本大阪/东京、新加坡、韩国首尔**，延迟最低。
   - 如果 A1 没库存，退而用 `VM.Standard.E2.1.Micro`（AMD，1 OCPU / 1 GB，够用但弱）。
3. 下载并保存 **SSH 私钥**，记下公网 IP。
4. 注意：Always Free 实例闲置仍会占用免费额度，且 Oracle 对长期空转的实例有回收策略（见第九节保活）。

## 二、放行端口（两层，缺一不可）

### ① 控制台层

计算 → 实例 → 点进 VCN → Security Lists → 添加入站规则：

| 方向 | 协议 | 源 | 端口 | 用途 |
|---|---|---|---|---|
| 入站 | TCP | 0.0.0.0/0 | 443 | VLESS-Reality |
| 入站 | UDP | 0.0.0.0/0 | 8443 | Hysteria2（可选） |

### ② 系统层

Oracle 的 Ubuntu 镜像自带 iptables REJECT 规则，必须手动放行，否则控制台开了也没用：

```bash
sudo iptables -L INPUT --line-numbers          # 先看清 REJECT 在第几行
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 8443 -j ACCEPT
sudo netfilter-persistent save
```

## 三、系统基础加固 + 加速

```bash
# 1. 更新
sudo apt update && sudo apt -y upgrade

# 2. 开启 BBR
echo "net.core.default_qdisc=fq" | sudo tee -a /etc/sysctl.conf
echo "net.ipv4.tcp_congestion_control=bbr" | sudo tee -a /etc/sysctl.conf
sudo sysctl -p
sysctl net.ipv4.tcp_congestion_control        # 应输出 bbr

# 3. SSH 加固：仅密钥登录
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
sudo systemctl restart ssh

# 4. 装 fail2ban 防爆破
sudo apt -y install fail2ban
```

## 四、安装 sing-box

ARM64 用官方 deb 包最稳（版本号替换为当前最新）：

```bash
curl -LO https://github.com/SagerNet/sing-box/releases/download/v1.11.0/sing-box_1.11.0_linux_arm64.deb
sudo dpkg -i sing-box_1.11.0_linux_arm64.deb
sing-box version
```

AMD64 实例把文件名中的 `arm64` 换成 `amd64`。

## 五、生成密钥

```bash
sing-box generate uuid                       # → YOUR_UUID
sing-box generate reality-keypair            # → PrivateKey / PublicKey
sing-box generate rand --hex 8               # → YOUR_SHORT_ID
```

**私钥只放服务端，公钥只放客户端**，别搞混。

## 六、服务端配置

写入 `/etc/sing-box/config.json`（JSON 不支持注释，字段说明见表后）：

```json
{
  "log": {
    "level": "info",
    "timestamp": true
  },
  "inbounds": [
    {
      "type": "vless",
      "tag": "vless-reality",
      "listen": "::",
      "listen_port": 443,
      "users": [
        {
          "uuid": "YOUR_UUID",
          "flow": "xtls-rprx-vision"
        }
      ],
      "tls": {
        "enabled": true,
        "server_name": "www.microsoft.com",
        "reality": {
          "enabled": true,
          "handshake": {
            "server": "www.microsoft.com",
            "server_port": 443
          },
          "private_key": "YOUR_PRIVATE_KEY",
          "short_id": ["YOUR_SHORT_ID"]
        }
      }
    },
    {
      "type": "hysteria2",
      "tag": "hy2",
      "listen": "::",
      "listen_port": 8443,
      "users": [
        { "password": "YOUR_HY2_PASSWORD" }
      ],
      "tls": {
        "enabled": true,
        "alpn": ["h3"],
        "certificate_path": "/etc/sing-box/hy.crt",
        "key_path": "/etc/sing-box/hy.key"
      }
    }
  ],
  "outbounds": [
    { "type": "direct", "tag": "direct" }
  ]
}
```

关键点：

- `server_name` / `handshake.server` 是被伪装的真实 TLS 站点，选一个**海外、支持 TLS1.3、落地在附近**的域名（`www.microsoft.com`、`www.cloudflare.com`、`www.apple.com` 都可以）。该值客户端必须一致。
- Reality **不需要域名也不需要证书**，这是它最大的优点。
- Hysteria2 需要证书，自签即可（客户端会 `skip-cert-verify`）：

```bash
sudo openssl req -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
  -keyout /etc/sing-box/hy.key -out /etc/sing-box/hy.crt -days 3650 -subj "/CN=www.bing.com"
sudo chmod 600 /etc/sing-box/hy.key
```

校验并启动：

```bash
sudo sing-box check -c /etc/sing-box/config.json
sudo systemctl enable --now sing-box
sudo systemctl status sing-box
sudo journalctl -u sing-box -f        # 看有无报错
```

## 七、客户端：Clash Verge Rev

1. 从 `clash-verge-rev/clash-verge-rev` 的 Release 下载 Windows x64 安装包，安装后开启**服务模式（Service Mode）**，TUN 模式才可用。
2. 配置 → 新建 → **本地文件（Local）**，粘贴下面的 YAML。
3. 开启 **TUN 模式**（全局接管流量）或仅开系统代理（只接管浏览器/支持系统代理的程序）。

```yaml
mixed-port: 7897
allow-lan: false
mode: rule
log-level: info
ipv6: false

dns:
  enable: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  nameserver:
    - https://1.1.1.1/dns-query
    - https://dns.google/dns-query
  fallback:
    - https://1.1.1.1/dns-query
  fallback-filter:
    geoip: true

proxies:
  - name: "oracle-reality"
    type: vless
    server: YOUR_IP
    port: 443
    uuid: YOUR_UUID
    network: tcp
    udp: true
    tls: true
    flow: xtls-rprx-vision
    servername: www.microsoft.com
    client-fingerprint: chrome
    reality-opts:
      public-key: YOUR_PUBLIC_KEY
      short-id: YOUR_SHORT_ID

  - name: "oracle-hy2"
    type: hysteria2
    server: YOUR_IP
    port: 8443
    password: YOUR_HY2_PASSWORD
    sni: www.bing.com
    skip-cert-verify: true
    alpn:
      - h3

proxy-groups:
  - name: "PROXY"
    type: select
    proxies: ["auto", "oracle-reality", "oracle-hy2", "DIRECT"]
  - name: "auto"
    type: url-test
    proxies: ["oracle-reality", "oracle-hy2"]
    url: "https://www.gstatic.com/generate_204"
    interval: 300
    tolerance: 50

rules:
  # GitHub 系全量走代理
  - DOMAIN-SUFFIX,github.com,PROXY
  - DOMAIN-SUFFIX,githubusercontent.com,PROXY
  - DOMAIN-SUFFIX,githubassets.com,PROXY
  - DOMAIN-SUFFIX,github.io,PROXY
  - DOMAIN-SUFFIX,ghcr.io,PROXY
  - DOMAIN-SUFFIX,githubcopilot.com,PROXY
  # 国内直连，保速度
  - GEOSITE,cn,DIRECT
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
```

要点：

- `flow`、`servername`、`public-key`、`short-id` 必须和服务端完全一致，任何一项不匹配都连不上。
- `client-fingerprint: chrome` 对 Reality 是**必须**的。
- Reality 走 TCP，抗封锁性好但受丢包影响；Hysteria2 走 UDP + BBR，弱网下通常更快，两者做成 `auto` 按延迟自动选。

## 八、验收清单

| 检查项 | 方法 | 期望结果 |
|---|---|---|
| 服务端进程 | `systemctl status sing-box` | active (running) |
| 端口连通 | Windows: `Test-NetConnection YOUR_IP -Port 443` | TcpTestSucceeded: True |
| 出口 IP | 浏览器访问 `https://www.cloudflare.com/cdn-cgi/trace` | `ip=` 显示为 Oracle 实例 IP |
| GitHub 加速 | 打开 `https://raw.githubusercontent.com/git/git/master/README.md` | 秒开 |
| DNS 泄露 | 访问 `https://browserleaks.com/dns` | 只出现 Cloudflare/Google DNS，无本地运营商 |
| 分流正确 | 打开 `baidu.com` 看 PROXY 组的连接日志 | 走 DIRECT |

## 九、维护与踩坑

- **保活**：Oracle 会回收长期低负载实例。加个轻量 cron 每几分钟产生一点负载即可，例如 `*/5 * * * * dd if=/dev/zero of=/dev/null bs=1M count=200 status=none`（只占 CPU，几秒内结束）。
- **IP 被封**：Reality 被封的概率低但存在，被封后在控制台给实例换公网 IP，客户端改 `server` 即可。
- **端口冲突**：如果以后要装 nginx，443 已被 sing-box 占用，需改用 8443 或让 nginx 走别的端口。
- **配置备份**：`/etc/sing-box/config.json` 和客户端的 YAML 都留在本机一份，重装时直接还原。
- **升级**：`apt-mark hold sing-box` 防止 apt 自动升级导致配置不兼容；手动升级前先看 Release Notes。
- **不要开 `allow-lan: true`**：除非清楚局域网里都有什么设备，否则任何连你家 Wi-Fi 的人都能用你的出口。
- **合规**：跨境网络使用受当地法律监管，长期使用前请自行确认合规性。
