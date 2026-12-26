# -*- coding: utf-8 -*-
"""生成实验室 GEE 配额申请材料（草案）docx。"""
from docx import Document
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

OUT = "P2_任艺杰_实验室配额申请材料_20261226.docx"
BODY, HEAD = "宋体", "微软雅黑"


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


def h(doc, text, size=12):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(4)
    sr(p.add_run(text), HEAD, size, True)
    return p


def body(doc, text, size=10.5, indent=True):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.line_spacing = 1.25
    if indent:
        p.paragraph_format.first_line_indent = Pt(21)
    sr(p.add_run(text), BODY, size)
    return p


def bullet(doc, text, size=10.5):
    p = doc.add_paragraph(style="List Bullet")
    p.paragraph_format.space_after = Pt(2)
    sr(p.add_run(text), BODY, size)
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
    doc = Document()
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Cm(21.0), Cm(29.7)
    sec.left_margin = sec.right_margin = Cm(2.2)
    sec.top_margin = sec.bottom_margin = Cm(2.0)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sr(p.add_run("Google Earth Engine 实验室配额申请材料"), HEAD, 18, True)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sr(p.add_run("（草案 · 提交前请补【待填】）"), BODY, 10, False)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    sr(p.add_run("申请人：任艺杰　｜　团队：大创二期 P2 轨一（灾后生态恢复）　｜　日期：2026-12-26"),
       BODY, 10)

    h(doc, "一、申请概要")
    table(doc,
          ["项目", "内容"],
          [["申请用途", "P2 轨一「火烧迹地灾后植被恢复」方向的 Landsat 像元级数据导出与恢复预筛"],
           ["申请期限", "【待填：如 2027-01 至 2027-06】"],
           ["申请额度", "【待填：EECU-hours / 或实验室要求的计量单位】"],
           ["GEE 项目/账号", "【待填：Cloud Project ID / 账号邮箱】"],
           ["团队负责人", "蔡昀哲（项目负责人）"],
           ["指导教师", "【待填】"]],
          widths=[4.0, 12.8], size=9)

    h(doc, "二、研究任务与计算规模")
    body(doc, "本项目用 MCD64A1 定事件（时间+位置）+ Landsat 30 m 细化边界，研究中国森林火烧迹地的"
              "边缘严重度梯度与火后 1–5 年植被恢复。GEE 只负责出数据（像元表、MCD 像元表、气候表），"
              "聚类、边缘距离、恢复指数与建模全部在本地完成。")
    body(doc, "已完成：全国 3° 格森林过火扫描（修正跨境误判后 34 格、107 个格年组合）；从 29 个候选中"
              "切 0.25° 子格做八邻域 BFS，界定出 80 场火；18 个独立火场候选进入正式短名单；2003 年"
              "黑龙江东部样本 10,721 个 30 m 像元已全流程验证。")
    body(doc, "本轮与 1 月计划：")
    table(doc,
          ["任务", "脚本", "规模", "预计耗时 / EECU", "状态"],
          [["配额自检", "gee_p2_quota_smoke.js", "1 行 CSV，0.7° 小块", "几秒 / 极少", "待运行"],
           ["慢恢复预筛", "gee_p2_candidate_recovery.js", "22 个主火场 × 7 个 NBR 时间点（2 个任务）",
            "约 10–30 分钟 / 待实测", "待运行"],
           ["4–8 事件导出", "gee_p2_pixel_export_v10.js", "每事件 5 个任务；事件 3–8 分钟、几十到一百多 EECU（2003 口径）",
            "4 场约 15–30 分钟 / 8 场约 2 轮", "待学姐定场"],
           ["本地后处理", "p2_local_build.py / p2_task2_task3.py", "纯本地，不占 GEE 配额", "—", "已参数化"]],
          widths=[2.2, 3.6, 5.0, 3.6, 2.4], size=8)
    body(doc, "注：EECU 数值以 12 月实测回填（见下表）；2003 老块实测口径来自 2026-10–11 的 5 个任务。")

    h(doc, "三、2026 年 12 月配额实测记录")
    body(doc, "记录口径：从 GEE Code Editor 右上 Tasks 面板抄每个任务的完成时间与用量；本表与"
              " gee_p2_data/p2_quota_ledger.csv 同步。")
    table(doc,
          ["日期", "脚本 / 任务", "规模", "耗时", "EECU", "结果"],
          [["12-26", "配额自检 / P2_quota_smoke", "1 行", "【待填】", "【待填】", "value=88 即可用"],
           ["12-26", "慢恢复预筛 / recovery_metrics", "22 行", "【待填】", "【待填】", "【待填】"],
           ["12-26", "慢恢复预筛 / fire_months", "22×12", "【待填】", "【待填】", "【待填】"],
           ["12-26", "事件导出 / T1 mcd_counts", "每事件 12 行", "【待填】", "【待填】", "【待填】"],
           ["12-26", "事件导出 / T2 audit", "每事件 1 月×n", "【待填】", "【待填】", "【待填】"],
           ["12-26", "事件导出 / T3 pixels", "每事件 30 m 像元表", "【待填】", "【待填】", "【待填】"],
           ["12-26", "事件导出 / T4 mcd_pixels", "每事件 500 m 表", "【待填】", "【待填】", "【待填】"],
           ["12-26", "事件导出 / T5 climate", "每事件 7 行", "【待填】", "【待填】", "【待填】"]],
          widths=[1.4, 5.2, 3.6, 1.9, 1.9, 2.8], size=8)
    body(doc, "实测结论：【待填：12 月免费额度是否够用；主要消耗任务；按此估算 1 月 4–8 场需要多少额度】")

    h(doc, "四、配额使用纪律与成本控制")
    bullet(doc, "先跑 1 行配额自检，再跑批量；每个脚本先自检、再主表。")
    bullet(doc, "先跑 2–3 场确认本地流程，再扩到 4–8 场；不同时提交全量 18 场。")
    bullet(doc, "研究区严格用主火场 0.25° 子格并集（不是 3° 候选格、不是矩形 bbox），避免重复计算同一年其他火场。")
    bullet(doc, "所有 reduceRegion 固定 crs + scale、maxPixels=1e9、tileScale=4；避免多次 getInfo。")
    bullet(doc, "慢恢复预筛与导出解耦：预筛只算 22 个主火场、2 个任务；导出只对定稿的 4–8 场。")
    bullet(doc, "任务失败先看日志定位，不整批重跑；单任务控制在 3–8 分钟量级。")
    bullet(doc, "每次运行记录耗时/EECU 到 p2_quota_ledger.csv，用于月度复盘与下月申请。")

    h(doc, "五、预期产出与时间计划")
    table(doc,
          ["时间", "产出"],
          [["2026-12-27", "慢恢复预筛排序（29 候选）；与学姐定 4–8 场；配额自检记录"],
           ["2027-01", "4–8 场像元级导出（pixels / mcd_pixels / climate）；本地 BFS + 边缘距离 + 恢复指数"],
           ["2027-02", "论文「数据与方法」节；事件级结果表与图"],
           ["2027-03", "论文初稿；审核包 v2"]],
          widths=[3.0, 13.8], size=9)

    h(doc, "六、附件清单")
    for x in ["gee_p2_quota_smoke.js（配额自检）",
              "gee_p2_candidate_recovery.js（22 主火场慢恢复预筛）",
              "gee_p2_pixel_export_v10.js（4–8 场导出，18 场内置）",
              "gee_p2_data/p2_quota_ledger.csv（12 月实测记录）",
              "P2_任艺杰_审核包_20261221.zip（12-26 更新版）"]:
        bullet(doc, x)

    h(doc, "七、提交前需补充的信息")
    for x in ["GEE Cloud Project ID（以及是否已有实验室项目）",
              "申请额度/期限的实验室口径（EECU-hours 或等价单位）",
              "指导教师姓名、实验室名称",
              "12 月实测的耗时/EECU 数值（Tasks 面板抄录）"]:
        bullet(doc, x)

    doc.save(OUT)
    print("saved:", OUT)


if __name__ == "__main__":
    main()
