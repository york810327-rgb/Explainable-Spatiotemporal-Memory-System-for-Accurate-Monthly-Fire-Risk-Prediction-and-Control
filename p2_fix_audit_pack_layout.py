# -*- coding: utf-8 -*-
"""审核包版式小修：第七节另起一页；表格行不跨页断开。"""
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

DOCX = "P2_审核包_任艺杰_20261221.docx"


def main():
    doc = Document(DOCX)
    for p in doc.paragraphs:
        if p.text.startswith("七、慢恢复火场预筛"):
            p.paragraph_format.page_break_before = True
    n = 0
    for t in doc.tables:
        for row in t.rows:
            trPr = row._tr.get_or_add_trPr()
            if trPr.find(qn("w:cantSplit")) is None:
                trPr.append(OxmlElement("w:cantSplit"))
            n += 1
    doc.save(DOCX)
    print("layout fixed: rows", n)


if __name__ == "__main__":
    main()
