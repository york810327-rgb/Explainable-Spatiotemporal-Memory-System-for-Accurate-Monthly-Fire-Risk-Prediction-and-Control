# -*- coding: utf-8 -*-
"""
P2 / 轨一 —— 按审核意见修正审核包 docx（P2_审核包_任艺杰_20261221.docx）

修正内容：
  1. 29 个候选表「独立性备注」由「待核」回填为单场火界定结论（独立 / 共场 / 无有效火）
  2. 森林过火率口径写清：forest_burn_rate = n_burn_cells / n_forest_cells（森林被烧掉的比例），
     列名与 GEE 脚本、CSV 统一为 forest_burn_rate；口径待确认
  3. MCD 覆盖率（查漏判）：状态改为「未交（仅对最终 2–3 场补算）」，来源改为
     Landsat dNBR ∩ MCD（口径同 gee_p2_threshold_metrics_v2.js），并补上
     BLK_2003 / BLK_2008 两块 × 四档验证值表
  4. 邻域农田占比：≤1.2% 更正为最大 1.2469%（≤1.25%）
  5. 新增「正式短名单（18 个独立火场候选）」表（第五节末）
  6. 文件清单补充正式短名单 / v3 / 单场火汇总文件

运行：python p2_edit_audit_pack.py
"""
import pandas as pd
from docx import Document
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

DOCX = "P2_审核包_任艺杰_20261221.docx"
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


def set_cell(cell, text):
    """替换单元格文字，保留最后一个 run 的格式。"""
    p = cell.paragraphs[0]
    runs = p.runs
    if runs:
        runs[-1].text = text
        for r in runs[:-1]:
            r.text = ""
    else:
        sr(p.add_run(text), BODY, 8.5)


def set_para(p, text):
    runs = p.runs
    if runs:
        runs[0].text = text
        for r in runs[1:]:
            r.text = ""
    else:
        sr(p.add_run(text), BODY, 10.5)
    return p


def make_h(doc, text, size=13):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(4)
    sr(p.add_run(text), HEAD, size, True)
    return p


def make_body(doc, text, size=10):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.line_spacing = 1.2
    sr(p.add_run(text), BODY, size)
    return p


def make_table(doc, header, rows, widths=None, size=8):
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
        sh = OxmlElement("w:shd")
        sh.set(qn("w:fill"), "E8EEF7")
        tcPr.append(sh)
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
    return t


def main():
    doc = Document(DOCX)
    v3 = pd.read_csv("gee_p2_data/p2_event_shortlist_v3.csv")
    formal = pd.read_csv("gee_p2_data/p2_event_shortlist_formal.csv")
    vmap = {(int(r.fire_year), round(float(r.block_lon), 1), round(float(r.block_lat), 1)): r
            for r in v3.itertuples()}

    # ---- 段落文字 ----
    ps = doc.paragraphs
    for p in ps:
        t = p.text
        if t.startswith("一、29 个候选事件短名单"):
            set_para(p, "一、29 个候选事件清单（筛查用；单场火界定见第五节）")
        elif t.startswith("来源：全国森林过火扫描"):
            set_para(p, t + " 按第五节单场火界定结果：18 个为独立火场候选（进入正式短名单，见第五节末）；"
                          "7 个与其他候选共场（需合并/剔除）；4 个无有效火（剔除）。")
        elif t.startswith("短名单四个字段的状态"):
            set_para(p, "四字段的状态（29 个候选）：")
        elif t.startswith("结果：29 个候选、4,176 个子格"):
            set_para(p, t.replace("18 个为独立火场候选。",
                                  "18 个为独立火场候选，构成正式短名单（见下表；"
                                  "gee_p2_data/p2_event_shortlist_formal.csv）。"))
        elif t.startswith("六、还有一项未补"):
            set_para(p, "六、未交项：MCD 覆盖率（查漏判）")

    # ---- 表 0：独立性备注回填 ----
    t0 = doc.tables[0]
    verdict_map = {
        "独立火场候选": "独立火场候选",
        "与其他候选共场": "共场（需合并/剔除）",
        "无有效火（子格过火比例<0.02）": "无有效火（剔除）",
    }
    for row in t0.rows[1:]:
        cells = row.cells
        try:
            key = (int(cells[1].text.strip()), float(cells[2].text.strip()), float(cells[3].text.strip()))
        except ValueError:
            continue
        rec = vmap.get(key)
        if rec is not None:
            set_cell(cells[9], verdict_map[rec.independence_flag])

    # ---- 表 1：四字段状态 ----
    t1 = doc.tables[1]
    max_crop = v3["cropland_nbhd"].max()
    for row in t1.rows[1:]:
        label = row.cells[0].text.strip()
        if label.startswith("森林过火率"):
            set_cell(row.cells[1], "✅ 已有（口径待确认）")
            set_cell(row.cells[2],
                     "n_burn_cells / n_forest_cells（森林被烧掉的比例，非过火区里森林占比）；"
                     "列名已统一为 forest_burn_rate，口径待确认")
        elif label.startswith("MCD 覆盖率"):
            set_cell(row.cells[1], "❌ 未交（仅对最终 2–3 场补算）")
            set_cell(row.cells[2],
                     "需 Landsat dNBR ∩ MCD（口径同 gee_p2_threshold_metrics_v2.js）；"
                     "MCD 侧单独算不出；本轮仅 BLK_2003/BLK_2008 两块×四档验证值（见第六节）")
        elif label.startswith("邻域农田"):
            set_cell(row.cells[2],
                     "过火像元 500 m 邻域农田比例均值；29 个最大 %.4f%%（全部 ≤1.25%%）" % (max_crop * 100))

    # ---- 在第六节前插入：正式短名单（18 个独立火场候选）+ 第六节验证值表 ----
    ref_p = None
    for p in doc.paragraphs:
        if p.text.startswith("六、未交项"):
            ref_p = p
            break
    assert ref_p is not None, "找不到第六节标题"

    # 在第六节正文段之后插入验证值表
    six_body = ref_p._p.getnext()
    # 找到第六节标题后的正文段落（p 元素）
    from docx.text.paragraph import Paragraph
    body_p = Paragraph(six_body, ref_p._parent) if six_body is not None and six_body.tag.endswith('}p') else None
    if body_p is not None:
        set_para(body_p,
                 "本轮未交：29 个候选均没有 MCD 覆盖率值。MCD 覆盖率需要 Landsat dNBR 与 MCD 火烧区求交"
                 "（口径同 gee_p2_threshold_metrics_v2.js），不能在 MCD 侧单独算出。"
                 "现有仅 BLK_2003/BLK_2008 两块×四档的验证值（见下表），是阈值敏感性的旁证，不是 29 个候选的值。"
                 "建议在正式短名单（18 个独立火场候选）确定后，只对最终进入分析的 2–3 场火补算；"
                 "补算前该字段在短名单中统一标为「未交」。")

    # 验证值表（插到第六节正文段之后）
    thr = pd.read_csv("gee_p2_data/P2_thr_metrics_v2.csv")
    val_rows = []
    for r in thr.itertuples():
        val_rows.append([r.block, "%.2f" % r.threshold,
                         "%.4f" % r.coverage_A, "%.4f" % r.cropland_neighborhood_B])
    val_tbl = make_table(doc, ["验证块", "阈值", "覆盖率 A（查漏判）", "邻域农田 B（查误判）"],
                         val_rows, widths=[2.6, 2.2, 5.4, 5.4], size=8)
    if body_p is not None:
        body_p._p.addnext(val_tbl._tbl)
        # 表格后补一个空段
        spacer = make_body(doc, "", size=6)
        val_tbl._tbl.addnext(spacer._p)
    else:
        ref_p._p.addprevious(val_tbl._tbl)

    # 正式短名单：插到第六节标题之前
    fh = make_h(doc, "正式短名单（18 个独立火场候选）", 11)
    ref_p._p.addprevious(fh._p)
    fnote = make_body(doc,
                      "由 29 个候选经单场火界定后保留：排除 4 个无有效火候选和 7 个与其他候选共场（需合并/剔除）的候选。"
                      "MCD 覆盖率（查漏判）一列本轮未交，待对最终进入分析的 2–3 场补算。")
    ref_p._p.addprevious(fnote._p)
    frows = []
    for r in formal.itertuples():
        frows.append([int(r.formal_rank), r.event_id, int(r.fire_year), r.region,
                      "%.1f" % r.burned_km2, "%.3f" % r.forest_burn_rate,
                      "%.4f%%" % (r.cropland_nbhd * 100), "未交", r.main_complex,
                      "%.1f" % r.main_area_km2])
    ftbl = make_table(doc, ["序号", "候选", "年份", "区域", "面积 km²", "森林过火率",
                            "邻域农田占比 %", "MCD 覆盖率", "主火场", "主火场面积 km²"],
                      frows, widths=[0.8, 2.7, 0.9, 1.7, 1.5, 1.5, 1.6, 1.3, 1.9, 2.1], size=7)
    ref_p._p.addprevious(ftbl._tbl)
    fspacer = make_body(doc, "", size=6)
    ref_p._p.addprevious(fspacer._p)

    # ---- 文件清单表（表 6）补行 ----
    ft = doc.tables[6]
    extra = [
        ["gee_p2_data/p2_event_shortlist_formal.csv", "正式短名单（18 个独立火场候选）"],
        ["gee_p2_data/p2_event_shortlist_v3.csv", "29 个候选完整判读（独立性 + 正式短名单状态）"],
        ["gee_p2_data/p2_candidate_complex_summary.csv", "单场火界定：主火场与独立性判定"],
    ]
    for row in extra:
        cells = ft.add_row().cells
        for i, v in enumerate(row):
            cells[i].text = ""
            sr(cells[i].paragraphs[0].add_run(str(v)), BODY, 8)
    # 更新候选清单行
    for row in ft.rows[1:]:
        if row.cells[0].text.strip() == "gee_p2_data/p2_event_candidates.csv":
            set_cell(row.cells[1], "29 个候选事件清单（含 MCD 侧指标 + 单场火判定）")

    doc.save(DOCX)
    print("saved:", DOCX)


if __name__ == "__main__":
    main()
