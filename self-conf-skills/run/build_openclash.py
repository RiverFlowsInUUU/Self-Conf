#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 clash/profiles/{lazy,routing}.yaml 生成 OpenClash 专用 YAML（openclash/{lazy,routing}.yaml）。

为什么需要
──────────
OpenClash 用的是带 smart 的 mihomo 内核；其分流/懒人结构与 mihomo profile 一致，
**唯一差异**：自动组（url-test/fallback/smart）换成 `type: smart` + `policy-priority`，
并去掉 `Low Mult./Auto/High Mult.` 三档。此前两份 openclash/*.yaml 是手工造的，
改了 mihomo profile 只能手改重造 —— 本脚本把它变成确定性生成，避免漂移。

权重方向
────────
OpenClash Smart 内核的 `policy-priority` 语义与 Surge **相反**：>1 升权、<1 降权。
故低倍率用 >1、高倍率用 <1（见 PP）。且 **不使用 lookbehind/lookahead**，任何正则引擎
（regexp2 或 RE2）都能正确匹配（等价性已对拍验证）。

用法：python self-conf-skills/run/build_openclash.py [--check]
  --check  只校验 openclash/*.yaml 是否与「现生成结果」一致，不一致 exit 1（不写盘）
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
#  mihomo 一致，仅把自动组换成 type: smart + policy-priority，并删除 Low/Auto/High Mult.。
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
            for k in ("filter", "exclude-filter"):
                if k in g:
                    ng[k] = g[k]
            ng["policy-priority"] = PP
            if g.get("icon"):
                ng["icon"] = g["icon"]
            new.append(ng)
        else:
            new.append(g)
    d["proxy-groups"] = new
    return d


def render(doc, fam):
    body = yaml.safe_dump(doc, sort_keys=False, allow_unicode=True,
                          default_flow_style=False, width=4096)
    return HEADER.format(fam=fam) + "\n" + body


def main():
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if len(sys.argv) > 1 and sys.argv[1] == "--check":
        bad = []
        for fam in ("lazy", "routing"):
            want = render(transform(os.path.join(root, "clash", "profiles", fam + ".yaml")), fam)
            dst = os.path.join(root, "openclash", fam + ".yaml")
            have = io.open(dst, encoding="utf-8").read() if os.path.isfile(dst) else ""
            if have != want:
                bad.append(fam)
        if bad:
            print("❌ openclash 与现生成结果不一致：%s（重跑 build_openclash.py）" % "、".join(bad))
            return 1
        print("✅ openclash/*.yaml 与现生成结果一致")
        return 0

    os.makedirs(os.path.join(root, "openclash"), exist_ok=True)
    for fam in ("lazy", "routing"):
        doc = transform(os.path.join(root, "clash", "profiles", fam + ".yaml"))
        dst = os.path.join(root, "openclash", fam + ".yaml")
        io.open(dst, "w", encoding="utf-8", newline="\n").write(render(doc, fam))
        print("✅ 写入 openclash/%s.yaml（%d 组）" % (fam, len(doc["proxy-groups"])))
    return 0


if __name__ == "__main__":
    sys.exit(main())
