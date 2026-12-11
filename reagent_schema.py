"""试剂分类的专属字段。旧四类仍写入原列，新分类写入 extra_json。"""

from __future__ import annotations


def _column(name, label, kind="text", placeholder="", options=None):
    field = {"name": name, "label": label, "type": kind, "store": "column"}
    if placeholder:
        field["placeholder"] = placeholder
    if options:
        field["options"] = list(options)
    return field


def _extra(name, label, kind="text", placeholder="", options=None):
    field = {"name": name, "label": label, "type": kind, "store": "extra"}
    if placeholder:
        field["placeholder"] = placeholder
    if options:
        field["options"] = list(options)
    return field


CATEGORY_FIELDS = {
    "kit": [],
    "primer": [
        _column("gene", "基因"),
        _column("product_bp", "产物 bp"),
        _column("seq_f", "正向序列"),
        _column("seq_r", "反向序列"),
        _column("primer_source", "来源"),
        _column("purification", "纯化", placeholder="HAP"),
        _column("conc_note", "浓度备注", placeholder="100 μM 母液"),
    ],
    "general": [
        _column("spec_note", "规格", placeholder="500 mL"),
    ],
    "antibody": [
        _column("target", "靶标"),
        _column("clone_id", "克隆号"),
        _column("host", "宿主", placeholder="兔"),
    ],
    "consumable": [
        _extra("spec", "规格", placeholder="96 孔板"),
        _extra("material", "材质"),
        _extra("sterile", "无菌", "select", options=["是", "否", "未知"]),
    ],
    "cell_line": [
        _extra("organism", "物种"),
        _extra("tissue", "组织来源"),
        _extra("passage", "代次"),
        _extra("mycoplasma_date", "支原体检测日期", "date"),
        _extra("culture_note", "培养备注", "textarea"),
    ],
    "enzyme": [
        _extra("activity", "活性/比活"),
        _extra("source_org", "来源"),
        _extra("mw", "分子量"),
    ],
    "plasmid": [
        _extra("backbone", "骨架"),
        _extra("resistance", "抗性"),
        _extra("insert_name", "插入片段"),
        _extra("size_bp", "大小 bp", "number"),
        _extra("seq_verified", "测序验证", "select", options=["已验证", "未验证", "未知"]),
    ],
    "chemical": [
        _extra("purity", "纯度"),
        _extra("formula", "分子式"),
        _extra("mw", "分子量"),
        _extra("concentration", "浓度"),
        _extra("controlled", "是否管控", "select", options=["否", "易制毒", "易制爆", "剧毒", "其他"]),
    ],
    "standard": [
        _extra("purity", "纯度"),
        _extra("certified_value", "标示值"),
        _extra("solvent", "溶剂"),
    ],
    "medium": [
        _extra("serum", "血清/添加"),
        _extra("volume_spec", "规格", placeholder="500 mL"),
        _extra("additive", "添加物"),
    ],
    "diet": [
        _extra("formula_code", "配方编号"),
        _extra("energy", "能量"),
        _extra("treatment", "处理", placeholder="辐照"),
    ],
    "exposure": [
        _extra("particle_size", "粒径", placeholder="25 nm"),
        _extra("crystal", "晶型", placeholder="锐钛矿"),
        _extra("disperse_medium", "分散介质"),
        _extra("disperse_method", "分散方法", placeholder="超声"),
        _extra("surface", "表面修饰"),
    ],
    "small_molecule": [
        _extra("target_pathway", "靶点"),
        _extra("solvent", "溶剂", "select", options=["DMSO", "水", "乙醇", "其他"]),
        _extra("stock_conc", "母液浓度"),
        _extra("mw", "分子量"),
    ],
    "buffer": [
        _extra("ph", "pH"),
        _extra("recipe", "配方/组分", "textarea"),
        _extra("prep_date", "配制日期", "date"),
        _extra("prep_by", "配制人"),
    ],
    "virus": [
        _extra("virus_type", "血清型/类型"),
        _extra("titer", "滴度"),
        _extra("reporter", "荧光/标签"),
        _extra("bsl", "生物安全等级", "select", options=["BSL-1", "BSL-2"]),
    ],
    "oligo": [
        _extra("target_gene", "靶基因"),
        _extra("sequence", "序列"),
        _extra("modification", "化学修饰"),
        _extra("oligo_spec", "浓度/规格"),
    ],
    "stain_reagent": [
        _extra("stain_method", "适用染色法", "select", options=["H&E", "油红O", "天狼星红", "Masson", "IHC", "IF"]),
        _extra("section_type", "切片类型", "select", options=["石蜡", "冰冻"]),
    ],
    "anesthetic": [
        _extra("control_class", "管制类别"),
        _extra("route", "给药途径", "select", options=["腹腔", "吸入", "灌胃", "尾静脉"]),
        _extra("dose_guide", "推荐剂量"),
    ],
}

SPECIFIC_COLUMNS = [
    "gene", "seq_f", "seq_r", "product_bp", "primer_source", "purification", "conc_note",
    "spec_note", "target", "clone_id", "host",
]


def fields_for(category_id):
    if category_id in CATEGORY_FIELDS:
        return CATEGORY_FIELDS[category_id]
    return CATEGORY_FIELDS["general"]
