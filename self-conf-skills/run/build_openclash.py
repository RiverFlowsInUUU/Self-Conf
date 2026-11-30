#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 clash/profiles/{lazy,routing}.yaml 生成 OpenClash 专用 YAML。

输出两份（每产品线）：
  · openclash/{fam}.yaml      带注释（人看）
  · openclash/{fam}.min.yaml  无注释（喂 OpenClash）
OpenClash 归属 mihomo 一派（同一套结构/规则集/规则/DNS/provider），**唯一差异**：
自动组（url-test/fallback/smart）换成 `type: smart` + `policy-priority`，并去掉
`Low/Auto/High Mult.` 三档；人看版/精简版**都不进 Release**。

权重方向：OpenClash Smart 内核 `policy-priority` 与 Surge 相反（>1 升权、<1 降权），
故低倍率 >1、高倍率 <1。且**不使用 lookbehind/lookahead**，任何正则引擎都能匹配。

用法：
  python self-conf-skills/run/build_openclash.py            # 写 .yaml + .min.yaml
  python self-conf-skills/run/build_openclash.py --check    # 只校验（不一致 exit 1）
"""
import io
import os
import sys

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

import yaml

DBL = {"Low Mult.", "Auto", "High Mult."}
# 信息行节点排除（剩余流量/到期/官网 等），与 mihomo 懒人版 exclude-filter 同口径
JUNK = "剩余|流量|到期|过期|官网|订阅|重置|续费|Traffic|Expire|GB"

# 无环视（lookaround-free）五档；OpenClash 方向：低倍率 >1 升权、高倍率 <1 降权
PP = ("(?:^|[^0-9.])0\\.0[1-9]:2.0;"
      "(?:^|[^0-9.])0\\.[1-4]:1.5;"
      "(?:^|[^0-9.])0\\.[5-9]:1.1;"
      "[xX](1\\.[1-9]|[2-9](\\.\\d+)?|10)(?:[^0-9]|$):0.3;"
      "(?:^|[^0-9.])(1\\.[1-9]|[2-9](\\.\\d+)?|10)(倍率|倍|x|X):0.3")

HEADER = """# ============================================================================
#  OpenClash 专用 · {fam} 版（真 smart + 权重）—— 由 run/build_openclash.py 生成，勿手改
# ============================================================================
#  本文件 = clash/profiles/{fam}.yaml 的 OpenClash 版：结构/规则集/规则/DNS/provider 与
#  mihomo 一致（OpenClash 即 mihomo 一派），仅把自动组换成 type: smart + policy-priority，
#  删除 Low/Auto/High Mult.，并给「全节点池」自动组(Smart/Proxy)加信息行 exclude-filter。
#  ⚠️ 导入前改 proxy-providers.Airport.url 为你的订阅；OpenClash 内核选 Smart。
#  ⚠️ policy-priority 方向与 Surge 相反（>1 升权、<1 降权）；系数为示意值，需真机标定。
#  ⚠️ 已刻意不用 lookbehind/lookahead —— 任何正则引擎都能正确匹配。
# ============================================================================
"""


def transform(src_path):
    with io.open(src_path, encoding="utf-8") as f:
        d = yaml.safe_load(f)
    groups = d.get("proxy-groups") or []
    new = []
    for g in groups:
        nm = g.get("name")
        if nm in DBL:
            continue
        t = g.get("type")
        if t in ("url-test", "fallback", "smart"):
            ng = {"name": nm, "type": "smart", "include-all": True}
            flt = g.get("filter")
            if flt is not None:
                ng["filter"] = flt
            exc = g.get("exclude-filter")
            # 全节点池自动组（无 filter，如 routing 的 Smart）：补信息行排除
            if flt is None:
                exc = JUNK if not exc else (exc + "|" + JUNK)
            if exc:
                ng["exclude-filter"] = exc
            ng["policy-priority"] = PP
            if g.get("icon"):
                ng["icon"] = g["icon"]
            new.append(ng)
        else:
            new.append(g)
    d["proxy-groups"] = new
    return d


def render(doc, fam, comments=True):
    body = yaml.safe_dump(doc, sort_keys=False, allow_unicode=True,
                          default_flow_style=False, width=4096)
    if comments:
        return HEADER.format(fam=fam) + "\n" + body
    return body


def _targets(root, fam):
    src = os.path.join(root, "clash", "profiles", fam + ".yaml")
    doc = transform(src)
    return doc, [
        (os.path.join(root, "openclash", fam + ".yaml"), render(doc, fam, True)),
        (os.path.join(root, "openclash", fam + ".min.yaml"), render(doc, fam, False)),
    ]


def main():
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    check = len(sys.argv) > 1 and sys.argv[1] == "--check"

    if check:
        bad = []
        for fam in ("lazy", "routing"):
            _, outs = _targets(root, fam)
            for path, want in outs:
                have = io.open(path, encoding="utf-8").read() if os.path.isfile(path) else ""
                if have != want:
                    bad.append(os.path.relpath(path, root))
        if bad:
            print("❌ 与现生成结果不一致：%s（重跑 build_openclash.py）" % "、".join(bad))
            return 1
        print("✅ openclash/*.yaml 与 *.min.yaml 均与现生成结果一致")
        return 0

    os.makedirs(os.path.join(root, "openclash"), exist_ok=True)
    for fam in ("lazy", "routing"):
        doc, outs = _targets(root, fam)
        for path, text in outs:
            io.open(path, "w", encoding="utf-8", newline="\n").write(text)
        print("✅ openclash/%s.yaml + %s.min.yaml（%d 组）" % (fam, fam, len(doc["proxy-groups"])))
    return 0


if __name__ == "__main__":
    sys.exit(main())
