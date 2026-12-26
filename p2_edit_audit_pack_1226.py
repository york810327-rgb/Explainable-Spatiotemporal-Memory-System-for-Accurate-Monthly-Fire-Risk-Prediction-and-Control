# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 12-26 更新审核包 docx（第四节脚本改为 v10；新增第七节慢恢复预筛）

在 p2_edit_audit_pack.py 的成果上继续改，不重建整份文档。
运行：python p2_edit_audit_pack_1226.py
"""
import os
import shutil
import pandas as pd
from docx import Document
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

DOCX = "P2_审核包_任艺杰_20261221.docx"
BACKUP = "P2_审核包_任艺杰_20261221.before_1226.docx"
BODY, HEAD = "宋体", "微软雅黑"


def sr(run, font=BODY, size=10, bold=False):
    run.font.name = font
    run.font.size = Pt(size)
    run.bold = bold
    rPr = run._element.get_or_add_rPr()
    rF = rPr.find(qn("w:rFonts"))
    if rF is None:
        rF = OxmlElement("w:rFonts")
        rPr.append(rF)
    for k in ("w:eastAsia", "w:ascii", "w:hAnsi"):
        rF.set(qn(k), font)


def set_para(p, text):
    runs = p.runs
    if runs:
        runs[0].text = text
        for r in runs[1:]:
            r.text = ""
    else:
        sr(p.add_run(text), BODY, 10.5)


def make_h(doc, text, size=12):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(4)
    sr(p.add_run(text), HEAD, size, True)
    return p


def make_body(doc, text, size=10):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.line_spacing = 1.2
    sr(p.add_run(text), BODY, size)
    return p


def write_row(cells, values, size=8):
    for c, v in zip(cells, values):
        c.text = ""
        p = c.paragraphs[0]
        p.paragraph_format.space_after = Pt(1)
        sr(p.add_run(str(v)), BODY, size)


def main():
    if not os.path.exists(BACKUP):
        shutil.copy2(DOCX, BACKUP)

    doc = Document(DOCX)

    # ---------------- 第四节文字
    for p in doc.paragraphs:
        t = p.text
        if t.startswith("脚本：gee_p2_pixel_export_v9.js"):
            set_para(p, "脚本：gee_p2_pixel_export_v10.js（18 个正式短名单事件；研究区 = 该事件主火场的 "
                        "0.25° 子格并集；每事件 5 个任务）。参数只改 EVENT_INDEX（0..17）；"
                        "火月由慢恢复预筛回填为主火月，未跑时默认 [3,4]。")
        elif t.startswith("单事件成本："):
            set_para(p, "单事件成本：约 3–8 分钟、几十到一百多 EECU（2003 老块实测口径）。"
                        "4 个事件 ≈ 4 次 Runner；8 个 ≈ 2 轮 × 4。先跑 2–3 场确认本地流程。")
        elif t.startswith("建议先跑 2–3 场"):
            set_para(p, "建议先跑 2–3 场（数据质量好 + 斑块大小有差异），确认分析流程后再扩到 4–8 场；"
                        "事件筛选中**不按恢复快慢排除**（学姐口径）。慢恢复预筛单独跑，只用于论文主线判断"
                        "与排序，不作为导出排除条件。")

    # ---------------- 表 5：审完即跑步骤（重写数据行）
    t5 = doc.tables[5]
    for row in list(t5.rows)[1:]:
        row._element.getparent().remove(row._element)
    steps = [
        ("0", "配额自检：gee_p2_quota_smoke.js（1 行 CSV，几秒）→ 记录耗时/EECU 到 p2_quota_ledger.csv",
         "确认账号/项目/配额可用"),
        ("1", "慢恢复预筛：gee_p2_candidate_recovery.js（22 个主火场，2 个任务）→ 本地 p2_slow_recovery_rank.py",
         "29 候选慢恢复排序 + 火月回填 v10"),
        ("2", "选事件：按“质量前 4–8 / 慢恢复前 4–8”两份排序由学姐拍板；v10 已内置 18 场，改 EVENT_INDEX",
         "4–8 场定稿"),
        ("3", "逐事件 Run → Tasks RUN ALL（每事件 5 个任务）",
         "pixels / mcd_pixels / counts / audit / climate"),
        ("4", "本地 p2_local_build.py --event <事件号>（断言 + BFS + 边缘距离）",
         "p2_patch_registry_<事件> / p2_pixel_master_<事件>"),
        ("5", "本地 p2_task2_task3.py --event <事件号>（DiD 恢复曲线）",
         "p2_recovery_did_<事件> / fig3_<事件>"),
        ("6", "汇总：4–8 事件短名单 + 恢复分析 + 慢恢复预筛结论",
         "审核包 v2"),
    ]
    for vals in steps:
        cells = t5.add_row().cells
        write_row(cells, vals, size=8)

    # ---------------- 表 6：文件清单补行
    t6 = doc.tables[6]
    extra = [
        ("gee_p2_pixel_export_v10.js", "18 正式短名单导出（主火场子格并集，v9 的算法/列不变）"),
        ("gee_p2_candidate_recovery.js", "29 候选慢恢复预筛（22 主火场 × 7 个 NBR 点，2 个任务）"),
        ("p2_slow_recovery_rank.py", "慢恢复排序 + 4–8 建议 + v10 主火月回填"),
        ("p2_complex_membership.py", "火场→0.25° 子格成员表（沿用已交付 C 编号）"),
        ("p2_build_export_v10.py / p2_export_config.py", "v10 生成 / EVENTS 火月刷新"),
        ("gee_p2_quota_smoke.js", "配额自检（1 行 CSV，期望 value=88）"),
        ("p2_local_build.py / p2_task2_task3.py", "已参数化：--event 支持事件级后处理"),
        ("gee_p2_data/p2_complex_subcells.csv", "80 场火 × 子格成员（415 个主火场子格）"),
        ("gee_p2_data/p2_quota_ledger.csv", "12 月配额实测记录表"),
    ]
    for a, b in extra:
        cells = t6.add_row().cells
        write_row(cells, (a, b), size=8)

    # ---------------- 新增第七节
    doc.add_paragraph()
    make_h(doc, "七、慢恢复火场预筛（新增·论文主线关键项；12-26 脚本已备，待跑）", 12)
    make_body(doc, "为什么：29 个候选里必须确认有没有「烧得重、且 1 年恢复不了」的火场；"
                   "若一个都没有，论文主线（灾后恢复）就要转。该预筛与 4–8 事件导出解耦，"
                   "不作为事件排除条件。")
    make_body(doc, "口径（与 gee_p2_recovery_audit.js v2 一致）：掩膜 = 该年全部森林 MCD 过火像元（12 个月并集，"
                   "不用 dNBR 阈值做掩膜）；窗口 = 固定 6/1–9/30 逐年平移；研究区 = 候选主火场的 0.25° 子格并集"
                   "（22 个主火场覆盖 29 个候选）；跌幅 = nbr_m1 − nbr_p0；1 年恢复比 = "
                   "(nbr_p1 − nbr_p0) / (nbr_m1 − nbr_p0)。")
    make_body(doc, "门槛：跌幅 ≥ 0.15 ∧ 1 年恢复比 ≤ 0.70 ∧ 有 dNBR≥0.30 候选 ∧ MCD 森林过火格 ≥ 50。"
                   "排序规则：通过门槛的按 1 年恢复比升序（慢恢复优先）；未过门槛的保留在表中并标注原因。")
    make_body(doc, "流程：GEE 跑 gee_p2_candidate_recovery.js（两个任务：P2_candidate_recovery_metrics / "
                   "P2_candidate_fire_months）→ 本地 p2_slow_recovery_rank.py → "
                   "gee_p2_data/p2_candidate_recovery_rank.csv（29 行）+ 报告；同时把主火月回填 v10 的 EVENTS。"
                   "当前状态：脚本已生成并通过语法/本地数据核对，尚未在 GEE 运行（等配额自检/远程环境）；"
                   "结果回收后补排名表与「论文主线是否转」的结论。")
    make_body(doc, "说明：4 个无有效火候选（EV2004_113_28、EV2007_116_22、EV2008_119_25、EV2009_119_28）不参与；"
                   "7 个共场候选共享主火场指标并在表中标注；固定 6–9 月窗口对秋季火偏保守，"
                   "正式导出另用「火月 + 30 天 + 120 天」窗口。")

    doc.save(DOCX)
    print("saved:", DOCX)


if __name__ == "__main__":
    main()
