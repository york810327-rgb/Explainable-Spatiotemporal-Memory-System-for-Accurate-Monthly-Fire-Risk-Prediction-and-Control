# -*- coding: utf-8 -*-
"""12-26 补充：v10 T2 audit 已带 coverage_A，同步修正第六节与四字段表。"""
from docx import Document
from docx.shared import Pt
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

DOCX = "P2_审核包_任艺杰_20261221.docx"
BODY = "宋体"


def sr(run, font=BODY, size=8.5, bold=False):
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


def set_cell(cell, text, size=8.5):
    p = cell.paragraphs[0]
    runs = p.runs
    if runs:
        runs[-1].text = text
        for r in runs[:-1]:
            r.text = ""
    else:
        sr(p.add_run(text), BODY, size)


def set_para(p, text):
    runs = p.runs
    if runs:
        runs[0].text = text
        for r in runs[1:]:
            r.text = ""
    else:
        sr(p.add_run(text), BODY, 10.5)


def main():
    doc = Document(DOCX)

    for p in doc.paragraphs:
        if p.text.startswith("口径（与 gee_p2_recovery_audit.js v2 一致）"):
            set_para(p, p.text.replace("（22 个主火场覆盖 29 个候选）",
                                       "（25 个有火候选归并成 22 个主火场；另 4 个无有效火候选不参与）"))
        if p.text.startswith("本轮未交：29 个候选均没有 MCD 覆盖率值"):
            set_para(p,
                     "本轮未交：29 个候选均没有 MCD 覆盖率值。MCD 覆盖率需要 Landsat dNBR 与 MCD 火烧区求交"
                     "（口径同 gee_p2_threshold_metrics_v2.js），不能在 MCD 侧单独算出。现有仅 BLK_2003/BLK_2008 "
                     "两块×四档的验证值（见下表），是阈值敏感性的旁证，不是 29 个候选的值。"
                     "v10 的 T2 audit 已加入 coverage_A（30 m 口径，同 threshold_metrics_v2），"
                     "最终 4–8 场导出后随 audit CSV 自动得到；补算前该字段在短名单中统一标为「未交」。")

    t1 = doc.tables[1]
    for row in t1.rows[1:]:
        if row.cells[0].text.strip().startswith("MCD 覆盖率"):
            set_cell(row.cells[1], "❌ 未交（最终场导出后由 v10 T2 自动补算）")
            set_cell(row.cells[2],
                     "v10 T2 audit 新增 coverage_A = |dNBR>=0.30 候选 ∧ MCD 森林过火| / |MCD 森林过火|"
                     "（30 m，口径同 gee_p2_threshold_metrics_v2.js）；29 候选本轮未交；"
                     "现有 BLK_2003/BLK_2008 两块×四档验证值见第六节")

    t6 = doc.tables[6]
    for row in t6.rows[1:]:
        if row.cells[0].text.strip() == "gee_p2_pixel_export_v10.js":
            set_cell(row.cells[1],
                     "18 正式短名单导出（主火场子格并集；v9 算法/列不变；T2 audit 新增 coverage_A）",
                     size=8)

    doc.save(DOCX)
    print("saved:", DOCX)


if __name__ == "__main__":
    main()
