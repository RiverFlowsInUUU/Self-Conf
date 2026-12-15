#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Stash 覆写：结构、引用与正则判别力。

为什么要有这一项
    本仓的 Stash 覆写（`stash/override/*.stoverride`）是 `clash/override/clash-*.js`
    的**派生物** —— 同一套组名 / 规则次序 / 防泄露底线，只是换了客户端。
    派生关系天生会漂移：改了 JS 却忘了改 stoverride，两边就悄悄分叉，
    而 Stash 加载失败**不报错**（组空着、规则不生效，面板上只是「看起来少了东西」）。

    本仓已有过一次同类教训：`clash-routing.js` 的头注数字长期与实际输出不符，
    直到人工核对才发现。派生文件的漂移同理，必须落成判据。

判据（六条）
    ① YAML 语法可解析 —— 解析不了 Stash 直接拒绝加载
    ② 数组键必须带 `#!replace`
       ⚠️ 这是 Stash 覆写**最容易踩**的一条：官方〈覆写配置（Override）〉规定
         数组类型默认是「把覆写数组**插入到原数组前面**」，不是替换。
         不写 `#!replace` ⇒ 订阅自带的 proxy-groups / rules 残留在前面，
         而规则自上而下首次命中即生效 ⇒ 全部改动被静默架空。
    ③ filter 正则可编译（编译不了 = 配置缺陷，判负而不是放过）
    ④ 组名唯一 + 组间引用可解析（悬空引用 ⇒ 组为空）
    ⑤ 规则引用的规则集 / 出口组都存在；末条为 MATCH
    ⑥ 规则集无孤儿；behavior/format ∈ Stash 官方支持的组合

    另外断言规模：分流版 25 组 / 24 集 / 26 条（= 静态模板 `routing.yaml` 的形态，
    **不是**覆写脚本的 22 组 —— 差的 3 个是倍率子组，脚本做不到分档）。
    2026-11-22：随 AWAvenue 移除，规则集 25→24、规则 27→26（懒人版 10→9 / 13→12）。

退出码：0 = 通过 · 1 = 判负 · 2 = 环境/参数问题（文件缺失 / 解析失败）
用法：
    python self-conf-skills/gates/check_stash_override.py [仓库根]
"""
import io
import os
import re
import sys

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

try:
    import yaml
except ImportError:
    print("需要 PyYAML：<venv>/Scripts/python -m pip install pyyaml", file=sys.stderr)
    sys.exit(2)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))

# ⚠️ Stash 官方〈规则集合〉的 behavior × format 组合。
#    2026-12-05 复核：rule-set 页明确「Stash 也支持使用 MRS 格式的规则集，目前支持
#    behavior 为 domain 和 ipcidr」—— 上一版记成「官方只写 yaml/text」是漏读该段落。
#    故本仓只用这两者 —— 任何 Stash 版本都能加载。
OK_BEHAVIOR_FORMAT = {
    ("domain", "yaml"), ("domain", "text"), ("domain", "mrs"),
    ("ipcidr", "yaml"), ("ipcidr", "text"), ("ipcidr", "mrs"),
    ("classical", "yaml"), ("classical", "text"),
}

BUILTIN_POLICIES = {"DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"}

# 文件 → 期望规模。
# ⚠️ 分流版是 **22 组**（clash 侧是 25 组）—— Stash 5.1 起原生支持 `type: smart`，
#    倍率偏好改由 `policy-priority` 承担，故不再有 Low Mult./Auto/High Mult. 三个
#    档位组；mihomo 主线没有 smart，clash 侧仍用「fallback + 三档」表达同一意图
#    （四侧闸门 F2 的 SMART_REPR 映射承认这一表示层差异）。
# 数组段里**必须前置插入**的键（唯一例外）：覆写用它「追加自有节点」。
# 与其余数组相反 —— 其余数组是要替换订阅内容，这一项是要与订阅内容并存。
# 出处：官方〈覆写配置〉合并规则（数组默认插入到原数组前面 / `#!append` 追加到后面）。
APPEND_ONLY_ARRAYS = {"proxies"}

FILES = {
    "stash/override/stash-routing.stoverride": (24, 25, 29),
    "stash/override/stash-lazy.stoverride": (3, 10, 13),
}


def has_replace(raw, key):
    """该顶层数组键是否标注了 `#!replace`。"""
    return bool(re.search(r"^%s:\s*#!replace" % re.escape(key), raw, re.M))


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else ROOT
    if not os.path.isdir(os.path.join(root, "stash", "override")):
        print("❌ 不在仓库根（找不到 stash/override/）—— 环境不达标")
        return 2

    ok, bad = [], []

    for rel, (want_g, want_p, want_r) in sorted(FILES.items()):
        p = os.path.join(root, rel)
        if not os.path.isfile(p):
            bad.append("%s 不存在" % rel)
            continue
        raw = io.open(p, encoding="utf-8").read()

        # ① YAML 语法
        try:
            d = yaml.safe_load(raw) or {}
        except Exception as e:                                       # noqa: BLE001
            bad.append("%s YAML 解析失败：%s" % (rel, str(e)[:100]))
            continue
        ok.append("%s YAML 可解析" % rel)

        # ② 数组键的修饰符与它的意图必须一致
        for key in [k for k, v in d.items() if isinstance(v, list)]:
            if key in APPEND_ONLY_ARRAYS:
                # 反向断言：这一项**必须**前置插入，写了 #!replace 就断网
                if has_replace(raw, key):
                    bad.append("%s 的 `%s` 写了 `#!replace` —— 它是「追加自有节点」，"
                               "一旦 replace 会把订阅节点整段清空（只剩自有节点，直接断网）。"
                               "去掉修饰符即恢复前置插入" % (rel, key))
                else:
                    ok.append("%s `%s` 前置插入（与订阅节点并存）" % (rel, key))
            elif has_replace(raw, key):
                ok.append("%s `%s: #!replace`" % (rel, key))
            else:
                bad.append("%s 的 `%s` 没写 `#!replace` —— Stash 覆写对数组默认是"
                           "**前置插入**，订阅自带的同名字段会残留在前面，"
                           "改动会被静默架空（官方〈覆写配置〉语法参考）" % (rel, key))

        groups = d.get("proxy-groups") or []
        rp = d.get("rule-providers") or {}
        rules = d.get("rules") or []

        # ③ filter 可编译
        for g in groups:
            flt = g.get("filter")
            if not flt:
                continue
            try:
                re.compile(flt)
            except re.error as e:
                bad.append("%s 组 `%s` 的 filter 无法编译：%s"
                           % (rel, g.get("name"), str(e)[:80]))
        ok.append("%s filter 正则全部可编译（%d 条）"
                  % (rel, sum(1 for g in groups if g.get("filter"))))

        # ③b policy-priority 的每段「正则:权重」可编译、权重可解析
        #     （Stash 5.1 新增；写错不会报错，只会静默失效 —— 与 filter 同理必须机器守）
        prio_n = 0
        for g in groups:
            pp = g.get("policy-priority")
            if not pp:
                continue
            prio_n += 1
            for seg in [x for x in str(pp).split(";") if x.strip()]:
                rx, sep, w = seg.rpartition(":")
                if not sep:
                    bad.append("%s 组 `%s` 的 policy-priority 段缺 ':'：%r"
                               % (rel, g.get("name"), seg[:40]))
                    continue
                try:
                    re.compile(rx)
                except re.error as e:
                    bad.append("%s 组 `%s` 的 policy-priority 正则无法编译：%s"
                               % (rel, g.get("name"), str(e)[:60]))
                try:
                    float(w)
                except ValueError:
                    bad.append("%s 组 `%s` 的 policy-priority 权重不是数字：%r"
                               % (rel, g.get("name"), w))
        if prio_n:
            ok.append("%s policy-priority 全部可解析（%d 组）" % (rel, prio_n))

        # ④ 组名唯一 + 引用可解析
        names = [g.get("name") for g in groups]
        dup = sorted(n for n in set(names) if names.count(n) > 1)
        if dup:
            bad.append("%s 组名重复：%s" % (rel, dup))
        else:
            ok.append("%s 组名唯一（%d 组）" % (rel, len(names)))
        nameset = set(names)
        dangling = ["%s→%s" % (g.get("name"), m) for g in groups
                    for m in (g.get("proxies") or [])
                    if m not in nameset and m not in BUILTIN_POLICIES]
        if dangling:
            bad.append("%s 组间引用悬空：%s" % (rel, dangling))
        else:
            ok.append("%s 组间引用全部可解析" % rel)

        # ④b 自有节点 schema：tailscale 与 mihomo「同名不同集」——
        #     Stash 官方〈协议类型 · Tailscale〉只有 auth-key / hostname /
        #     control-url / exit-node / auto-route-disabled / direct-peer-udp；
        #     mihomo 的 state-dir / accept-routes / ephemeral /
        #     exit-node-allow-lan-access 在 Stash **不存在**，而从 mihomo 抄过来
        #     YAML 照样解析 ⇒ 静默丢字段不报错（2026-12-06 记录，见 stash.md §3.4）。
        STASH_TS_KEYS = {"name", "type", "auth-key", "hostname", "control-url",
                         "exit-node", "auto-route-disabled", "direct-peer-udp"}
        for px in (d.get("proxies") or []):
            if not isinstance(px, dict) or px.get("type") != "tailscale":
                continue
            extra = sorted(set(px.keys()) - STASH_TS_KEYS)
            if extra:
                bad.append("%s tailscale 节点 `%s` 含键 %s —— 不是 Stash 的 Tailscale 字段"
                           "（与 mihomo 同名不同集，抄 mihomo 的会被静默丢弃）"
                           % (rel, px.get("name"), extra))
            else:
                ok.append("%s tailscale 节点 `%s` 字段 ⊆ Stash 官方 schema"
                          % (rel, px.get("name")))

        # ⑤ 规则引用 + 末条 MATCH
        bad_set, bad_out = [], []
        for r in rules:
            parts = [x.strip() for x in r.split(",")]
            if parts[0] == "RULE-SET" and parts[1] not in rp:
                bad_set.append(parts[1])
            pol = parts[-1]
            if pol == "no-resolve" and len(parts) >= 2:
                pol = parts[-2]
            if pol not in nameset and pol not in BUILTIN_POLICIES:
                bad_out.append("%s→%s" % (r[:40], pol))
        if bad_set:
            bad.append("%s 规则引用了不存在的规则集：%s" % (rel, sorted(set(bad_set))))
        else:
            ok.append("%s 规则引用的规则集都存在（%d 条规则）" % (rel, len(rules)))
        if bad_out:
            bad.append("%s 规则的出口策略不存在：%s" % (rel, bad_out))
        else:
            ok.append("%s 规则出口策略都可解析" % rel)
        if rules and rules[-1].startswith("MATCH,"):
            ok.append("%s 末条为 %s" % (rel, rules[-1]))
        else:
            bad.append("%s 末条不是 MATCH（未匹配流量会无出口）：%s"
                       % (rel, rules[-1] if rules else "（空）"))

        # ⑥ 规则集：无孤儿 + behavior/format 合法
        used = {r.split(",")[1].strip() for r in rules if r.startswith("RULE-SET")}
        orphan = sorted(set(rp) - used)
        if orphan:
            bad.append("%s 有未被任何规则引用的规则集：%s" % (rel, orphan))
        else:
            ok.append("%s 规则集无孤儿（%d 份）" % (rel, len(rp)))
        badbf = ["%s=%s/%s" % (k, v.get("behavior"), v.get("format"))
                 for k, v in rp.items()
                 if (v.get("behavior"), v.get("format")) not in OK_BEHAVIOR_FORMAT]
        if badbf:
            bad.append("%s 规则集的 behavior/format 不在 Stash 支持集内：%s"
                       % (rel, badbf))
        else:
            ok.append("%s behavior/format 全部合法" % rel)

        # ⑦ 规模（对齐静态模板形态）
        got = (len(groups), len(rp), len(rules))
        if got == (want_g, want_p, want_r):
            ok.append("%s 规模 %d 组 / %d 集 / %d 条"
                      % ((rel,) + got))
        else:
            bad.append("%s 规模 %d 组 / %d 集 / %d 条，应为 %d / %d / %d"
                       % ((rel,) + got + (want_g, want_p, want_r)))

    print("Stash 覆写结构检查（stash/override/*.stoverride）")
    print("-" * 78)
    for m in ok:
        print("  ✅ %s" % m)
    for m in bad:
        print("  ❌ %s" % m)
    print("-" * 78)
    if bad:
        print("判负 %d 处" % len(bad))
        return 1
    print("通过 %d 项 —— 覆写结构、引用与正则均正常" % len(ok))
    return 0


if __name__ == "__main__":
    sys.exit(main())
