# Stash · 覆写语义与加固

> **何时读**：改 `stash/override/*.stoverride`，或想弄明白「为什么 Stash 不能照抄 mihomo」时。
> 本文件是 Stash 侧的**主文档**；指路标在根 [`AGENTS.md`](../../../AGENTS.md) 的
> 「四侧指路标」一节（本仓**没有**嵌套 `AGENTS.md` —— 嵌套入口跨工具行为不一致）。

> 只想赶紧用起来 → 看 [`README`](../../../README.md) 的下载表（Stash 一行是**两份覆写文件**）。
>
> 目录
> [1 · 为什么 Stash 要单独一份](#1--为什么-stash-要单独一份) ·
> [2 · 键映射：mihomo ↔ Stash](#2--键映射mihomo--stash) ·
> [3 · 覆写的三条硬约束](#3--覆写的三条硬约束) ·
> [4 · DNS：端点必须大陆直连可达](#4--dns端点必须大陆直连可达) ·
> [5 · 原生 smart：与 Surge/Egern 同口径](#5--原生-smart与-surgeegern-同口径) ·
> [6 · 与静态模板的关系](#6--与静态模板的关系) ·
> [7 · 判据清单](#7--判据清单)

---

## 1 · 为什么 Stash 要单独一份

**Stash 不是第四个内核。** 它是 iOS / macOS 上的 Clash 系**客户端**
（内核是 Clash Premium），与本仓的三个**内核**（Surge / Egern / mihomo）不是同一层概念。
本仓 92 处「三内核」都指内核计数，与「几个客户端能跑」是两回事。

### 1.1 mihomo 的**脚本**不能直接用

mihomo 的 JS 覆写（`clash/override/clash-*.js`）由**客户端扩展**提供运行时
（Party / Verge Rev 等暴露 `main(config)` 直接改配置对象）。**Stash 做不到** ——
它的脚本体系（`script` + `script-providers`，见官方〈JavaScript 脚本〉）
是**改写 HTTP 请求/响应**的，与「改配置」无关。两者用途不同，覆写不通用。

### 1.2 mihomo 的**配置文件**也不能直接用 ⚠️

**这条更隐蔽，也更容易踩** —— 它不会报错，只会让网络悄悄坏掉：

把 `clash/profiles/*.yaml` 原样导入 Stash **能加载成功**，但 `respect-rules: true`
是 **mihomo 独有**，Stash 不认识 ⇒ **静默忽略** ⇒ `nameserver: [https://1.1.1.1/dns-query]`
变成**裸直连** ⇒ 大陆网络下解析超时。详见 §4。

⇒ 结论：Stash 侧必须用 `.stoverride` **重写**，不能指望「换个客户端读同一份配置」。

---

## 2 · 键映射：mihomo ↔ Stash

> 原理共用，**键名一律不能照抄**。以下只列 Stash 侧的差异；四侧完整对照见
> [`dns.md`](../dns.md) §7 的表。

| 语义 | mihomo | Stash | 备注 |
|:--|:--|:--|:--|
| DNS 查询路径 | `respect-rules: true` ⇒ 查询**走代理** | **默认「直接出站」，无对应键** | ⭐ 差异的根源，见 §4 |
| 直连域名解析器 | `direct-nameserver`（国内端点） | **无此键** ⇒ 由**主 `nameserver`** 承担 | ⭐ 这两个是同一个东西 |
| DNS 跟随规则 | `respect-rules: true` | 对应物叫 `follow-rule`，官方**不建议**开 | 开了会破坏 CDN 就近解析 |
| 节点入组 | `include-all` / `include-all-proxies`（两键） | **只有 `include-all`** | 见〈覆写的三条硬约束〉 |
| 排除节点 | `exclude-filter`（独立键） | **无此键** | 合进 `filter`，见〈覆写的三条硬约束〉 |
| 按域名换解析器 | `nameserver-policy`（`rule-set:` 前缀） | `nameserver-policy`（**只支持**精确域名 / 通配 / `geosite:`） | 无 `rule-set:` |
| 假 IP 模式 | `enhanced-mode: fake-ip` + `fake-ip-range` | **无此键** —— 默认就是 Fake IP | 不写 |
| DNS 层广告拦截 | `nameserver-policy: rcode://success` | **无 rcode 语法** ⇒ 改由**规则层 AD 组**承担 | 效果等价，发生在连接阶段 |
| IPv6 | 顶层 + `dns.ipv6` **两处**显式关 | 按官方〈IPv6 兼容性〉**自动**选择 | 不写该键 |
| 规则集格式 | `.mrs` 二进制（省内存） | **同样支持 `.mrs`**（rule-set 页：「Stash 也支持使用 MRS 格式的规则集，目前支持 behavior 为 domain 和 ipcidr」） | 与 mihomo 同格式，纯域名/ipcidr 集一律 mrs |
| 策略组隐藏 | — | `hidden: true` 可用 | 未见官方正文，但社区广泛使用 |

---

## 3 · 覆写的三条硬约束

### 3.1 ⭐ 数组默认是「**前置插入**」，必须写 `#!replace`

官方〈覆写配置（Override）〉语法参考原文：

> 对于数组类型的同名键，覆写文件的数组会**插入到原数组前面**
> ……若添加注释 `#!replace`，则采用完全覆盖方式合并

⇒ 本目录 4 个顶层数组键**全部**要写 `#!replace`：`proxy-groups` /
`rule-providers` / `rules` / `dns`。

⚠️ **漏写的后果是静默的**：订阅自带的 proxy-groups / rules 会残留在前面，
而规则**自上而下首次命中即生效** ⇒ 你的全部改动被架空，但 Stash 照常启动、
不报任何错。这是本侧**结构上的**第一大坑。

⭐ **唯一例外：`proxies`**（自有节点）。这一项**故意不写** `#!replace` ——
它的意图与上面 4 项相反：那 4 项是「替换订阅内容」，`proxies` 是「与订阅节点并存」。
前置插入正好让自有节点排在机场节点之前，且**不碰**订阅节点。
写了 `#!replace` 反而会把订阅节点整段清空（只剩自有节点 ⇒ 直接断网）。

判据：`check_stash_override.py` 判据 ②（对 `proxies` 是**反向**断言 ——
它必须**没有** `#!replace`）。

### 3.2 没有 `include-all-proxies`，只有 `include-all`

mihomo 里两个键分工不同：`include-all-proxies` 只收内联 `proxies`，
`include-all` 收 proxies **+** proxy-providers；脚本按订阅形态二选一。
**Stash 只有 `include-all`**（官方〈策略组〉：*"可以通过 include-all: true
引用所有的代理和远程代理集"*）⇒ 本仓统一用它。

**副作用是好的**：`include-all` 天然覆盖 provider 里的节点 ——
mihomo 侧「Smart 组看不到 provider 节点」那个问题，在 Stash 侧不存在。

### 3.4 自带节点：`type: tailscale`（内置客户端，可直接声明）

官方〈协议类型 · Tailscale〉（iOS/tvOS 3.4+ · macOS 4.2+）：

> Tailscale 节点可以直接作为一个 `type: tailscale` 代理加入 Stash。
> ……不填写 `auth-key`，在 Stash 的代理列表中打开对应节点菜单，
> 进入 Tailscale 页面完成交互认证。

```yaml
proxies:                      # ⚠️ 不写 #!replace（见 §3.1）
  - name: Tailscale
    type: tailscale
```

| 键 | 作用 | 本仓取值 |
|:--|:--|:--|
| `auth-key` | 预认证密钥，填了就免交互 | 不填（走登录页） |
| `hostname` | 向控制服务器报告的节点名 | 不填（用系统主机名） |
| `control-url` | 控制服务器，换地址 = 换独立身份，需重新认证 | 不填（官方） |
| `exit-node` | 优先出口节点（Stable ID / FQDN / hostname / IP） | 不填（自动选） |
| `auto-route-disabled` | `true` 关闭自动 Tailnet 路由 | 不填（**默认开**） |
| `direct-peer-udp` | 配 `dialer-proxy` 时对端 UDP 走本机网络 | 不填 |

> ⚠️ **与 mihomo 的 `type: tailscale` 是「同名不同集」，不能互抄。** 两侧都写 `- name:` + `type: tailscale`，看起来同形，但字段集合不同：Stash **没有** `state-dir` / `accept-routes` / `ephemeral` / `exit-node-allow-lan-access`，却**多**一个 `auto-route-disabled`（且 Stash 默认 auto-route **优先于 rules**）。从 mihomo 直接抄过来，YAML 照样能解析、因此**不会报错**，只会静默丢掉不认识的字段 —— 排障时极难发现。

**首次使用**：代理列表 → 该节点菜单 → Tailscale 页面 → 开始认证 → 浏览器授权 → 返回等状态刷新。
认证结果按控制服务器保存，之后不必重复登录。

✅ **实测（2026-12-06，Stash 5.1 / iOS）**：节点**不必属于任何策略组**也能出现在代理列表、
可进节点菜单完成认证；登录后即正常承载流量。所以本仓不为它单独建组 ——
省掉组数变动，也避免它被误当成“可选出口”。若哪天面板里看不到了，再补一个
`select` 组（成员 `[Tailscale, DIRECT]`）即可，届时组数与判据期望值要一起改。

⚠️ **auto-route 优先于 `rules`**：官方原文「它会优先于配置文件中的 `rules` 进行匹配」。
所以 tailnet 的 MagicDNS 后缀与各 Peer 的 v4/v6 地址会**直接**进该节点，
不需要、也无法用规则改写；要完全自控才设 `auto-route-disabled: true`。

⚠️ **它不该进任何 `include-all` 测速池**：tailscale 是“访问内网”的隧道，不是翻墙出口。
`include-all: true` 会把它当普通节点收进去，于是被 `url-test` 反复测速、
甚至可能被选成总出口。故各 `filter` 的负向断言里都要排除 `Tailscale`
（与 `直连` / `DIRECT` 同列）—— 分流版 3 处（倍率三档）+ 懒人版 2 处（Proxy / AI）。

### 3.3 没有 `exclude-filter` —— 排除词合进 `filter`

mihomo 的 `filter`（正向保留）与 `exclude-filter`（反向排除）是两个独立键。
Stash 只列了 `filter` ⇒ 排除词要写成 `(?!...)` **负向断言合进去**。

⚠️ **刻意的副作用**：mihomo 侧地区组不排除信息节点（`香港 官网` 会落进 `Hong Kong`），
Stash 侧因为把信息词并进了 `filter`，**会排除它** —— 比 mihomo 更严格。
这是改进而非漂移：信息节点本就不可用。

实测（38 个样本、.NET 引擎）：与「`filter` + `exclude-filter` 两键式」**逐样本等价**。

---

## 4 · DNS：端点必须大陆直连可达

### 4.1 官方原文（决定性）

〈内置 DNS 服务〉：

> 「默认情况下，Stash 发出的 DNS 查询均会**直接出站**，而不经由任何代理规则转发。」
> 「所有 DNS 请求将会**直接发送到服务器，不经过任何代理**。」
> （`default-nameserver` 注释）「除 `system` 外，服务器地址必须使用 IP。」

⇒ **Stash 里每一个 DNS 端点都是裸直连发出的**：`nameserver` /
`nameserver-policy` 的值 / `proxy-server-nameserver` 全部如此。

### 4.2 真机事故（2026-10-11）

**症状**：

```
connect error: resolve failed: 46-courier2.push.apple.com (A: resolve timeout…)
connect error: resolve failed: configuration-carry.ls.apple.com (A: resolve timeout…)
```

Apple 天气 / App Store / APNs 全部卡住。

**成因**：主 `nameserver` 从 mihomo 列照抄了 `https://1.1.1.1/dns-query` ——
大陆裸直连境外 DoH 必然超时，所有未被 policy 覆盖的域名全解析不了。
`push.apple.com` / `ls.apple.com` 在 [`apple_system.yaml`](../../../rules/apple_system.yaml)
里走 DIRECT，正落在这条路上。

**变体**：把 `clash/profiles/*.yaml` 原样导入 Stash 同样会坏（见 §1.2）。

### 4.3 正确写法

```yaml
dns: #!replace
  default-nameserver: [223.5.5.5, 119.29.29.29]   # 仅 IP 或 system
  nameserver:                                     # 大陆直连可达 + 加密
    - https://doh.18bit.cn/dns-query
    - https://doh.pub/dns-query
  nameserver-policy:
    'geosite:cn': https://223.5.5.5/dns-query
    'geosite:private': https://223.5.5.5/dns-query
  proxy-server-nameserver:
    - https://doh.18bit.cn/dns-query
    - https://dns.alidns.com/dns-query
```

**端点选型依据**（本仓实测，见 [`egern.md`](./egern.md) 的「实测铁律：国内解析器
不能用来解析境外域名」）：

| 端点 | 解 `www.google.com` 得到 | 能否当主 `nameserver` |
|:--|:--|:--|
| `doh.18bit.cn` | `216.239.38.120`（**真实**） | ✅ 可以 |
| `doh.pub` | 可用 | ✅ 可以 |
| `dns.alidns.com` | `31.13.92.37`（**GFW 污染**） | ❌ 只用于 `nameserver-policy` |
| `1.1.1.1` / `8.8.8.8` | 真实，但**大陆不可直连** | ❌ 见 §4.2 |

### 4.4 与 mihomo 的关系（**别照抄的根源**）

| | mihomo | Stash |
|:--|:--|:--|
| DNS 查询是否走代理 | ✅ `respect-rules: true` | ❌ **默认直接出站** |
| 因此主解析器可写 | 境外 DoH | **必须大陆可达** |
| 直连域名的解析 | `direct-nameserver` 专管 | **主 `nameserver`** 承担 |

**一句话**：mihomo 的 `direct-nameserver`（国内端点）在 Stash 侧**就是主 `nameserver`**；
而 mihomo 的主 `nameserver`（境外、靠 `respect-rules` 走代理）在 Stash 侧**没有对应物**。

---

## 5 · 原生 smart：与 Surge/Egern 同口径

`stash-routing.stoverride` 的 `Smart` 与 6 个地区组用**原生 `type: smart`**
（Stash **5.1.0**，2026-12-11 正式发布）+ `policy-priority` 五档；
`stash-lazy.stoverride` 的 `Proxy` 同为 `smart`（单出口，刻意不加权重）。

**为什么这是最省心的形态**：

| | 求值时机 | 能看到节点名？ | 结果 |
|:--|:--|:--|:--|
| mihomo 覆写脚本 | **生成期**（订阅加载时执行一次） | ❌ 看不到 provider 里的节点 | 只能对**内联**节点按倍率**排序**；且 `rateOf` 只认 `0.x` 低倍率，抓不到高倍率 |
| mihomo 主线 | — | — | **没有** `smart` 类型 ⇒ clash 侧只能用 `fallback` + 倍率三档表达 |
| Stash 5.1+ | **运行时**（`filter` 每次筛节点时求值） | ✅ 能 | 原生 `smart` + `policy-priority`，与 Surge/Egern 同口径 |

**`policy-priority` 语义（官方〈智能策略组〉）**：

- **数值越小优先级越高**（`<1` 提高、`>1` 降低）—— **与 Surge 同向**，与 OpenClash 相反。
- 格式 `正则:权重`，分号分隔；正则**区分大小写**、匹配节点名任意位置、**按书写顺序首命中**。
- 五档与 Surge/Egern **同值同序**：`0.01–0.09→0.1` · `0.1–0.4→0.15` · `0.5–0.9→0.5` ·
  `1.1–10 倍→2`（高倍率降权）。

**两条硬限制**：

- `smart` 组**只能含实际节点、不能嵌套策略组** ⇒ 旧的 `Low Mult.` / `Auto` / `High Mult.`
  三个档位组已移除（倍率偏好由 `policy-priority` 承担）。
- `interval` / `lazy` / `tolerance` 对它**不生效**，故不写；要完全关后台探测可加
  `benchmark-disabled: true`。

---

## 6 · 与静态模板的关系

```
clash/profiles/routing.yaml   ──（结构基准）──▶  stash/override/stash-routing.stoverride
clash/profiles/lazy.yaml      ──（结构基准）──▶  stash/override/stash-lazy.stoverride
```

**基准是「组名与语义」，不是逐字结构** —— Stash 5.1+ 用原生 `smart`，
而 mihomo 没有该类型，故 clash 侧保留 `fallback` + 倍率三档表达同一意图；
两侧**组数差 3**（那三个档位组），由四侧闸门的表示层映射承认（见下）。

⚠️ 这是本仓**唯一没有生成器**的派生（Stash 读不了 mihomo 的 JS，见〈为什么 Stash 要单独一份〉）⇒
改了静态模板的组/规则/次序**必须手工同步**。

**好消息：漏改会被判据抓住** —— `check_four_way_sync.py` 对拍四侧
（surge · egern · clash · stash），其中 F1 断言 `clash` 与 `stash` 规则**逐字相同**、
F2 断言组**逐字段相同**（「自动选优族」按 `SMART_REPR` 做表示层映射：stash=smart /
clash=url-test·fallback，但仍**逐字比 filter / exclude-filter / icon / hidden**）、
F3 断言 rule-provider 键序列相同。

⚠️ 但它对拍的是**结构**（规则序列 / 组 / 规则集键），**不是每一条注释**：
头注数字、散文说明改了没同步，判据看不出。**改结构靠判据，改陈述靠人。**

---

## 7 · 判据清单

```bash
python self-conf-skills/gates/check_stash_override.py  # 结构/引用/正则/规模（8 条注错判红）
python self-conf-skills/gates/check_stash_dns.py       # DNS 端点大陆可达（9 条判红）
python self-conf-skills/gates/check_four_way_sync.py   # 四侧意图对拍（clash ≡ stash）
```

| 判据 | 覆盖 |
|:--|:--|
| `check_stash_override.py` | YAML 语法 · `#!replace` · 正则可编译 · 组引用 · 规则集引用 · 出口策略 · 孤儿 · `behavior`/`format` · 规模 |
| `check_stash_dns.py` | 主 `nameserver` 存在且**大陆可达** · `nameserver-policy` 值同样可达 · `proxy-server-nameserver` 存在且可达 · 端点必须加密 · `default-nameserver` 只能 IP/`system` |
| `check_four_way_sync.py` | 四侧规则逐字相同 · 组逐项相同 · 规则集键序列相同 · 组名差集只含登记的刻意项 · 去向一致 |

**豁免表在 `check_four_way_sync.py` 顶部**（`Airport` 仅 Surge/Egern；
倍率三档仅 Clash（mihomo 无 smart）；两条广告规则的去向差异）—— 新增豁免必须写清为什么刻意。

全部判据都已注册进 `verify_all.py`（与 CI 同源）。
