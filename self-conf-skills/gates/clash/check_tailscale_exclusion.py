#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Tailscale 开关守卫 —— 两态 × 两形态的机器判据（2026-12-06）。

背景（当日实测事故）：ENABLE_TAILSCALE=true 时，routing 的三档组
（Low Mult. / Auto / High Mult.）是 build_profiles.py 从静态文件**继承**进来的，
override/clash-routing.js 里的排除守卫只覆盖脚本自己生成的组 —— Auto 组
（无倍率标记即可入池）会误纳 Tailscale，而 Auto 在 Smart 回落链
[Low, Auto, High] 上 ⇒ 被健康检查反复拉起、甚至被选成总出口；
mihomo 对「目标不在 Tailnet 路由内」**直接报错、不回退直连** ⇒ 误选即断网。

修在两处：build_profiles.py（继承后统一补排除 + 落盘前自检）与两个 js。
本闸门守「回归」，四条判据：

  ① 默认关：js 输出不得含 tailscale 型节点（开关关 = 节点不存在）
  ② 开启：js 输出恰有一个 tailscale 节点，且**任何组**都不把它收进池；
     「入池」语义与 mihomo 运行时一致 —— 命中 filter 且不命中 exclude-filter；
     include-all / include-all-proxies 组**无 filter** 视为全收，同样判负
  ③ schema：节点字段 ⊆ mihomo 官方〈出站代理 · Tailscale〉的键集。
     Stash 与 mihomo「同名不同集」（Stash 无 state-dir/accept-routes/ephemeral/
     exit-node-allow-lan-access，多 auto-route-disabled/direct-peer-udp），
     从 mihomo 抄到 Stash 或反向，YAML 都能解析 ⇒ 静默丢字段，只能靠这里抓
  ④ 静态 profile：同 ②③（覆盖 build_profiles 继承路径的产物）

退出码：0 = 通过 · 1 = 判负 · 2 = 环境/解析问题
用法：python self-conf-skills/gates/clash/check_tailscale_exclusion.py [仓库根]
"""
import io
import os
import re
import sys
import json
import tempfile

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

_ROOT = os.path.dirname(os.path.abspath(__file__))
for _cand in (os.path.normpath(os.path.join(_ROOT, "..", "..", "lib")),
              os.path.normpath(os.path.join(_ROOT, "..", "lib")), _ROOT):
    if any(os.path.isfile(os.path.join(_cand, _m)) for _m in
           ("_clash_common.py",)):
        sys.path.insert(0, _cand)
        break

from _clash_common import run_main  # noqa: E402

try:
    import yaml
except ImportError:
    print("需要 PyYAML：<venv>/Scripts/python -m pip install pyyaml", file=sys.stderr)
    sys.exit(2)

TS = "Tailscale"
SWITCH_OFF = "const ENABLE_TAILSCALE = false;"
SWITCH_ON = "const ENABLE_TAILSCALE = true;"

# mihomo 官方〈出站代理 · Tailscale〉全部键（含 Linux 专属 —— 合法只是平台无效）
MIHOMO_TS_KEYS = {
    "name", "type", "hostname", "auth-key", "control-url", "state-dir",
    "ephemeral", "udp", "accept-routes", "exit-node",
    "exit-node-allow-lan-access", "dialer-proxy", "interface-name",
    "routing-mark", "ip-version",
}
# Stash 独有键（官方〈协议类型 · Tailscale〉）；出现在 mihomo 侧即「抄错了源」
STASH_ONLY_KEYS = {"auto-route-disabled", "direct-peer-udp"}

TARGETS = [("override/clash-lazy.js", "profiles/lazy.yaml"),
           ("override/clash-routing.js", "profiles/routing.yaml")]


def _load_proxies(cfg):
    return [p for p in (cfg.get("proxies") or [])
            if isinstance(p, dict) and p.get("type") == "tailscale"]


def _admitted(group, node_name):
    """复刻 mihomo include-all 池的入池语义：命中 filter 且不命中 exclude-filter。"""
    flt = group.get("filter")
    if not flt:
        # include-all 型组无 filter = 全收
        return bool(group.get("include-all") or group.get("include-all-proxies"))
    m = re.search(flt, node_name)
    if not m:
        return False
    exc = group.get("exclude-filter")
    if exc:
        try:
            if re.search(exc, node_name):
                return False
        except re.error:
            pass
    return True


def _schema_bad(proxies, side):
    """返回 [(name, 非法键…)]：键集 ⊄ 该侧官方 schema 即判负。"""
    bad = []
    for p in proxies:
        extra = set(p.keys()) - MIHOMO_TS_KEYS
        if extra:
            bad.append((p.get("name"), sorted(extra),
                        "不是 mihomo 的 Tailscale 字段" if side == "clash"
                        else "不是 Stash 的 Tailscale 字段"))
    return bad


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else \
        os.path.normpath(os.path.join(_ROOT, "..", "..", ".."))   # gates/clash → 仓根
    clash_dir = os.path.join(root, "clash")
    if not os.path.isdir(clash_dir):
        clash_dir = root
    ok, bad = [], []

    for js_rel, prof_rel in TARGETS:
        js_path = os.path.join(clash_dir, js_rel)
        prof_path = os.path.join(clash_dir, prof_rel)
        tag = os.path.basename(js_rel)

        if not os.path.isfile(js_path) or not os.path.isfile(prof_path):
            bad.append("%s / %s 缺失" % (js_rel, prof_rel))
            continue

        # ── ① 默认关：js 输出不得含 tailscale 节点 ──────────────────────────
        try:
            out0 = run_main(js_path)
        except Exception as e:                                   # noqa: BLE001
            bad.append("%s 执行失败（默认态）：%s" % (tag, str(e)[:120]))
            continue
        ts0 = _load_proxies(out0)
        if ts0:
            bad.append("%s 默认关闭却产出 tailscale 节点 %s —— "
                       "ENABLE_TAILSCALE 必须默认 false" % (tag, [p.get("name") for p in ts0]))
        else:
            ok.append("%s ① 默认关：无 tailscale 节点" % tag)

        # ── ②③ 开启：恰一个节点 + 全组排除 + schema ─────────────────────────
        src = io.open(js_path, encoding="utf-8").read()
        # 开关必须是「默认关」的原始形态；已经是 true 说明有人把默认态改了，
        # 那 ① 的判据（默认关无节点）才会失败 —— 这里只对 OFF 形态做翻转换。
        if SWITCH_OFF not in src or SWITCH_ON in src:
            bad.append("%s 开关行缺失或默认态不是 false（应恰含 %r 且不含 %r）"
                       % (tag, SWITCH_OFF, SWITCH_ON))
            continue
        fd, tmp = tempfile.mkstemp(suffix=".js")
        os.close(fd)
        try:
            io.open(tmp, "w", encoding="utf-8", newline="").write(
                src.replace(SWITCH_OFF, SWITCH_ON, 1))
            out1 = run_main(tmp)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass
        ts1 = _load_proxies(out1)
        if len(ts1) != 1:
            bad.append("%s 开启后应恰有 1 个 tailscale 节点，实得 %d"
                       % (tag, len(ts1)))
            continue
        node = ts1[0]
        node_name = node.get("name") or TS

        for g in (out1.get("proxy-groups") or []):
            if _admitted(g, node_name):
                bad.append("%s ② 开启态：组 `%s` 会把 %s 收进池"
                           "（filter 命中且未被 exclude-filter 排除，或 include-all 无 filter）"
                           % (tag, g.get("name"), node_name))
        if not any(bad and tag in b for b in bad):
            ok.append("%s ② 开启态：全部组排除 %s" % (tag, node_name))

        for name, extra, msg in _schema_bad(ts1, "clash"):
            bad.append("%s ③ 节点 %s 含键 %s —— %s"
                       % (tag, name, extra, msg))

        # ── ④ 静态 profile：入池 + schema（覆盖继承路径产物）─────────────────
        try:
            st = yaml.safe_load(io.open(prof_path, encoding="utf-8")) or {}
        except Exception as e:                                   # noqa: BLE001
            bad.append("%s YAML 解析失败：%s" % (prof_rel, str(e)[:100]))
            continue
        ts_s = _load_proxies(st)
        for name, extra, msg in _schema_bad(ts_s, "clash"):
            bad.append("%s ④ 静态节点 %s 含键 %s —— %s" % (prof_rel, name, extra, msg))
        if ts_s:
            leak = [g.get("name") for g in (st.get("proxy-groups") or [])
                    if _admitted(g, ts_s[0].get("name") or TS)]
            if leak:
                bad.append("%s ④ 静态开启态：组 %s 会把 tailscale 收进池"
                           % (prof_rel, leak))
            else:
                ok.append("%s ④ 静态：tailscale 节点被全部组排除" % prof_rel)

    for m in ok:
        print("  ✅", m)
    for m in bad:
        print("  ❌", m)
    print("-" * 60)
    print("TOTAL: %d passed, %d failed" % (len(ok), len(bad)))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
