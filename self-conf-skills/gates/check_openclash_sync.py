#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""闸门：OpenClash 专用 YAML 与 mihomo 分流/懒人 profile 的同步。

为什么需要
──────────
`openclash/routing.yaml`、`openclash/lazy.yaml` 是 mihomo 各版 profile 的
OpenClash 版：**其余一致，只把自动组换成真 `smart` + `policy-priority`**。
改了 mihomo profile（规则集 / 规则 / DNS / provider）却忘了同步 OpenClash，
两份会悄悄漂移。本闸门机器守这条。

判据（每对 openclash 文件 ↔ clash/profiles 文件）
────────────────────────────────────────────────
O1  两文件都能解析为 YAML。
O2  `rule-providers` 完全相同（键 + 每项内容）。
O3  `rules` 完全相同。
O4  `dns` 完全相同。
O5  `proxy-providers` 完全相同（Airport 占位订阅）。
O6  `ipv6` 相同。
O7  `proxy-groups` 组名序列 = mihomo 组名去掉 {Low Mult., Auto, High Mult.}。
O8  每个 OpenClash 组：type=smart 的必须带非空 `policy-priority`，且其 mihomo
    对应组 type ∈ {url-test, fallback, smart}；type=select 的其 mihomo 对应
    组 type=select 且 `proxies` 相同。
O9  OpenClash 里不得残留 url-test / fallback 组（自动组必须都已改成 smart）。
O10 有名 filter 的组两侧取值相同；exclude-filter 允许 OpenClash 在 mihomo 基础上**追加**
    信息行排除（mihomo 的每一项都必须仍被 OpenClash 包含，防误删）。

退出码：0 = 同步 · 1 = 漂移 · 2 = 前置不达标（文件缺失/解析失败）
用法：python self-conf-skills/gates/check_openclash_sync.py [仓库根]
"""
import os
import sys

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

import yaml

DBL = {"Low Mult.", "Auto", "High Mult."}
PAIRS = [
    ("openclash/routing.yaml", "clash/profiles/routing.yaml"),
    ("openclash/routing.min.yaml", "clash/profiles/routing.yaml"),
    ("openclash/lazy.yaml", "clash/profiles/lazy.yaml"),
    ("openclash/lazy.min.yaml", "clash/profiles/lazy.yaml"),
]


def _load(root, rel):
    p = os.path.join(root, rel)
    if not os.path.isfile(p):
        raise FileNotFoundError(p)
    with open(p, encoding="utf-8") as f:
        return yaml.safe_load(f)


def _groups(doc):
    """返回有序 [(name, group_dict)]。"""
    return [(g.get("name"), g) for g in (doc.get("proxy-groups") or [])]


def check_pair(root, oc_rel, mih_rel, bad):
    oc = _load(root, oc_rel)
    mih = _load(root, mih_rel)
    tag = oc_rel.replace("openclash/", "")

    for key in ("rule-providers", "rules", "dns", "proxy-providers"):
        if oc.get(key) != mih.get(key):
            bad.append("O2/3/4/5 %s：`%s` 与 %s 不一致" % (tag, key, mih_rel))
    if oc.get("ipv6") != mih.get("ipv6"):
        bad.append("O6 %s：`ipv6` 不一致（%r vs %r）" % (tag, oc.get("ipv6"), mih.get("ipv6")))

    ocg = _groups(oc)
    mihg = dict(_groups(mih))
    mih_names = [n for n, _ in _groups(mih) if n not in DBL]
    oc_names = [n for n, _ in ocg]
    if oc_names != mih_names:
        bad.append("O7 %s：组名序列不符\n    OC=%r\n    期望=%r" % (tag, oc_names, mih_names))

    for name, g in ocg:
        t = g.get("type")
        mg = mihg.get(name)
        if mg is None:
            continue
        if t in ("url-test", "fallback"):
            bad.append("O9 %s：组 `%s` 仍是 %s（应改成 smart）" % (tag, name, t))
        if t == "smart":
            if not (g.get("policy-priority") or "").strip():
                bad.append("O8 %s：smart 组 `%s` 缺 policy-priority" % (tag, name))
            if mg.get("type") not in ("url-test", "fallback", "smart"):
                bad.append("O8 %s：`%s` 在 mihomo 是 %r（非自动组），OC 却是 smart"
                           % (tag, name, mg.get("type")))
        elif t == "select":
            if mg.get("type") != "select" or g.get("proxies") != mg.get("proxies"):
                bad.append("O8 %s：select 组 `%s` 与 mihomo 不一致" % (tag, name))
        # filter 必须逐字相同
        if (g.get("filter") or None) != (mg.get("filter") or None):
            bad.append("O10 %s：组 `%s` 的 filter 不一致" % (tag, name))
        # exclude-filter：mihomo 的每一项都必须仍被 OpenClash 包含（允许追加信息行排除）
        m_terms = [t for t in (mg.get("exclude-filter") or "").split("|") if t]
        o_terms = (g.get("exclude-filter") or "").split("|")
        miss = [t for t in m_terms if t not in o_terms]
        if miss:
            bad.append("O10 %s：组 `%s` exclude-filter 少了 mihomo 的 %r" % (tag, name, miss))


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    root = os.path.abspath(root)

    bad = []
    try:
        for oc_rel, mih_rel in PAIRS:
            check_pair(root, oc_rel, mih_rel, bad)
    except FileNotFoundError as e:
        print("❌ 前置不达标：缺文件 %s" % e)
        return 2
    except yaml.YAMLError as e:
        print("❌ 前置不达标：YAML 解析失败 —— %s" % e)
        return 2

    if bad:
        for b in bad:
            print("❌ " + b)
        print("\n共 %d 条不成立（OpenClash YAML 与 mihomo profile 漂移）" % len(bad))
        print("修法：openclash/*.yaml 是 mihomo profile 的派生；改了 mihomo 后重生成 OC 版。")
        return 1
    print("✅ O1–O10 全部成立 —— OpenClash YAML 与 mihomo 分流/懒人 profile 同步"
          "（规则集/规则/DNS/provider 一致，自动组=smart+policy-priority）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
