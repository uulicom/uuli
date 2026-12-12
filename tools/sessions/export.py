# Exports work/model.pt to the folder Uuli loads, packages/models/assets/uuli/moments: ONNX, int8
# with one scale per weight row and the small head left whole (as for the reaction model), the
# tokenizer, and moments.json with the kinds and their thresholds.
#   uv run --with torch --with transformers --with onnx --with onnxruntime --with onnxscript python export.py
# MOMENTS_OUT exports somewhere else first, to check it before it replaces the one Uuli uses.
import json, os
from pathlib import Path
import onnx
import torch
from torch import nn
from transformers import AutoModel, AutoTokenizer
from onnxruntime.quantization import quantize_dynamic, QuantType
H = Path(__file__).parent
OUT = Path(os.environ["MOMENTS_OUT"]) if os.environ.get("MOMENTS_OUT") else H.parent.parent / "packages" / "models" / "assets" / "uuli" / "moments"
(OUT / "onnx").mkdir(parents=True, exist_ok=True)
cfg = json.loads((H / "work" / "moments.json").read_text()); KINDS = cfg["kinds"]
BASE = "BAAI/bge-small-en-v1.5"
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.enc = AutoModel.from_pretrained(BASE); s.drop = nn.Dropout(0.1)
        s.kinds = nn.Linear(384, len(KINDS))
    def forward(s, input_ids, attention_mask, token_type_ids):
        return s.kinds(s.enc(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=token_type_ids).last_hidden_state[:, 0])
net = Net(); net.load_state_dict(torch.load(H / "work" / "model.pt", map_location="cpu")); net.eval()
tok = AutoTokenizer.from_pretrained(BASE)
x = tok(["", "the AI's words before"], ["a line", "a longer second line to pad it out"], padding=True, return_tensors="pt")
fp32 = H / "work" / "model_fp32.onnx"
torch.onnx.export(net, (x["input_ids"], x["attention_mask"], x["token_type_ids"]), str(fp32),
    input_names=["input_ids", "attention_mask", "token_type_ids"], output_names=["logits"],
    dynamic_axes={k: {0: "batch", 1: "seq"} for k in ["input_ids", "attention_mask", "token_type_ids"]} | {"logits": {0: "batch"}},
    opset_version=17, dynamo=False)
heads = [n.name for n in onnx.load(str(fp32)).graph.node if n.op_type in ("Gemm", "MatMul") and any("kinds" in i for i in n.input)]
quantize_dynamic(str(fp32), str(OUT / "onnx" / "model_quantized.onnx"), weight_type=QuantType.QInt8, per_channel=True, nodes_to_exclude=heads)
tok.save_pretrained(OUT)
c = json.loads(net.enc.config.to_json_string()); c["model_type"] = "bert"
(OUT / "config.json").write_text(json.dumps(c, indent=1))
(OUT / "moments.json").write_text(json.dumps({"version": 1, "base": BASE, "kinds": KINDS,
    "thresholds": cfg["thresholds"], "max_length": 256}, indent=1))
print(f"wrote {OUT}")
