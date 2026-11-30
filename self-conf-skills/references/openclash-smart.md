# OpenClash · Smart 内核 权重（policy-priority）说明

> 本文不是本仓现役交付（本仓现役是 Surge / Egern / mihomo / Stash）。
> 仅供"若要把本仓的分流思路移植到 OpenClash Smart 内核 / smart 内核的 mihomo 客户端"时参考。

> 🧩 **先把机制搞清，再选对形态：**
> - **OpenClash 原生（这是你要的"脚本效果"）**：OpenClash **不执行 JS**；它的"脚本等价物"是**覆写模块 `.conf` 的 `[YAML]` 段**（内置 `YAML.rb` 引擎，支持 `proxy-groups*` + `where/set` **批量改分流组**）。示例 [`openclash/Overwrite-smart.conf.example`](../../openclash/Overwrite-smart.conf.example)：把所有自动组分流组批量改成 `type: smart` + `policy-priority`，效果等同在 mihomo JS 覆写里改 `proxy-groups`，但走 OpenClash 原生引擎。
> - **支持 JS 覆写的非 OpenClash 客户端（Mihomo Party 等）+ smart 内核**：才用 [`openclash/clash-smart.js`](../../openclash/clash-smart.js)（`function main(config)` 写法）。**这不是 OpenClash 的用法。**

## 1. 关键事实：OpenClash 没有 JavaScript 覆写

- OpenClash（OpenWrt LuCI 插件）管理的是 mihomo 内核；它的「覆写」是一个 **INI 风格 `.conf` 文件**（如 `Overwrite-*.conf`），键如 `CORE_TYPE`、`SMART_POLICY_PRIORITY`。
- 需要改写配置结构时才用 `[Overwrite]` 段里的 **Ruby `ruby_map_edit`**（Ruby 语法）。
- **JS 覆写是 Clash Verge Rev / mihomo-party 的机制，OpenClash 不认** —— 别把本仓 `clash/override/*.js` 直接丢给它。

## 2. Smart 内核 + 权重怎么开（都在 `.conf` 里）

OpenClash 选用「Smart 内核」并在覆写 `.conf` 里配：

```ini
[General]
# 原始 mihomo 配置路径
CONFIG_FILE = /etc/openclash/config/your-config.yaml
# 核心类型：Smart（启用了 smart 的 mihomo 内核）或 Meta
CORE_TYPE = Smart
# 启用 Smart 自动切换（OpenClash 自动建 Smart 组）
AUTO_SMART_SWITCH = 1
# 节点权重（policy-priority）：格式 正则:系数，分号分隔多段
SMART_POLICY_PRIORITY = Premium:0.9;SG:1.3;HK:1.5
# 可选：LightGBM 模型 / 训练数据采集
SMART_ENABLE_LGBM = 0
SMART_COLLECT = 1
```

> `SMART_POLICY_PRIORITY` 就是 Surge 的 `policy-priority` 等价物：`正则:系数`，`;` 分隔多段、按顺序首次命中。**但这台内核是 OpenClash/vernesong 自编译版本，不是主线 MetaCubeX/mihomo 官方发行版。**

## 3. ⚠️ 方向与 Surge 相反（最重要）

OpenClash 作者在 issue [#4514](https://github.com/vernesong/OpenClash/issues/4514) 明确：
> `policy-priority : <1 means lower priority, >1 means higher priority`
> 「小于 1 降低权重，大于 1 增加权重」

而 **Surge 是反过来**（`<1` = 提高优先级/更优先）。所以：

- **本仓给 Surge/Egern 的五档系数（0.1/0.15/0.5/2/2 语义）不能照抄到 OpenClash** —— 直接抄会把"优待低倍率"变成"惩罚低倍率"。
- 移植到 OpenClash 时，系数要**按相反方向重写**：低倍率用 `>1`（升权），高倍率用 `<1`（降权）。

## 4. 方向翻转后的模板（示例，系数需真机标定）

可直接取用的示例文件：[`openclash/Overwrite-smart.conf.example`](../../openclash/Overwrite-smart.conf.example)（含以下内容）。

以本仓"低倍率优待 + 高倍率惩罚"的意图，翻到 OpenClash 语义大致是：

```ini
# 低倍率（0.01-0.4 倍）→ 提高优先级（>1）
# 0.5-0.9 倍 → 略提高（>1 小值）
# 高倍率（1.1-10 倍）→ 降低优先级（<1）
SMART_POLICY_PRIORITY = (?<![\d.])0\.0[1-9]:2.0;(?<![\d.])0\.[1-4]:1.5;(?<![\d.])0\.[5-9]:1.1;[xX](1\.[1-9]|[2-9](\.\d+)?|10)(?!\d):0.3;(?<![\d.])(1\.[1-9]|[2-9](\.\d+)?|10)(倍率|倍|x|X):0.3
```

> ⚠️ **系数数值（2.0 / 1.5 / 1.1 / 0.3）是方向正确的示意值，不是标定值。** 不同 OpenClash 内核版本对系数的具体缩放语义可能不同，务必在自己的路由器上实测（观察面板里低倍率节点是否真的被优先、高倍率是否被压后），再微调。**方向（>1 升、<1 降）是确定的；幅度需标定。**

## 5. 与主线 mihomo 的区别（别混）
- **主线 MetaCubeX/mihomo 官方发行版**：没有 `smart`、没有 `policy-priority`（PR #2711 等多份实现长期未合并），只能用 `url-test`+`filter` 分档（本仓 `Low/Auto/High Mult.` 做法）。
- **OpenClash Smart 内核**：自带 smart + `policy-priority`，但方向与 Surge 相反。
- **Stash**：`smart`+`policy-priority` 仅 5.1+ Beta（TestFlight），稳定版 5.0 暂不支持。

## 6. 两份可直接用的 OpenClash 覆写模块（按需选）

- **轻量版** [`openclash/Overwrite-smart.conf.example`](../../openclash/Overwrite-smart.conf.example)：只 `proxy-groups*` 把「已有自动组」改成 `type: smart`+权重；**规则集 / 规则 / 应用组保持订阅原样**，不新增不覆盖。
- **分流版整份覆盖** [`openclash/Overwrite-routing-smart.conf.example`](../../openclash/Overwrite-routing-smart.conf.example)：用 `!` 强制替换 `proxy-groups`(22 组) / `rule-providers`(24 份) / `rules`(26 条) / `dns`，等于把 `clash-routing.js` 的整份分流结构搬进 OpenClash，且 Smart 与 6 个地区组 = **真 smart + policy-priority 权重**。这才是「规则集分流组全都一并覆盖，且 smart 带权重」。

> ⚠️ `!`（强制覆盖）会**丢弃订阅/OpenClash 自带同名结构**，只保留其节点（`include-all: true`）。部署前先备份 `config/`，并在路由器上验证 `proxy-groups/rule-providers/rules/dns` 是否符合预期。

## 7. 参考
- OpenClash issue #4514（方向澄清，作者亲述）：https://github.com/vernesong/OpenClash/issues/4514
- OpenClash 覆写 `.conf` 实例（含 `CORE_TYPE=Smart` / `SMART_POLICY_PRIORITY`）：Giveupmoon/OpenClash_Overwrite
