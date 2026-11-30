// ============================================================================
//  clash-smart 覆写脚本 — 把「自动类」分流组升级为 smart + 节点权重
// ============================================================================
//
//  这跟本仓 clash/override/clash-lazy.js、clash-routing.js 是**同一种机制**：
//  一个 `function main(config)` 的 mihomo JS 覆写脚本，客户端（Mihomo Party /
//  Mihomo Purity / 支持 JS 覆写的客户端）载入后，直接改写 config。
//
//  作用
//    把 config["proxy-groups"] 里所有自动类组（url-test / fallback / smart）
//    统一改成 `type: smart`，并挂上 `policy-priority`（低倍率优待 / 高倍率惩罚）。
//    select 组（手动选择）与内置策略不动。
//    providers / rules / dns 全部**原样保留**，所以它可叠加在任意订阅（或
//    clash-lazy.js / clash-routing.js 之后）之上，只做“把自动组变 smart 带权重”这件事。
//
//  ⚠️ 前提（关键）
//    1) 客户端必须支持 JS 覆写；**OpenClash 的 LuCI 界面本身不跑 JS**（它用 .conf + Ruby 覆写）。
//       本脚本用于“能跑 JS 覆写、且内核支持 smart”的客户端（如把 smart 内核塞进
//       Mihomo Party 等，或用打了 smart 补丁的 mihomo）。
//    2) 内核必须支持 `type: smart`（主线 MetaCubeX/mihomo 官方版**没有** smart；
//       OpenClash/vernesong 的 Smart 内核才有）。否则本脚本产出的配置会被内核判为未知组类型。
//
//  ⚠️ 权重方向（OpenClash Smart 内核）
//    OpenClash 内核里 `policy-priority` 的语义与 Surge **相反**：
//      >1 = 提高优先级，<1 = 降低优先级（Surge 是 <1 提高、>1 降低）。
//    故本脚本系数按 OpenClash 方向写：低倍率 >1 升权、高倍率 <1 降权。
//    若你的内核是“Surge 同向”语义，请把 PRIORITY 里的系数整体取反再用。
//    系数幅度是示意值，需真机标定（不同内核版本缩放可能不同）。
//
//  用法
//    把本文件放到可访问 URL（或本地导入），在客户端「覆写」中导入并绑到订阅。
// ============================================================================

function main(config) {
  if (!Array.isArray(config["proxy-groups"])) return config;

  // 五档权重 —— 按 OpenClash Smart 内核方向（>1 升权、<1 降权）：
  //   0.01-0.09 倍 → 2.0（强升权）
  //   0.10-0.40 倍 → 1.5
  //   0.50-0.90 倍 → 1.1
  //   1.1-10 倍    → 0.3（降权/惩罚）
  //   （X 前缀 / 中文后缀两种高倍率写法都覆盖）
  // 若内核是 Surge 同向语义，把这些系数整体取反。
  var PRIORITY =
    "(?<![\\d.])0\\.0[1-9]:2.0;" +
    "(?<![\\d.])0\\.[1-4]:1.5;" +
    "(?<![\\d.])0\\.[5-9]:1.1;" +
    "[xX](1\\.[1-9]|[2-9](\\.\\d+)?|10)(?!\\d):0.3;" +
    "(?<![\\d.])(1\\.[1-9]|[2-9](\\.\\d+)?|10)(倍率|倍|x|X):0.3";

  config["proxy-groups"] = config["proxy-groups"].map(function (g) {
    if (!g || typeof g !== "object") return g;
    if (g.type === "url-test" || g.type === "fallback" || g.type === "smart") {
      g.type = "smart";
      g["policy-priority"] = PRIORITY;
      // smart 组不需要这些测速/切换参数，删掉更干净（保留也无害）
      delete g.interval;
      delete g.tolerance;
      delete g.timeout;
      delete g.lazy;
      delete g.url;
      delete g["expected-status"];
    }
    return g;
  });

  return config;
}
