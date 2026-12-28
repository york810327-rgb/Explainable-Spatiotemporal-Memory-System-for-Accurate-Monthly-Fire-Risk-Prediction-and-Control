# P2 轨一 任艺杰 审核包 2026-12-21（12-26 更新版）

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
