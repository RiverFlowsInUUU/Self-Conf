// ============================================================================
//  clash-routing 覆写脚本 — 把任意订阅改造成「自用版」结构
// ============================================================================
//
//  作用
//    对任意 mihomo 订阅配置做整体覆写，使其与 clash/profiles/routing.yaml 一致：
//      · 24 个策略组（Proxy + Smart + 4 个 AI 应用组 + AI + 9 个应用组 + Apple Update + AD + 6 地区组）
//        ⚠️ 分解式字面相加必须等于 24：「5 个 AI 组 + AI」会把 AI 重复计数成 25。
//           ChatGPT / Gemini / Claude / Meta 是 4 个 AI 应用组，AI 是它们之外的第 5 个。
//      · 25 份规则集（21 份 MRS + 4 份 yaml）+ 29 条规则
//        2026-11-22：移除 AWAvenue-Ads（一份 MRS 规则集及其分流规则，已并入 RFU-Ads 94%）。
//        ⚠️ 这些数字由 self-conf-skills/gates/clash/check_header_numbers.py 与脚本实际输出对拍，
//           改了策略组或规则后如不同步更新，CI 会判负。
//      · DNS 双层广告拦截（fake-ip-filter + nameserver-policy rcode://success）
//      · 订阅内的节点直接成为组内成员 —— 不再需要 Airport 订阅组
//
//  与静态模板的差异（**两条都是刻意的，不是漂移**）
//    ① 节点来源写法：静态模板用 `use: [Airport]` 引入订阅；本脚本按输入形态**二选一**：
//       输入带 `proxy-providers` 时用 `include-all`（= proxies + providers），
//       否则用 `include-all-proxies: true`（只收内联 `proxies`）—— 见代码 HAS_PROVIDERS / ALL_KEY。
//       这样可避免 provider 节点成为孤儿。
//    ② Smart 组的粒度：静态模板是「Smart(fallback) → 三档隐藏子组
//       Low Mult. / Auto / High Mult.」，本脚本是**单组 fallback**。
//       ⚠️ **这是机制差异，不要去"对齐"**：覆写脚本在订阅加载时只执行一次，
//          生成期看不到 provider 里的节点名，因此做不到「按倍率分档」；
//          脚本侧的替代方案是按倍率**排序**成员顺序（见 sortedByRate）。
//       详见 references/profiles/clash.md §7，以及 gates/clash/check_script_sync.py
//       的 EXPECTED_DIFF 白名单（它打印提醒但**不判负**）。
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
  if (!config["proxy-groups"]) config["proxy-groups"] = [];

  // 规则集整体重建：订阅自带的 rule-providers 一律丢弃，
  // 只保留本脚本定义的 24 份（避免残留无用 provider 与命名冲突）。
  config["rule-providers"] = {};

  // 节点筛选（官方 groupbase.go 的 GetProxies 中依次应用）：
  //   filter          —— 正向保留，作用于 include-all-proxies
  //   exclude-filter  —— 反向排除，作用于 include-all-proxies
  //   exclude-type    —— 按节点类型排除，仅作用于 proxies 字段
  //
  // ⚠️ 下面两个常量在本脚本里**只用于 JS 内部预筛**（算 Smart 的成员顺序），
  //    **不是**输出的配置键 —— 实测：本脚本产出的 22 个组里一个 `exclude-filter` 都没有。
  //    · NODIRECT / NOJUNK → 只作用于 `usable`（见下方），决定谁进 Smart 的候选顺序；
  //    · 地区组的成员由 `filter` 在**运行时**筛（见各地区组），不经过这两个常量。
  //
  // ⚠️ 信息节点（「剩余流量 / 套餐到期 / 官网」）的排除**不发生在地区组**，
  //    而是靠 `Other Regions` 的负向断言 —— 三内核一致（Surge / Egern 的
  //    `Other Regions` 同样把信息词写在排除块里，地区组则都不写）。
  //    ⇒ 含地区词的信息节点（如「香港 官网」）会落进对应地区组，这是三内核的
  //      **一致行为**，不是本脚本的疏漏。详见 references/profiles/clash.md §6.4。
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

  // 倍率解析：从节点名里抓出「低倍率」数字（0.01 / 0.1 / 0.5 …）。
  //  倍率判据：必须以 `0.` 开头、
  //  末位非零、且前面不能紧跟数字或小数点 —— 这样「0.1倍 / 0.1倍率 / 0.1x / 0.5」都能抓到，
  //  而「香港 01」「1.5GB」「剩余流量」不会误伤。抓不到就返回 null（视为正常倍率）。
  function rateOf(name) {
    var m = String(name || "").match(/(?:^|[^\d.])(0\.\d*[1-9])/);
    return m ? parseFloat(m[1]) : null;
  }

  // 按倍率从小到大排出节点顺序（倍率低的优先用；无倍率的排最后）。
  //  同倍率内保持订阅原顺序，不做额外打乱 —— 顺序即 fallback 的优先级。
  function sortedByRate(names) {
    return names.slice().sort(function (a, b) {
      var ra = rateOf(a), rb = rateOf(b);
      if (ra === null && rb === null) return 0;
      if (ra === null) return 1;
      if (rb === null) return -1;
      if (ra !== rb) return ra - rb;
      return 0;
    });
  }

  // 通用健康检查参数
  const HC_URL = "https://www.gstatic.com/generate_204";
  const HC_INT = 300;

  // 图标基址（本仓自带 icons/，三内核共用同一份）
  const ICON = "https://raw.githubusercontent.com/RiverFlowsInUUU/self-conf/main/icons/";
  // 本仓 raw 基址（自托管清单 rules/ 用）
  const RAW = "https://raw.githubusercontent.com/RiverFlowsInUUU/self-conf/main/";

  // 节点来源开关：
  //   include-all-proxies 引入内联 proxies（订阅转换后的常见形态）；
  //   若订阅额外带了 proxy-providers，则 include-all-proxies 不会包含它们，
  //   此时改用 include-all（= proxies + providers）避免节点成孤儿。
  const HAS_PROVIDERS =
    config["proxy-providers"] && Object.keys(config["proxy-providers"]).length > 0;
  const ALL_KEY = HAS_PROVIDERS ? "include-all" : "include-all-proxies";
  const allNodes = {};
  allNodes[ALL_KEY] = true;

  // Smart 的候选节点名：只从**内联 `config.proxies`** 取，并套用与地区组相同的过滤口径。
  //   ⚠️ 这里是本脚本**唯一**使用 NODIRECT / NOJUNK 的地方（JS 内部预筛，非配置键）。
  //   ⚠️ 已知边界：脚本在订阅加载时只执行一次、看不到 provider 里的节点，
  //      故 provider-only 订阅下 `usable` 为空 ⇒ Smart 退化为 `["DIRECT"]`。
  //      这是机制决定的（详见 references/profiles/clash.md §7），不是缺陷。
  var usable = (config.proxies || [])
    .map(function (p) { return p && p.name; })
    .filter(function (n) {
      if (!n) return false;
      if (!new RegExp(NODIRECT).test(n)) return false;
      if (new RegExp(NOJUNK).test(n)) return false;
      return true;
    });
  // 按倍率升序 —— Smart 组的成员顺序即 fallback 的优先级
  var smartOrder = sortedByRate(usable);

  // ── 1. 策略组 ─────────────────────────────────────────────────────────
  // 说明：
  //   · 用 include-all-proxies 引入订阅的全部节点（等价于静态模板的 use: [Airport]）
  //   · 组间引用走 proxies 字段；节点由 include-all-proxies 注入
  //   · filter 同时作用于 include-all-proxies，故地区组直接靠 filter 筛选
  config["proxy-groups"] = [
    {
      name: "Proxy",
      type: "select",
      // 对齐 SC 的 Proxy：Smart + 6 个地区组（Other Regions 收尾，接住落单节点）
      proxies: [
        "Smart",
        "Hong Kong", "Taiwan", "Japan", "Singapore", "United States",
        "Other Regions",
      ],
      icon: ICON + "Proxy.png",
    },
    {
      name: "Smart",
      type: "fallback",
      // 成员顺序 = 倍率优先级：0.01 → 0.1 → 0.5 → 正常倍率。
      // 顺序由脚本按节点名动态算出（见 sortedByRate），不写死正则分档。
      proxies: smartOrder.length ? smartOrder : ["DIRECT"],
      url: HC_URL,
      interval: HC_INT,
      icon: ICON + "Auto.png",
    },

    {
      name: "ChatGPT",
      type: "select",
      // 对齐 SC 的 ChatGPT：美国 → 台湾 → 日本 → 新加坡
      proxies: ["United States", "Taiwan", "Japan", "Singapore"],
      icon: ICON + "openai.png",
    },
    {
      name: "Gemini",
      type: "select",
      // 对齐 SC 的 Gemini：美国 → 台湾 → 日本 → 新加坡
      proxies: ["United States", "Taiwan", "Japan", "Singapore"],
      icon: ICON + "gemini-color.png",
    },
    {
      name: "Claude",
      type: "select",
      // 依次回落：台湾 → 日本 → 新加坡 → 美国
      proxies: ["Taiwan", "Japan", "Singapore", "United States"],
      icon: ICON + "claude-color.png",
    },

    {
      name: "Meta",
      type: "select",
      // 对齐 SC 的 Meta：美国 → 台湾 → 日本 → 新加坡
      proxies: ["United States", "Taiwan", "Japan", "Singapore"],
      icon: ICON + "meta-color.png",
    },

    {
      name: "OpenCode",
      type: "select",
      // 独立组：成员同 Proxy（Smart + 6 地区组），末尾追加 DIRECT 便于一键直连
      proxies: ["Smart", "Hong Kong", "Taiwan", "Japan", "Singapore", "United States", "Other Regions", "DIRECT"],
      icon: ICON + "opencode.png",
    },

    {
      name: "AI",
      type: "select",
      // 对齐 SC 的 AI：Smart 打头，其后 台湾 → 日本 → 新加坡 → 美国
      proxies: ["Smart", "Taiwan", "Japan", "Singapore", "United States"],
      icon: ICON + "grok.png",
    },
    {
      name: "YouTube",
      type: "select",
      proxies: ["Smart", "Hong Kong", "Taiwan", "Japan", "Singapore", "United States"],
      icon: ICON + "YouTube.png",
    },

    {
      name: "Emby",
      type: "select",
      proxies: ["Smart", "Hong Kong", "Taiwan", "Japan", "Singapore", "United States"],
      icon: ICON + "Emby.png",
    },

    {
      name: "Google",
      type: "select",
      proxies: ["Gemini", "Smart", "Hong Kong", "Taiwan", "Japan", "Singapore", "United States"],
      icon: ICON + "Google.png",
    },

    {
      name: "Telegram",
      type: "select",
      proxies: ["Smart", "Hong Kong", "Taiwan", "Japan", "Singapore", "United States"],
      icon: ICON + "Telegram.png",
    },

    {
      name: "YouTube Music",
      type: "select",
      proxies: ["United States", "Hong Kong", "Taiwan", "Japan", "Singapore"],
      icon: ICON + "YouTubeMusic.png",
    },

    {
      name: "Spotify",
      type: "select",
      proxies: ["United States", "Hong Kong", "Taiwan", "Japan", "Singapore"],
      icon: ICON + "Spotify.png",
    },

    {
      name: "Twitter",
      type: "select",
      proxies: ["Smart", "Hong Kong", "Taiwan", "Japan", "Singapore", "United States"],
      icon: ICON + "Twitter.png",
    },

    {
      name: "Microsoft",
      type: "select",
      proxies: ["DIRECT", "Proxy"],
      icon: ICON + "Microsoft.png",
    },
    {
      name: "Apple Update",
      type: "select",
      proxies: ["DIRECT", "REJECT"],
      icon: ICON + "Apple.png",
    },

    {
      name: "AD",
      type: "select",
      // 对齐 SC 的 AD：REJECT / DIRECT 二选一（不设 PASS ——
      // PASS 语义为「绕过代理直连」，与二选一的拦截口径不符，易误操作）
      proxies: ["REJECT", "DIRECT"],
      icon: ICON + "AdBlock.png",
    },

    {
      name: "Hong Kong",
      type: "url-test",
      ...allNodes,
      // `(?i)` 放在**正向半串的最前面**：.NET 语义下内联 flag 只作用于
      // 「定义点之后」的部分（regexp2 是 .NET 引擎的移植，匹配行为一致）。
      // 此前 `HK` 写在 `(?i)` 之前 ⇒ 小写 `hk 01` 进不了本组、却被 Other Regions 排除。
      filter: "(?i)(?=.*(香港|港|HK|Hong))^((?!(台|日|韩|新|美)).)*$",
      url: HC_URL,
      interval: HC_INT,
      tolerance: 50,
      icon: ICON + "HongKong.png",
    },

    {
      name: "Taiwan",
      type: "url-test",
      ...allNodes,
      filter: "(?i)(?=.*(台湾|台|TW|Taiwan|Tai|TPE|Taipei))^((?!(港|韩|新|美|日)).)*$",
      url: HC_URL,
      interval: HC_INT,
      tolerance: 50,
      icon: ICON + "Taiwan.png",
    },

    {
      name: "Japan",
      type: "url-test",
      ...allNodes,
      // 正向词含机场三字码与城市名（对齐姊妹仓写法）：
      // 否则「东京 01」「NRT 03」这类节点既进不了日本组、又被 Other Regions 排除 ⇒ 无组可归。
      filter: "(?i)(?=.*(日本|东京|大阪|日|JP|Japan|NRT|HND|KIX|FUK|NGO|OSA|CTS|SDJ|OKA))^((?!(港|台|韩|新|美)).)*$",
      url: HC_URL,
      interval: HC_INT,
      tolerance: 50,
      icon: ICON + "Japan.png",
    },

    {
      name: "Singapore",
      type: "url-test",
      ...allNodes,
      // ⚠️ 本组此前**完全没有 `(?i)`**，是全仓唯一一处 —— 小写 `singapore 01`
      //    进不了本组、却被 Other Regions 排除 ⇒ 无组可归。现按三内核对齐补上。
      filter: "(?i)(?=.*(新加坡|坡|狮城|SG|SGP|SIN|Singapore))^((?!(台|日|韩|深|美)).)*$",
      url: HC_URL,
      interval: HC_INT,
      tolerance: 50,
      icon: ICON + "Singapore.png",
    },

    {
      name: "United States",
      type: "url-test",
      ...allNodes,
      // 同上：补美国城市名与机场三字码，避免「LAX 02」「硅谷 03」无组可归。
      filter: "(?i)(?=.*(美国|美|US|USA|United|States|America|洛杉矶|硅谷|西雅图|芝加哥|达拉斯|凤凰城|阿什本|纽约|迈阿密|波士顿|休斯顿|亚特兰大|拉斯维加斯|圣地亚哥|盐湖城|奥斯汀|波特兰|丹佛|奥克兰|安大略|圣安娜|LAX|SJC|SFO|SEA|ORD|JFK|DFW|IAD|PHX|ATL|BOS|MIA|EWR|LGA|IAH|HOU|DEN|OAK|ONT|SNA|LAS|PDX|DAL|SAN|SLC|MSP))^((?!(港|台|韩|新|日)).)*$",
      url: HC_URL,
      interval: HC_INT,
      tolerance: 50,
      icon: ICON + "UnitedStates.png",
    },

    {
      name: "Other Regions",
      type: "url-test",
      ...allNodes,
      // `(?i)` 放在最前，与 5 个地区组的正向半串**同为大小写不敏感** ——
      // 否则小写英文名（`hongkong 01` / `united states 01`）会同时落进本组与自己的地区组。
      // Surge / Egern 两侧的 Other Regions 也用 `(?xi)`（含 i），此处与二者对齐。
      // ⚠️ `(?i)` 必须在 `^` 之前：内联 flag 只作用于定义点之后的部分。
      filter: "(?i)^(?!(.*(香港|港|HK|Hong|台湾|台|TW|Taiwan|Tai|TPE|Taipei|日本|东京|大阪|日|JP|Japan|NRT|HND|KIX|FUK|NGO|OSA|CTS|SDJ|OKA|新加坡|坡|狮城|SG|Singapore|SIN|SGP|美国|美|US|United|States|America|USA|洛杉矶|硅谷|西雅图|芝加哥|达拉斯|凤凰城|阿什本|纽约|迈阿密|波士顿|休斯顿|亚特兰大|拉斯维加斯|圣地亚哥|盐湖城|奥斯汀|波特兰|丹佛|奥克兰|安大略|圣安娜|LAX|SJC|SFO|SEA|ORD|JFK|DFW|IAD|PHX|ATL|BOS|MIA|EWR|LGA|IAH|HOU|DEN|OAK|ONT|SNA|LAS|PDX|DAL|SAN|SLC|MSP)))(?!(.*(剩余|流量|到期|过期|官网|订阅|重置|续费|Traffic|Expire|GB|倍率|测试|有效|禁止|邮箱|客服|地址|网站|群组))).+$",
      url: HC_URL,
      interval: HC_INT,
      tolerance: 50,
      icon: ICON + "WorldMap.png",
    },
  ];

  // ── 2. 规则集（21 份 MRS + 4 份 yaml）────────────────────────────────────
  const JS = "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo";
  const rp = config["rule-providers"];

  // 15 个 geosite 域分类
  [
    "apple-update", "spotify", "private", "category-ai-chat-!cn",
    "github", "youtube", "google", "microsoft", "apple-cn", "telegram", "twitter",
    "cn", "openai", "google-gemini", "meta",
  ].forEach(function (c) {
    rp[c] = {
      type: "http",
      behavior: "domain",
      format: "mrs",
      url: JS + "/geosite/" + c + ".mrs",
      path: "./rule_provider/" + c + ".mrs",
      interval: 86400,
    };
  });

  // 4 个 geoip 分类（IP 兜底用）
  ["private", "google", "telegram", "cn"].forEach(function (c) {
    rp["geoip-" + c] = {
      type: "http",
      behavior: "ipcidr",
      format: "mrs",
      url: JS + "/geoip/" + c + ".mrs",
      path: "./rule_provider/geoip-" + c + ".mrs",
      interval: 86400,
    };
  });

  // 自定义清单（上游没有对应 geosite 分类）
  // 2026-11-22：移除 AWAvenue-Ads provider —— 已并入 RFU-Rules/mihomo-ads.yaml（94%）。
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

  // 本仓自托管清单（上游无对应集，或属自用枚举）
  // 同构，但**自托管不跨项目引用**，改内容只需动本仓 rules/ 目录。
  rp["emby"] = {
    type: "http",
    behavior: "classical",
    format: "yaml",
    url: RAW + "rules/emby.yaml",
    path: "./rule_provider/emby.yaml",
    interval: 86400,
  };

  // AI 伴生域整合集：补 MetaCubeX category-ai-chat-!cn 漏掉的 93 条
  // （认证 / 遥测 / 风控类基础设施域），与姊妹仓 RFU-Rules 的 RFU-AI 清单同源。
  rp["RFU-AI"] = {
    type: "http",
    behavior: "classical",
    format: "yaml",
    url: "https://raw.githubusercontent.com/RiverFlowsInUUU/RFU-Rules/main/mihomo-ai.yaml",
    path: "./rule_provider/RFU-AI.yaml",
    interval: 86400,
  };
  // Claude/Anthropic 专属包（RFU-Rules 托管，含 IP/ASN/PROCESS + 第三方依赖），替代浅版 geosite anthropic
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

  // ── 3. 分流规则 ────────────────────────────────────────────────────────
  config.rules = [
    "RULE-SET,RFU-Direct,DIRECT",
    "RULE-SET,RFU-Ads,AD",
    "RULE-SET,apple-update,Apple Update",
    "RULE-SET,apple-system,DIRECT",
    "RULE-SET,geoip-private,DIRECT,no-resolve",
    "RULE-SET,private,DIRECT",
    "RULE-SET,openai,ChatGPT",
    "RULE-SET,google-gemini,Gemini",
    "RULE-SET,Claude-Anthropic,Claude,no-resolve",
    "RULE-SET,meta,Meta",
    "DOMAIN-SUFFIX,museai.com,Meta",
    "DOMAIN-SUFFIX,opencode.ai,OpenCode",
    "RULE-SET,category-ai-chat-!cn,AI",
    "RULE-SET,RFU-AI,AI",
    // YouTube Music：bm7 的 Clash 版清单也只有 music.youtube.com 一条，
    // 与硬编码等效且无增益，故保留内联写法（避免一次无谓的远程拉取）
    "DOMAIN-SUFFIX,music.youtube.com,YouTube Music",
    "RULE-SET,github,Proxy",
    "RULE-SET,youtube,YouTube",
    "RULE-SET,emby,Emby",
    "RULE-SET,google,Google",
    "RULE-SET,spotify,Spotify",
    "RULE-SET,twitter,Twitter",
    "RULE-SET,microsoft,Microsoft",
    "RULE-SET,apple-cn,DIRECT",
    "RULE-SET,telegram,Telegram",
    // geoip-* 是 IP 规则（behavior: ipcidr），一律带 no-resolve：
    // 否则为判定「目标 IP 是否命中」会先触发一次本地解析。
    // 源码依据：rules/parser.go `case "RULE-SET": isSrc, noResolve := RC.ParseParams(params)`
    // —— RULE-SET 确实解析该参数并传给 NewRuleSet。
    "RULE-SET,geoip-google,Google,no-resolve",
    "RULE-SET,geoip-telegram,Telegram,no-resolve",
    "RULE-SET,cn,DIRECT",
    "RULE-SET,geoip-cn,DIRECT,no-resolve",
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
    // IPv6 显式关闭：不向客户端返回 AAAA 记录，双栈站点自动回落 IPv4。
    // 否则本机真实 IPv6 会绕过 TUN 直接出网（站点测到的出口 IP 与节点不符）。
    // 三个内核均显式关闭 IPv6。
    ipv6: false,
    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "respect-rules": true,
    "use-hosts": true,
    "use-system-hosts": false,
    "prefer-h3": false,

    "default-nameserver": ["223.5.5.5", "119.29.29.29"],

    "direct-nameserver": [
      "https://doh.18bit.cn/dns-query",
      "https://dns.alidns.com/dns-query",
    ],
    "proxy-server-nameserver": [
      "https://doh.18bit.cn/dns-query",
      "https://dns.alidns.com/dns-query",
    ],

    nameserver: [
      // 写 IP 字面量而非主机名：省掉一次「解析解析器」的明文引导查询。
      // 官方要求 default-nameserver 必须为 IP（就是干这个用的），
      // 但 nameserver 写主机名时，仍要靠它去解析 cloudflare/google 的域名 ——
      // 那是一次 100% 会发生的明文查询（泄露面①）。改成 IP 即消除。
      "https://1.1.1.1/dns-query",
      "https://8.8.8.8/dns-query",
    ],
    fallback: [
      // 写 IP 字面量而非主机名：省掉一次「解析解析器」的明文引导查询。
      // 官方要求 default-nameserver 必须为 IP（就是干这个用的），
      // 但 nameserver 写主机名时，仍要靠它去解析 cloudflare/google 的域名 ——
      // 那是一次 100% 会发生的明文查询（泄露面①）。改成 IP 即消除。
      "https://1.1.1.1/dns-query",
      "https://8.8.8.8/dns-query",
    ],
    "fallback-filter": { geoip: true },

    "nameserver-policy": {
      "rule-set:RFU-Ads": "rcode://success",
      // 官方示例是单名（rule-set:cn）。逗号多值无依据，拆成两条。
      "rule-set:private": [
        "https://doh.18bit.cn/dns-query",
        "https://dns.alidns.com/dns-query",
      ],
      "rule-set:cn": [
        "https://doh.18bit.cn/dns-query",
        "https://dns.alidns.com/dns-query",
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
      "rule-set:RFU-Ads",
    ],
  };

  // ── 末. 启用 Tailscale 时，把它从所有组的 filter 里排除 ──────────────────
  //
  //  为什么单独处理：本脚本的地区组 filter 是硬编码正则（不像懒人版复用
  //  NOJUNK 作为 exclude-filter），而 `Taiwan` 组的正向词表里有 `Tai`，
  //  会**误命中** `Tailscale` ⇒ 它会被收进测试池、甚至被选成总出口。
  //  这里统一在 `(?i)` 之后插入一条负向断言，不动原有 filter 结构。
  if (ENABLE_TAILSCALE) {
    (config["proxy-groups"] || []).forEach(function (g) {
      if (g && typeof g.filter === "string" && g.filter.indexOf("(?i)") === 0) {
        g.filter = "(?i)(?!.*" + TS_NAME + ")" + g.filter.slice(4);
      }
    });
  }

  return config;
}
