# Exports work/model.pt to the folder Uuli loads, packages/models/assets/uuli/reactions: ONNX, int8
# with one scale per weight row and the two small heads left whole (a plain int8 export changed 42
# of 413 test picks; this one changes 8, all to no reaction but one), the tokenizer, and
# reactions.json with the classes and thresholds.
#   uv run --with torch --with transformers --with onnx --with onnxruntime --with onnxscript python export.py
import json
from pathlib import Path
import onnx
import torch
from torch import nn
from transformers import AutoModel, AutoTokenizer
from onnxruntime.quantization import quantize_dynamic, QuantType
H = Path(__file__).parent
import os
# REACTIONS_OUT: export somewhere else first (a staging folder), so a running Uuli keeps its model
# until the new one has passed the safety check.
OUT = Path(os.environ["REACTIONS_OUT"]) if os.environ.get("REACTIONS_OUT") else H.parent.parent / "packages" / "models" / "assets" / "uuli" / "reactions"
(OUT / "onnx").mkdir(parents=True, exist_ok=True)
CL = json.loads((H / "work" / "classes.json").read_text()); t = json.loads((H / "work" / "thresholds.json").read_text())
BASE = "BAAI/bge-small-en-v1.5"
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.enc = AutoModel.from_pretrained(BASE); s.drop = nn.Dropout(0.1)
        s.react = nn.Linear(384, len(CL)); s.serious = nn.Linear(384, 1)
    def forward(s, input_ids, attention_mask, token_type_ids):
        h = s.enc(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=token_type_ids).last_hidden_state[:, 0]
        return s.react(h), s.serious(h).squeeze(-1)
net = Net(); net.load_state_dict(torch.load(H / "work" / "model.pt", map_location="cpu")); net.eval()
tok = AutoTokenizer.from_pretrained(BASE)
x = tok(["", "an earlier line"], ["hello there", "a longer second line to pad"], padding=True, return_tensors="pt")
fp32 = H / "work" / "model_fp32.onnx"
torch.onnx.export(net, (x["input_ids"], x["attention_mask"], x["token_type_ids"]), str(fp32),
    input_names=["input_ids", "attention_mask", "token_type_ids"], output_names=["logits", "serious"],
    dynamic_axes={k: {0: "batch", 1: "seq"} for k in ["input_ids", "attention_mask", "token_type_ids"]} | {"logits": {0: "batch"}, "serious": {0: "batch"}},
    opset_version=17, dynamo=False)
heads = [n.name for n in onnx.load(str(fp32)).graph.node if n.op_type in ("Gemm", "MatMul") and any("react" in i or "serious" in i for i in n.input)]
quantize_dynamic(str(fp32), str(OUT / "onnx" / "model_quantized.onnx"), weight_type=QuantType.QInt8, per_channel=True, nodes_to_exclude=heads)
tok.save_pretrained(OUT)
cfg = json.loads(net.enc.config.to_json_string()); cfg["model_type"] = "bert"
(OUT / "config.json").write_text(json.dumps(cfg, indent=1))
(OUT / "reactions.json").write_text(json.dumps({"version": 3, "base": BASE, "classes": CL,
    "safe_on_serious": ["😔", "🫶", "💪", "🤞", "❤️", "none"], "thresholds": t, "max_length": 256, "context": 2}, ensure_ascii=False, indent=1))
print(f"wrote {OUT}")
