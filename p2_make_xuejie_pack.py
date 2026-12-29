# -*- coding: utf-8 -*-
"""打包「请学姐确认」成果文件（2026-12-29）：
P2_待学姐确认_20261229/ + P2_待学姐确认_20261229.zip
含：给学姐的说明 docx/md、审核包、正式短名单、29 候选表、单场火界定、阈值验证值、
    慢恢复预筛/复核结果、MCD 覆盖率脚本、跨境火场地图证据。
"""
import os
import shutil
import zipfile

from docx import Document
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

PACK = "P2_待学姐确认_20261229"
ZIP = "P2_待学姐确认_20261229.zip"
BODY, HEAD = "宋体", "微软雅黑"

FILES = [
    ("P2_审核包_任艺杰_20261221.docx", "P2_审核包_任艺杰_20261221.docx"),
    ("gee_p2_data/p2_event_shortlist_formal.csv", "p2_event_shortlist_formal.csv"),
    ("gee_p2_data/p2_event_shortlist_v3.csv", "p2_event_shortlist_v3.csv"),
    ("gee_p2_data/p2_event_candidates.csv", "p2_event_candidates.csv"),
    ("gee_p2_data/P2_candidate_metrics.csv", "P2_candidate_metrics.csv"),
    ("gee_p2_data/p2_candidate_complex_summary.csv", "p2_candidate_complex_summary.csv"),
    ("gee_p2_data/p2_fire_complexes.csv", "p2_fire_complexes.csv"),
    ("gee_p2_data/p2_complex_subcells.csv", "p2_complex_subcells.csv"),
    ("gee_p2_data/P2_thr_metrics_v2.csv", "P2_thr_metrics_v2.csv"),
    ("gee_p2_data/p2_candidate_recovery_rank.csv", "p2_candidate_recovery_rank.csv"),
    ("gee_p2_data/p2_recovery_recheck_rank.csv", "p2_recovery_recheck_rank.csv"),
    ("gee_p2_data/p2_recovery_recheck_report.txt", "p2_recovery_recheck_report.txt"),
    ("gee_p2_mcd_coverage.js", "gee_p2_mcd_coverage.js"),
]
EVIDENCE = (r"C:\Users\29901\.dsh\attachments\v1\objects\de"
            r"\de8008ed774787eff8b9d0363da0be48de12c439567a82dedf729bc59a6f2f81",
            "证据_跨境火场_EV2007_101_22_地图.png")


def sr(run, font=BODY, size=10.5, bold=False):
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


def h(doc, text, level=1):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10 if level == 1 else 7)
    p.paragraph_format.space_after = Pt(4)
    sr(p.add_run(text), HEAD, 14 if level == 1 else 11.5, True)


def body(doc, text, bold=False, size=10.5):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.line_spacing = 1.22
    sr(p.add_run(text), BODY, size, bold)
    return p


def table(doc, header, rows, widths=None, size=8.5):
    t = doc.add_table(rows=1, cols=len(header))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, x in enumerate(header):
        c = t.rows[0].cells[i]
        c.text = ""
        p = c.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        sr(p.add_run(str(x)), HEAD, size, True)
        tcPr = c._tc.get_or_add_tcPr()
        s = OxmlElement("w:shd")
        s.set(qn("w:fill"), "E8EEF7")
        tcPr.append(s)
    for row in rows:
        cells = t.add_row().cells
        for i, v in enumerate(row):
            cells[i].text = ""
            p = cells[i].paragraphs[0]
            p.paragraph_format.space_after = Pt(1)
            sr(p.add_run(str(v)), BODY, size)
    if widths:
        for row in t.rows:
            for i, w in enumerate(widths):
                row.cells[i].width = Cm(w)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


STAGE = [
    "目前在做 P2 轨一「数据底座重建」：把 29 个候选事件 → 单场火界定 → 正式短名单 这条链做对，"
    "再进入 4–8 场逐事件导出与恢复分析。审核包暂不继续改，等数据定稿后统一回填。",
    "已完成（截至 12-29）：",
    "① 审核包按审核意见修正过一轮：面积不变；森林过火率口径写明并统一列名 forest_burn_rate；"
    "MCD 覆盖率标「未交」并补 BLK_2003/BLK_2008 两块×四档验证值；邻域农田占比最大 1.2469%（≤1.25%）。"
    "29 个候选经 0.25° 子格 BFS 定为：18 个独立火场候选（正式短名单）、7 个共场（待合并/剔除）、4 个无有效火（剔除）。",
    "② 发现跨境火问题：全国扫描做了中国境内裁切，但候选指标 / 单场火 / 导出区域没有裁 → "
    "7 个候选主火场在境外（老挝/缅甸），正式短名单里占 3 个（EV2007_101_22、EV2012_98_22、EV2001_98_22）。"
    "地图见 证据_跨境火场_EV2007_101_22_地图.png。已给 candidate_metrics、candidate_complex、mcd_coverage、v10 "
    "加中国境内裁切（脚本已改好并推送），但候选指标 / 子格数据还要在 GEE 重跑。",
    "③ MCD 覆盖率（查漏判）：代码就绪——v10 的 T2 audit 自动出 coverage_A，另有独立脚本 gee_p2_mcd_coverage.js"
    "（已裁中国境内、地图带红色中国边界）。29 个候选的数值仍为「未交」，等最终场次确定后补算。",
    "④ 慢恢复预筛：初版 + 复核版（火月窗口 + seed/cand 两套均值 + 中国裁切）。旧固定窗口 0/18 过 drop≥0.15；"
    "新火月窗口 seed 2/18、cand 3/18 过 drop≥0.15（均为火场重建前的结果）。",
    "⑤ EV2007_101_22 流程测试导出 5 个文件已跑通，但为修复前区域（含老挝）+ 两月一起导出，"
    "只作流程测试，不入正式数据。",
]

QUESTIONS = [
    ("1", "跨境火口径：7 个候选主火场在境外（老挝/缅甸），正式短名单含 3 个，怎么处理？",
     "① 统一只统计中国境内过火（与全国森林过火扫描 .clip(china) 一致，推荐）；"
     "② 保留跨境火场、但只统计中国境内部分；③ 剔除跨境候选",
     "重跑后的 P2_candidate_metrics.csv、P2_candidate_subcells.csv、p2_event_shortlist_formal.csv（正式短名单）；"
     "确认后更新审核包第五节（当前：p2_event_shortlist_formal.csv、p2_event_shortlist_v3.csv、"
     "p2_candidate_complex_summary.csv、p2_fire_complexes.csv、证据_跨境火场_EV2007_101_22_地图.png）"),
    ("2", "森林过火率口径：forest_burn_rate = n_burn_cells / n_forest_cells"
          "（森林被烧掉的比例，不是过火区里森林占比）是否采纳？",
     "① 采用该口径（列名统一为 forest_burn_rate）；② 改回「过火区里森林占比」重算",
     "P2_candidate_metrics.csv（forest_burn_rate 列）、P2_审核包_任艺杰_20261221.docx 四字段状态表、"
     "p2_event_shortlist_v3.csv"),
    ("3", "正式短名单怎么定：是否以「独立火场候选」为正式短名单（跨境重算后 18 个会重组），"
          "4–8 场从两份清单里由学姐拍板？",
     "① 等重建后按「质量排序 / 慢恢复排序」两份清单由学姐拍板（推荐）；② 维持当前 18 个候选不变",
     "p2_event_shortlist_formal.csv、p2_event_candidates.csv、p2_candidate_complex_summary.csv、"
     "p2_fire_complexes.csv、p2_candidate_recovery_rank.csv、p2_recovery_recheck_rank.csv"),
    ("4", "MCD 覆盖率范围与阈值：只对最终 2–3 场补算还是 4–8 场都算？"
          "coverage_A 用 dNBR≥0.30（v10 候选口径）还是 0.20（审核包阈值建议是 0.20）？",
     "① 只对最终 2–3 场 + dNBR 0.30（与 v10 一致）；② 4–8 场都算；③ 改为 dNBR 0.20",
     "gee_p2_mcd_coverage.js、P2_thr_metrics_v2.csv、P2_审核包_任艺杰_20261221.docx 第六节"),
    ("5", "慢恢复预筛口径：是否认可「不按恢复快慢排除、只用于论文主线判断与排序」；"
          "复核以「火月窗口 + seed/cand 两套均值」为主？",
     "① 认可并作为主线判断依据（推荐）；② 维持旧固定窗口口径",
     "p2_candidate_recovery_rank.csv、p2_recovery_recheck_rank.csv、p2_recovery_recheck_report.txt、"
     "P2_审核包_任艺杰_20261221.docx 第七节"),
]

FILE_LIST = [
    ("00_给学姐的说明_20261229.docx / .md", "本说明（阶段 + 5 个待确认问题 + 文件清单）"),
    ("P2_审核包_任艺杰_20261221.docx", "审核包现状（四字段状态表、第五节正式短名单、第六节 MCD、第七节慢恢复）"),
    ("p2_event_shortlist_formal.csv", "正式短名单：18 个独立火场候选（含 MCD 覆盖率未交列）"),
    ("p2_event_shortlist_v3.csv", "29 个候选完整判读（独立性 / 短名单状态 / MCD 覆盖率状态）"),
    ("p2_event_candidates.csv", "29 个候选总表（MCD 侧指标 + 单场火字段）"),
    ("P2_candidate_metrics.csv", "29 个候选四字段中的 MCD 侧三列（面积 / 森林过火率 / 邻域农田）"),
    ("p2_candidate_complex_summary.csv", "单场火界定：每个候选的主火场、共场伙伴与独立性判定"),
    ("p2_fire_complexes.csv", "80 场火（complex）清单与质心/面积"),
    ("p2_complex_subcells.csv", "火场 → 0.25° 子格精确成员"),
    ("P2_thr_metrics_v2.csv", "BLK_2003 / BLK_2008 两块×四档 MCD 覆盖率 A 验证值（不是 29 候选的覆盖率）"),
    ("p2_candidate_recovery_rank.csv", "慢恢复预筛初版排序（29 候选，固定窗口）"),
    ("p2_recovery_recheck_rank.csv", "慢恢复复核排序（火月窗口 + seed/cand 双套均值 + 中国裁切）"),
    ("p2_recovery_recheck_report.txt", "慢恢复复核报告（门槛通过对比、新旧对比）"),
    ("gee_p2_mcd_coverage.js", "MCD 覆盖率（查漏判）独立 GEE 脚本（18 正式短名单事件，含中国裁切与地图）"),
    ("证据_跨境火场_EV2007_101_22_地图.png", "EV2007_101_22 主火场落在老挝的 GEE 地图截图证据"),
]

ACTIONS = [
    "Q1（跨境口径）、Q2（森林过火率）、Q3（正式短名单）确定后：GEE 重跑 candidate_metrics + candidate_complex → "
    "本地重建单场火/正式短名单 → 重跑慢恢复回填火月 → 更新全部数字。",
    "Q4（MCD 覆盖率）确定后：最终 2–3 场（或 4–8 场）导出时，v10 的 T2 audit 自动补 coverage_A，"
    "或单独跑 gee_p2_mcd_coverage.js。",
    "Q5（慢恢复）确定后：慢恢复只作为论文主线判断与排序，不作为 4–8 场导出的排除条件。",
    "以上都定后，统一回填审核包并重新打包 zip。",
]


def build_docx(path):
    doc = Document()
    s = doc.sections[0]
    s.left_margin = s.right_margin = Cm(1.9)
    s.top_margin = s.bottom_margin = Cm(1.8)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sr(p.add_run("P2 轨一 · 请学姐确认事项"), HEAD, 17, True)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sr(p.add_run("提交人：任艺杰　｜　日期：2026-12-29"), BODY, 9.5)

    h(doc, "一、目前阶段：在做什么", 1)
    for t in STAGE:
        body(doc, t)

    h(doc, "二、需要学姐确定的 5 个问题（含对应成果文件）", 1)
    table(doc, ["#", "问题（需学姐拍板）", "可选口径", "对应成果文件"],
          QUESTIONS, widths=[0.7, 4.6, 4.6, 6.9], size=7.5)

    h(doc, "三、本包文件清单（按用途）", 1)
    table(doc, ["文件", "用途"], FILE_LIST, widths=[6.4, 10.4], size=8)

    h(doc, "四、确认后我们的动作", 1)
    for t in ACTIONS:
        body(doc, "· " + t)

    h(doc, "五、备注", 1)
    body(doc, "本包数字为截至 12-26/12-29 的「跨境裁切前」快照；Q1/Q2/Q3 确定后会重跑并更新全部文件。")
    body(doc, "MCD 覆盖率 29 个候选仍为「未交」；现有仅 BLK_2003/BLK_2008 两块×四档验证值（P2_thr_metrics_v2.csv），"
              "以及 EV2007_101_22 的流程测试值（修复前区域 + 两月导出，仅测试，不入正式数据）。")
    body(doc, "建议学姐重点看：P2_审核包_任艺杰_20261221.docx（四字段、第五节正式短名单、第六节 MCD 覆盖率）、"
              "p2_event_shortlist_formal.csv、证据_跨境火场_EV2007_101_22_地图.png。")
    doc.save(path)


def build_md(path):
    lines = []
    lines.append("# P2 轨一 · 请学姐确认事项（2026-12-29）")
    lines.append("")
    lines.append("提交人：任艺杰")
    lines.append("")
    lines.append("## 一、目前阶段：在做什么")
    lines.append("")
    for t in STAGE:
        lines.append("- " + t)
    lines.append("")
    lines.append("## 二、需要学姐确定的 5 个问题（含对应成果文件）")
    lines.append("")
    lines.append("| # | 问题 | 可选口径 | 对应成果文件 |")
    lines.append("|---|---|---|---|")
    for q in QUESTIONS:
        lines.append("| %s | %s | %s | %s |" % q)
    lines.append("")
    lines.append("## 三、本包文件清单（按用途）")
    lines.append("")
    lines.append("| 文件 | 用途 |")
    lines.append("|---|---|")
    for f, u in FILE_LIST:
        lines.append("| %s | %s |" % (f, u))
    lines.append("")
    lines.append("## 四、确认后我们的动作")
    lines.append("")
    for t in ACTIONS:
        lines.append("- " + t)
    lines.append("")
    lines.append("## 五、备注")
    lines.append("")
    lines.append("- 本包数字为截至 12-26/12-29 的「跨境裁切前」快照；Q1/Q2/Q3 确定后会重跑并更新全部文件。")
    lines.append("- MCD 覆盖率 29 个候选仍为「未交」；现有仅 BLK_2003/BLK_2008 两块×四档验证值"
                 "（P2_thr_metrics_v2.csv），以及 EV2007_101_22 的流程测试值（修复前区域 + 两月导出，仅测试，不入正式数据）。")
    lines.append("- 建议学姐重点看：P2_审核包_任艺杰_20261221.docx（四字段、第五节正式短名单、第六节 MCD 覆盖率）、"
                 "p2_event_shortlist_formal.csv、证据_跨境火场_EV2007_101_22_地图.png。")
    open(path, "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")


def main():
    if os.path.exists(PACK):
        shutil.rmtree(PACK)
    os.makedirs(PACK)
    for src, dst in FILES:
        shutil.copy2(src, os.path.join(PACK, dst))
    src, dst = EVIDENCE
    shutil.copy2(src, os.path.join(PACK, dst))
    build_docx(os.path.join(PACK, "00_给学姐的说明_20261229.docx"))
    build_md(os.path.join(PACK, "00_给学姐的说明_20261229.md"))
    if os.path.exists(ZIP):
        os.remove(ZIP)
    with zipfile.ZipFile(ZIP, "w", zipfile.ZIP_DEFLATED) as z:
        for n in sorted(os.listdir(PACK)):
            z.write(os.path.join(PACK, n), arcname=PACK + "/" + n)
    print("pack ok:", PACK, len(os.listdir(PACK)), "files; zip:", os.path.getsize(ZIP))


if __name__ == "__main__":
    main()
