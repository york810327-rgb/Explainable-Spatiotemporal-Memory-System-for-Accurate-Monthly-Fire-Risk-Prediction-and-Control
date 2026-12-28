# -*- coding: utf-8 -*-
"""把 12-26 更新后的审核包同步到文件夹并重打 zip。"""
import os
import shutil
import zipfile

PACK = "P2_任艺杰_审核包_20261221"
ZIP = "P2_任艺杰_审核包_20261221.zip"

FILES = [
    "P2_审核包_任艺杰_20261221.docx",
    "gee_p2_candidate_complex.js",
    "gee_p2_candidate_metrics.js",
    "gee_p2_mcd_coverage.js",
    "gee_p2_candidate_recovery.js",
    "gee_p2_quota_smoke.js",
    "gee_p2_event_scan_v3.js",
    "gee_p2_pixel_export_v9.js",
    "gee_p2_pixel_export_v10.js",
    "gee_p2_threshold_check.js",
    "gee_p2_threshold_metrics_v2.js",
    "p2_event_select.py",
    "p2_fire_complex.py",
    "p2_complex_membership.py",
    "p2_task2_task3.py",
    "p2_local_build.py",
    "p2_threshold_sensitivity.py",
    "p2_slow_recovery_rank.py",
    "p2_export_config.py",
    "p2_build_export_v10.py",
    "p2_build_candidate_recovery_js.py",
]
DATA_FILES = [
    "p2_candidate_complex_summary.csv",
    "P2_candidate_metrics.csv",
    "P2_candidate_subcells.csv",
    "p2_event_candidates.csv",
    "p2_event_shortlist_v2.csv",
    "p2_event_shortlist_v3.csv",
    "p2_event_shortlist_formal.csv",
    "p2_fire_complexes.csv",
    "p2_complex_subcells.csv",
    "p2_recovery_did.csv",
    "p2_recovery_did.txt",
    "p2_threshold_sensitivity.csv",
    "P2_thr_metrics_v2.csv",
    "fig3_recovery_did.png",
    "p2_quota_ledger.csv",
]

README = """# P2 轨一 任艺杰 审核包 2026-12-21（12-26 更新版）

主交付：P2_审核包_任艺杰_20261221.docx（7 页，含 12-26 新增第七节）

## 12-26 更新
- 第四节导出脚本改为 gee_p2_pixel_export_v10.js：18 个正式短名单事件，
  研究区 = 该事件主火场的 0.25° 子格并集（不是 3° 格/矩形 bbox），参数只改 EVENT_INDEX。
- 新增第七节：慢恢复火场预筛（29 候选 → 22 个主火场 × 7 个 NBR 点）。
  脚本已备，尚未在 GEE 运行；结果回收后补排名表与主线结论。
- 新增 gee_p2_quota_smoke.js（配额自检，1 行 CSV）、gee_p2_candidate_recovery.js
  （慢恢复预筛 2 个任务）、p2_slow_recovery_rank.py（排序 + 火月回填 v10）。
- 本地 p2_local_build.py / p2_task2_task3.py 已支持 --event，事件级后处理不再覆盖 2003 结果。
- 新增 p2_complex_membership.py / p2_complex_subcells.csv：80 场火 → 0.25° 子格精确成员。
- 新增 gee_p2_mcd_coverage.js：18 个正式短名单事件的 MCD 覆盖率（查漏判），
  coverage_A = |dNBR>=0.30 候选 ∧ MCD 森林过火| / |MCD 森林过火|（30 m 计数，口径同 v10 T2 audit）；
  29 候选该字段本轮仍为「未交」，跑完该脚本后补入短名单。

## 待办（按顺序）
1. GEE 跑 gee_p2_quota_smoke.js，记录耗时/EECU 到 gee_p2_data/p2_quota_ledger.csv；
2. GEE 跑 gee_p2_candidate_recovery.js，下载 2 个 CSV 到 gee_p2_data/；
3. 本地跑 python p2_slow_recovery_rank.py，得到 29 候选排序与 v10 火月；
4. 与学姐定 4–8 场（质量排序 / 慢恢复排序两份清单），改 EVENT_INDEX 逐事件导出；
5. 本地 python p2_local_build.py --event <事件号> 与 python p2_task2_task3.py --event <事件号>。

## 说明
- 完整镜像仍在仓库根目录，根目录文件更新后需重跑 p2_pack_audit_1226.py。
- 12 月配额实测负责人：任艺杰；材料另见仓库根目录 P2_任艺杰_实验室配额申请材料_20261226.docx。
"""


def main():
    os.makedirs(PACK, exist_ok=True)
    src_map = {f: f for f in FILES}
    src_map.update({f: os.path.join("gee_p2_data", f) for f in DATA_FILES})
    missing = [src for src in src_map.values() if not os.path.exists(src)]
    if missing:
        raise SystemExit("缺少文件：" + ", ".join(missing))
    for name, src in src_map.items():
        shutil.copy2(src, os.path.join(PACK, name))
    with open(os.path.join(PACK, "README.md"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(README)
    if os.path.exists(ZIP):
        os.remove(ZIP)
    with zipfile.ZipFile(ZIP, "w", zipfile.ZIP_DEFLATED) as z:
        for n in sorted(os.listdir(PACK)):
            p = os.path.join(PACK, n)
            if os.path.isfile(p):
                z.write(p, arcname=PACK + "/" + n)
    print("pack ok:", len(os.listdir(PACK)), "files; zip:", os.path.getsize(ZIP))


if __name__ == "__main__":
    main()
