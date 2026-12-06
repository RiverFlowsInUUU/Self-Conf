// ============================================================================
//  clash-lazy 覆写脚本 — 把任意订阅改造成「懒人版」结构
// ============================================================================
//
//  作用
//    对任意 mihomo 订阅配置做整体覆写，使其与本仓库 profiles/lazy.yaml 一致：
//      · 3 个策略组（Proxy / AI / AD）
//      · 10 份规则集（7 份 MRS + 3 份 yaml）+ 13 条规则
//        2026-11-22：移除 AWAvenue-Ads（一份 MRS 规则集及其分流规则，已并入 RFU-Ads 94%）。
//      · DNS 双层广告拦截（fake-ip-filter + nameserver-policy rcode://success）
//      · 订阅内的节点直接成为组内成员 —— 不再需要 Airport 订阅槽位
//
//  与 clash-routing.js（分流版脚本）的关系
//    两者是同一骨架的两个切面，DNS / 过滤口径 / 图标基址 / IPv6 处理完全一致；
//    差别只在策略组粒度（3 组 vs 22 组）与规则数量（13 条 vs 27 条）。
//    想要「按应用 + 按地区」的细分，用 clash-routing.js；想要极简单出口，用本文件。
//
//  用法（Mihomo Party / Mihomo Purity 等支持 JS 覆写的客户端）
//    1) 把本文件放到可访问的 URL（或本地导入）；
//    2) 在客户端的「覆写」中导入，再绑到目标订阅上。
//
//  注意
//    · 本脚本会**整体替换** proxy-groups / rule-providers / rules / dns，
//      订阅自带的同名配置将被丢弃（节点 proxies 保留）；
//    · port / mixed-port 等入站端口不覆盖，交给客户端决定。
// ============================================================================

function main(config) {
  // ── 0. 兜底：确保关键字段存在 ──────────────────────────────────────────
  if (!config.proxies) config.proxies = [];

  // IPv6 显式关闭（顶层开关）：与 dns.ipv6 配套，双栈站点一律回落 IPv4，
  // 避免本机真实 IPv6 绕过 TUN 出网导致出口 IP 与节点不符。
  config.ipv6 = false;

  // 节点过滤口径（与分流版脚本一致）
  //   filter          —— 正向保留，作用于 include-all-proxies
  //   exclude-filter  —— 反向排除，作用于 include-all-proxies
  // ── 0.1 可选：Tailscale（**默认关闭**）──────────────────────────────────
  //
  //  为什么默认关：这个节点需要 Tailnet 侧授权才能上线，不用它的用户
  //  白拿一个"永远连不上"的成员 —— 更糟的是它一旦被选为出口、而目标不在
  //  Tailnet 路由内，mihomo 会**直接报错、不回退直连**（官方〈出站代理 · Tailscale〉）。
  //
  //  打开后本脚本会两件事一起做（缺一不可）：
  //    ① 往 config.proxies 不加修饰地追加一个节点（订阅原有节点全部保留）；
  //    ② 把它从所有 include-all 池里排除 —— 否则它会被当普通机场节点测速，
  //       甚至被 url-test / fallback 选成总出口。
  //
  //  启用步骤：把下面的 false 改成 true，重跑 build_profiles.py（静态模板）
  //  或直接把脚本重新导入客户端（脚本形态）。
  //
  //  auth-key：留空则首次有连接走到该节点时，内核在日志打印登录 URL
  //  （`log-level` 需为 info，否则看不到）；也可以填 Tailscale 后台生成的
  //  tskey-auth-… 免交互。
  const ENABLE_TAILSCALE = false;
  const TS_NAME = "Tailscale";
  if (ENABLE_TAILSCALE) {
    config.proxies.push({
      name: TS_NAME,
      type: "tailscale",
      udp: true,
      // auth-key: "tskey-auth-xxxx",
      // hostname: "mihomo",
      // state-dir: "./tailscale",
      // exit-node: "100.64.0.1",   // 不配则只能访问 Tailnet 内部
    });
  }

  const NODIRECT = "^((?!(直连|DIRECT)).)*$";
  // 启用 Tailscale 时把自有节点并入排除词（避免被 include-all 池收进测速）
  const NOJUNK = "剩余|流量|到期|过期|官网|订阅|重置|续费|Traffic|Expire|GB"
    + (ENABLE_TAILSCALE ? "|" + TS_NAME : "");

  // 通用健康检查参数
  const HC_URL = "https://www.gstatic.com/generate_204";
  const HC_INT = 300;

  // 图标基址（本仓自带 icons/，三内核共用同一份）
  const ICON = "https://raw.githubusercontent.com/RiverFlowsInUUU/self-conf/main/icons/";
  // 本仓 raw 基址（自托管清单 rules/ 用）
  const RAW = "https://raw.githubusercontent.com/RiverFlowsInUUU/self-conf/main/";
  // MetaCubeX MRS 规则集基址
  const JS = "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo";

  // 节点来源开关：
  //   include-all-proxies 引入内联 proxies（订阅转换后的常见形态）；
  //   若订阅额外带了 proxy-providers，则 include-all-proxies 不会包含它们，
  //   此时改用 include-all（= proxies + providers）避免节点成孤儿。
  const HAS_PROVIDERS =
    config["proxy-providers"] && Object.keys(config["proxy-providers"]).length > 0;
  const ALL_KEY = HAS_PROVIDERS ? "include-all" : "include-all-proxies";
  const allNodes = {};
  allNodes[ALL_KEY] = true;

  // ── 1. 策略组（3 个）───────────────────────────────────────────────────
  //  Proxy  主出口 —— 全池 url-test 自动择优
  //  AI     AI 流量出口 —— 默认随 Proxy，可手动指定
  //  AD     广告拦截 —— 默认 REJECT
  config["proxy-groups"] = [
    {
      name: "Proxy",
      type: "url-test",
      ...allNodes,
      filter: NODIRECT,
      "exclude-filter": NOJUNK,
      url: HC_URL,
      interval: HC_INT,
      tolerance: 50,
      icon: ICON + "Proxy.png",
    },
    {
      name: "AI",
      type: "select",
      proxies: ["Proxy"],
      ...allNodes,
      filter: NODIRECT,
      "exclude-filter": NOJUNK,
      icon: ICON + "grok.png",
    },
    {
      name: "AD",
      type: "select",
      // 单成员 REJECT —— 与姊妹仓懒人版同口径（该仓 893b406 有意收敛）。
      // 分流版脚本才是 REJECT / DIRECT 二选一。
      proxies: ["REJECT"],
      icon: ICON + "AdBlock.png",
    },
  ];

  // ── 2. 规则集（10 份）──────────────────────────────────────────────────
  const rp = {};
  config["rule-providers"] = rp;

  // MRS 远程集：原 GEOSITE / GEOIP 原生层，摆脱 geosite.dat 依赖（内置 3 domain + 2 ipcidr）
  [
    { n: "private", b: "domain" },
    { n: "cn", b: "domain" },
    { n: "category-ai-chat-!cn", b: "domain" },
  ].forEach(function (c) {
    rp[c.n] = {
      type: "http",
      behavior: c.b,
      format: "mrs",
      url: JS + "/geosite/" + c.n + ".mrs",
      path: "./rule_provider/" + c.n + ".mrs",
      interval: 86400,
    };
  });
  [
    { n: "private", b: "ipcidr" },
    { n: "cn", b: "ipcidr" },
  ].forEach(function (c) {
    rp["geoip-" + c.n] = {
      type: "http",
      behavior: c.b,
      format: "mrs",
      url: JS + "/geoip/" + c.n + ".mrs",
      path: "./rule_provider/geoip-" + c.n + ".mrs",
      interval: 86400,
    };
  });

  // 2026-11-22：移除 AWAvenue-Ads provider —— 已并入 RFU-Rules/mihomo-ads.yaml（94%）。

  // 直连白名单 / 广告主清单（自托管 RFU-Rules 仓，命名与分流版一致）
  // 2026-12-05：RFU-Direct / RFU-Ads 改 behavior=domain + format=mrs ——
  //        RFU-Rules 已出对应的 -domain.mrs（同一名单，前缀树查表）。
  //        RFU-AI / Claude-Anthropic 含 KEYWORD·REGEX·IP-CIDR，mrs 装不下，仍 classical。
  rp["RFU-Direct"] = {
    type: "http",
    behavior: "domain",
    format: "mrs",
    url: "https://raw.githubusercontent.com/RiverFlowsInUUU/RFU-Rules/main/mihomo-direct-domain.mrs",
    path: "./rule_provider/RFU-Direct.mrs",
    interval: 86400,
  };
  rp["RFU-Ads"] = {
    type: "http",
    behavior: "domain",
    format: "mrs",
    url: "https://raw.githubusercontent.com/RiverFlowsInUUU/RFU-Rules/main/mihomo-ads-domain.mrs",
    path: "./rule_provider/RFU-Ads.mrs",
    interval: 86400,
  };

  // 本仓自托管清单（上游无对应集）—— 与分流版共用同一份文件
  rp["RFU-AI"] = {
    type: "http",
    behavior: "classical",
    format: "yaml",
    url: "https://raw.githubusercontent.com/RiverFlowsInUUU/RFU-Rules/main/mihomo-ai.yaml",
    path: "./rule_provider/RFU-AI.yaml",
    interval: 86400,
  };
  rp["Claude-Anthropic"] = {
    type: "http",
    behavior: "classical",
    format: "yaml",
    url: "https://raw.githubusercontent.com/RiverFlowsInUUU/RFU-Rules/main/claude-anthropic.yaml",
    path: "./rule_provider/Claude-Anthropic.yaml",
    interval: 86400,
  };
  rp["apple-system"] = {
    type: "http",
    behavior: "classical",
    format: "yaml",
    url: RAW + "rules/apple_system.yaml",
    path: "./rule_provider/apple_system.yaml",
    interval: 86400,
  };

  // ── 3. 分流规则（13 条）────────────────────────────────────────────────
  // 次序与 profiles/lazy.yaml 逐位一致：
  //   ① 白名单  ② 广告拦截  ③ 内网 ×2  ④ Apple 系统服务
  //   ⑤ AI 分流 ×2  ⑥ 国内域名 + 国内 IP  ⑦ 兜底
  config.rules = [
    // ① 白名单 —— 抢在广告规则之前放行
    "RULE-SET,RFU-Direct,DIRECT",
    // ② 广告拦截 —— RFU-Ads，出口 AD（2026-11-22 移除原第二条 AWAvenue）
    "RULE-SET,RFU-Ads,AD",
    // ③ Apple 系统服务（激活 / 推送 / 定位 / 配对）—— 排在内网之前，
    //    与分流版（apple-update → apple-system → 内网）及姊妹仓
    //    （System 在 Lan / Private 之前）同序
    "RULE-SET,apple-system,DIRECT",
    // ④ 内网：私有 IP 段 + 私有域名，一律直连
    "RULE-SET,geoip-private,DIRECT,no-resolve",
    "RULE-SET,private,DIRECT",
    // ⑤ AI 分流：通用 AI 类目兜底在前，伴生域/宽后缀随后整域收编
    "RULE-SET,category-ai-chat-!cn,AI",
    "RULE-SET,RFU-AI,AI",
    "RULE-SET,Claude-Anthropic,AI,no-resolve",
    // ⑤b Google Play 下载 CDN / GMS 网关 —— 补国内直连集的反向误杀（2026-10-10 实测）
    //     Android 上 Play 无法更新/下载，根因是这两个域名被 `cn` 规则集接成 DIRECT
    //     （不是被下面那条 geoip-cn 抓走：它带 no-resolve，在 fake-ip 下已不再匹配域名）：
    //       · `redirector.xn--ngstr-lra8j.com` —— Loyalsoldier direct.txt **显式**收录
    //         （`DOMAIN,redirector.xn--ngstr-lra8j.com`），上游把 Play 重定向器判为国内直连。
    //         ⚠️ `cn`（geosite:cn）**不含**裸 `.cn` 后缀，故该域在 mihomo 侧不被直连集接住；
    //            它在此处显式补齐，三内核行为才对得齐。
    //       · `services.googleapis.cn`        —— 两套直连集（direct.txt 的 `DOMAIN-SUFFIX,cn`
    //         与 geosite:cn 的 `.cn`）**都会**用泛后缀接走（它是 `.cn` 域名，非显式收录）。
    //     `xn--ngstr-lra8j.com` 是 Play 下载 CDN 的 punycode 域（ångströ.com），其子域
    //     `rr1---sn-*` 实测解析到国内 GGC 缓存节点（58.254.149.194 / 中国电信）。
    //     分流版无此问题：它引用 `google`（geosite:google，已含 `xn--ngstr-lra8j.com`
    //     与 `googleapis.cn`，且排在 cn 之前）。懒人版不引用该集，故在此补齐。
    //     ⚠️ 落点依据：实测「AI 段之前」与「此处」结果完全相同（与前置各集零交集），
    //        按 ③ 段立的口径「顺序对结果无影响时不占用更靠前的语义位置」，故落在应用分流末尾。
    //        **不可**下移到 `cn` / `geoip-cn` 之后 —— first-match-wins，落到直连集后面就永远轮不到。
    //     ⚠️ 挂 `Proxy` 组（2026-10-13 起，此前为 `AI`）：这两个域属普通代理流量，
    //        归总出口；`Proxy` 在懒人版是 smart 组，出口由面板选择决定。
    "DOMAIN-SUFFIX,xn--ngstr-lra8j.com,Proxy",
    "DOMAIN-SUFFIX,services.googleapis.cn,Proxy",
    // ⑥ 国内：域名集在前、IP 集在后，都直连
    "RULE-SET,cn,DIRECT",
    "RULE-SET,geoip-cn,DIRECT,no-resolve",
    // ⑦ 兜底
    "MATCH,Proxy",
  ];

  // ── 4. DNS（含双层广告拦截）────────────────────────────────────────────
  // 关键：广告域名必须同时出现在
  //   ① fake-ip-filter  —— 否则 withFakeIP 对 A/AAAA 直接返回假 IP，
  //                        请求永远到不了 nameserver-policy；
  //   ② nameserver-policy = rcode://success —— 返回空回答，DNS 层拦截。
  // 且 nameserver-policy 中广告项必须写在 rule-set:private,cn 之前。
  config.dns = {
    enable: true,
    // 不返回 AAAA 记录，双栈站点自动回落 IPv4
    ipv6: false,
    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "respect-rules": true,
    "use-hosts": true,
    "use-system-hosts": false,
    "prefer-h3": false,

    // 引导解析器：只用于解析 DoH 端点自身的域名
    "default-nameserver": ["223.5.5.5", "119.29.29.29"],
    // 只解析**代理节点域名**（连节点前还没有代理可用，鸡生蛋问题）
    "proxy-server-nameserver": [
      "https://223.5.5.5/dns-query",
      "https://120.53.53.53/dns-query",
    ],
    // 只解析 DIRECT 出站的域名 —— 直连流量也不碰系统 DNS
    "direct-nameserver": [
      "https://223.5.5.5/dns-query",
      "https://120.53.53.53/dns-query",
    ],
    // 主解析器
    nameserver: [
      // 写 IP 字面量而非主机名：省掉一次「解析解析器」的明文引导查询（泄露面①）。
      // 官方要求 default-nameserver 必须为 IP 就是干这个用的。
      "https://1.1.1.1/dns-query",
      "https://8.8.8.8/dns-query",
    ],

    "nameserver-policy": {
      // 广告项**必须排在** rule-set:private / rule-set:cn 之前 —— 否则先命中 cn 就拿不到空回答；
      // 且必须同时在 fake-ip-filter 里列一遍（见下），否则拦截不生效。
      "rule-set:RFU-Ads": "rcode://success",
      // 官方示例是单名（geosite:xxx）。逗号多值无依据，拆成两条；
      // 同时统一用 rule-set: 前缀（与分流版一致，本仓规则集都是 rule-provider）。
      "rule-set:private": [
        "https://223.5.5.5/dns-query",
        "https://120.53.53.53/dns-query",
      ],
      "rule-set:cn": [
        "https://223.5.5.5/dns-query",
        "https://120.53.53.53/dns-query",
      ],
    },

    "fake-ip-filter": [
      "*.lan",
      "*.local",
      "*.localdomain",
      "*.home.arpa",
      "+.msftconnecttest.com",
      "+.msftncsi.com",
      "localhost.ptlogin2.qq.com",
      "+.srv.nintendo.net",
      "+.stun.playstation.net",
      "+.xboxlive.com",
      "stun.*",
      "time.*.com",
      "ntp.*.com",
      "+.pool.ntp.org",
      "+.market.xiaomi.com",
      // 广告清单：与 nameserver-policy 中的广告项一一对应
      "rule-set:RFU-Ads",
    ],
  };

  return config;
}
