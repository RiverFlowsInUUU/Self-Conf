#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""闸门：`policy-priority` / `priorities` 权重的存在性与一致性（**支持有序多档**）。

背景
────
「凡 smart 组都必须带低倍率权重、且各 smart 组同值同序」这条不变量，此前只靠散文约束，
2026-10-07 起由本脚本守护。2026-11-30 起权重从「单档 0.15」升级为**有序多档分号串**
（例：`r1:0.1;r2:0.15;r3:0.5;r4:2;r5:2`），故把判据从"单 regex:coeff"改为**有序 (regex,coeff) 序列**比较。

断言（分流版两内核）
──────────────────
S1  Surge `smart` 组的 `policy-priority` 可解析为有序 [(regex,coeff)...]。
S2  Egern `smart` 组的 `priorities` 可解析为有序 [(regex,coeff)...]。
S3  同一内核内，全部 smart 组的**有序序列**必须一致（正则归一后）。
S4  同一内核内，全部 smart 组的**系数序列**必须一致。
S5  跨内核：Surge 序列 == Egern 序列（正则归一后，含顺序）。
S6  跨内核：系数序列一致（S5 已隐含，独立再报以定位）。
S7  组名集合跨内核一致（漏一组 = 该组静默失去权重）。

语义约定：Surge `r1:0.1;r2:0.15;...` 与 Egern `priorities: {r1:0.1, r2:0.15, ...}` 均为
**按声明顺序、首次命中生效**，故顺序必须逐位相同。

⚠️ 懒人版**不在判据范围内**：其 `Proxy`（smart）刻意不带权重（单一总出口无低倍率口径）。

退出码：0 = 全部成立 · 1 = 有断言不成立 · 2 = 前置环境不达标（文件缺失/解析失败）
用法：python self-conf-skills/gates/check_priority_weight.py [仓库根]
"""
import os
import re
import sys

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (ValueError, OSError):
        pass

import yaml  # CI 已装（ci.yml: pip install pyyaml）

SURGE_PRIO_RE = re.compile(r'policy-priority="([^"]*)"')


def _split_spec(spec):
    """把 `r1:0.1;r2:0.15;...` 切成有序 [(regex, coeff)]；从每段**最后一个**冒号切（正则可能含裸冒号）。"""
    out = []
    for seg in spec.split(";"):
        seg = seg.strip()
        if not seg:
            continue
        regex, sep, coeff = seg.rpartition(":")
        if not sep:
            raise ValueError("段缺少 ':' 分隔：%r" % seg)
        out.append((regex.strip(), coeff.strip()))
    return out


def parse_surge(path):
    """返回 {组名: [(regex, coeff)] 或 None}，只收录 `smart` 类型的组。"""
    groups = {}
    in_pg = False
    with open(path, encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if s.startswith("["):
                in_pg = s == "[Proxy Group]"
                continue
            if not in_pg or not s or s.startswith("#") or " = " not in s:
                continue
            name, rest = s.split(" = ", 1)
            if not rest.strip().startswith("smart,"):
                continue
            m = SURGE_PRIO_RE.search(rest)
            if not m:
                groups[name.strip()] = None
                continue
            groups[name.strip()] = _split_spec(m.group(1))
    return groups


def parse_egern(path):
    """返回 {组名: [(regex, coeff)] 或 None}，只收录 `smart` 类型的组。"""
    groups = {}
    with open(path, encoding="utf-8") as f:
        doc = yaml.safe_load(f)
    for item in doc.get("policy_groups", []) or []:
        if not isinstance(item, dict) or "smart" not in item:
            continue
        g = item["smart"] or {}
        name = g.get("name")
        pr = g.get("priorities")
        if not isinstance(pr, dict) or not pr:
            groups[name] = None
            continue
        # dict 保序（PyYAML 3.7+ 保留文档顺序）⇒ 有序 [(regex, coeff_str)]
        groups[name] = [(k, _coeff_str(v)) for k, v in pr.items()]
    return groups


def _coeff_str(v):
    if isinstance(v, bool):
        return str(v).lower()
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def norm_regex(rx):
    """Surge 双引号串与 YAML 标量的反斜杠转义层数不同（`\\.` vs `\\\\.`），归一后比对。"""
    return rx.replace("\\\\", "\\")


def _norm_seq(seq):
    """归一化有序序列：[(norm_regex, coeff_str)]。"""
    return [(norm_regex(r), c) for r, c in seq]


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    root = os.path.abspath(root)

    surge_path = os.path.join(root, "surge", "profiles", "routing.conf")
    egern_path = os.path.join(root, "egern", "profiles", "routing.yaml")

    for p in (surge_path, egern_path):
        if not os.path.exists(p):
            print(f"❌ 前置不达标：{p} 不存在")
            return 2

    try:
        surge = parse_surge(surge_path)
        egern = parse_egern(egern_path)
    except Exception as exc:  # noqa: BLE001
        print(f"❌ 前置不达标：解析失败 —— {exc}")
        return 2

    if not surge or not egern:
        print("❌ 前置不达标：任一侧 smart 组集合为空（解析口径可能已过时）")
        return 2

    bad = []

    # S1 / S2：存在性
    for name, val in sorted(surge.items()):
        if val is None:
            bad.append(f"S1 Surge `{name}` 是 smart 组但**未写** policy-priority")
    for name, val in sorted(egern.items()):
        if val is None:
            bad.append(f"S2 Egern `{name}` 是 smart 组但**未写** priorities")

    have_s = {n: _norm_seq(v) for n, v in surge.items() if v}
    have_e = {n: _norm_seq(v) for n, v in egern.items() if v}

    # S3 / S4：同内核内有序序列（正则序列 / 系数序列）一致
    for tag, have, side, idx, label in (
        ("S3", have_s, "Surge", 0, "正则序列"),
        ("S4", have_s, "Surge", 1, "系数序列"),
        ("S3", have_e, "Egern", 0, "正则序列"),
        ("S4", have_e, "Egern", 1, "系数序列"),
    ):
        vals = {tuple(x[idx] for x in v) for v in have.values()}
        if len(vals) > 1:
            bad.append(f"{tag} {side} 各 smart 组的{label}不一致：{sorted(vals)}")

    # S5 / S6：跨内核（含顺序）
    if have_s and have_e:
        sseq = {tuple(v) for v in have_s.values()}
        eseq = {tuple(v) for v in have_e.values()}
        if sseq != eseq:
            bad.append(f"S5 跨内核有序序列不一致：Surge={sorted(sseq)} Egern={sorted(eseq)}")
        sreg = {tuple(x[0] for x in v) for v in have_s.values()}
        ereg = {tuple(x[0] for x in v) for v in have_e.values()}
        if sreg != ereg:
            bad.append(f"S6 跨内核正则序列不一致：Surge={sorted(sreg)} Egern={sorted(ereg)}")

    # S7：组名集合一致
    if set(surge) != set(egern):
        only_s = sorted(set(surge) - set(egern))
        only_e = sorted(set(egern) - set(surge))
        bad.append(f"S7 smart 组名集合跨内核不一致：仅 Surge={only_s} 仅 Egern={only_e}")

    n = len(surge)
    if bad:
        for b in bad:
            print(f"❌ {b}")
        print(f"\n共 {len(bad)} 条不成立（Surge {n} 个 smart 组 / Egern {len(egern)} 个）")
        return 1

    spec = next(iter(have_s.values()))
    print(f"✅ S1–S7 全部成立 —— {n} 个 smart 组均带权重，有序序列同值同序，跨内核一致")
    print(f"   档数 {len(spec)}  ·  " + " ; ".join(f"{r}:{c}" for r, c in spec))
    return 0


if __name__ == "__main__":
    sys.exit(main())
