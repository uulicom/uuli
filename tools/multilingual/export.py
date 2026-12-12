# Exports work/model.pt to the folder Uuli loads, packages/models/assets/uuli/heads: ONNX, int8 with
# one scale per weight row and the six small heads left whole (as tools/reactions/export.py does),
# the tokenizer, and heads.json with every head's classes and thresholds.
# The weights go in a file of their own beside the graph (model_quantized.onnx_data), so ONNX
# Runtime maps them from disk instead of copying them into memory (2026-12-04): about 250 MB less
# RAM per model, the same numbers out.
#   uv run --with torch --with transformers --with onnx --with onnxruntime --with onnxscript --with sentencepiece --with protobuf python export.py
# HEADS_OUT: export somewhere else first (a staging folder), so a running Uuli keeps its model
# until the new one has passed the checks.
import json, os
from pathlib import Path
import onnx
import torch
from torch import nn
from transformers import AutoModel, AutoTokenizer
from onnxruntime.quantization import quantize_dynamic, QuantType

H = Path(__file__).parent
OUT = Path(os.environ["HEADS_OUT"]) if os.environ.get("HEADS_OUT") else H.parent.parent / "packages" / "models" / "assets" / "uuli" / "heads"
(OUT / "onnx").mkdir(parents=True, exist_ok=True)
# WORK: the training run's folder (default work/), as train.py's OUT names it.
WORK = H / "work" / os.environ.get("WORK", "")
cfg = json.loads((WORK / "heads.json").read_text())
BASE = cfg["base"]
CL, KINDS = cfg["reactions"]["classes"], cfg["moments"]["kinds"]
SHAPES, WHENS = cfg["questions"]["shapes"], cfg["questions"]["whens"]

class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.enc = AutoModel.from_pretrained(BASE); s.drop = nn.Dropout(0.1)
        D = s.enc.config.hidden_size
        s.react = nn.Linear(D, len(CL)); s.serious = nn.Linear(D, 1)
        s.kinds = nn.Linear(D, len(KINDS))
        s.shape = nn.Linear(D, len(SHAPES)); s.act = nn.Linear(D, 1); s.when = nn.Linear(D, len(WHENS))
    def forward(s, input_ids, attention_mask):
        h = s.enc(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        m = attention_mask.unsqueeze(-1).to(h.dtype)
        h = (h * m).sum(1) / m.sum(1).clamp(min=1)
        return s.react(h), s.serious(h).squeeze(-1), s.kinds(h), s.shape(h), s.act(h).squeeze(-1), s.when(h)

net = Net(); net.load_state_dict(torch.load(WORK / "model.pt", map_location="cpu")); net.eval()
tok = AutoTokenizer.from_pretrained(BASE)
x = tok(["reaction: ", "moment: an earlier line"], ["hello there", "a longer second line to pad"], padding=True, return_tensors="pt")
fp32 = WORK / "model_fp32.onnx"
outs = ["logits", "serious", "kinds", "shape", "act", "when"]
torch.onnx.export(net, (x["input_ids"], x["attention_mask"]), str(fp32),
    input_names=["input_ids", "attention_mask"], output_names=outs,
    dynamic_axes={k: {0: "batch", 1: "seq"} for k in ["input_ids", "attention_mask"]} | {o: {0: "batch"} for o in outs},
    opset_version=17, dynamo=False)
# A head's weights are named for it ("act.weight"). Matching whole names, not parts: until
# 2026-12-04 "act" also matched each layer's "intermediate_act_fn" and "shape" its "Reshape", which
# left 24 of the encoder's 72 weight tables at full size.
HEADS = ("react", "serious", "kinds", "shape", "act", "when")
heads = [n.name for n in onnx.load(str(fp32)).graph.node
         if n.op_type in ("Gemm", "MatMul") and any(i.split(".")[0] in HEADS for i in n.input)]
one = WORK / "model_quantized_one_file.onnx"
quantize_dynamic(str(fp32), str(one), weight_type=QuantType.QInt8, per_channel=True, nodes_to_exclude=heads)
name = "model_quantized.onnx"
for old in (OUT / "onnx").glob(name + "*"): old.unlink()
onnx.save_model(onnx.load(str(one)), str(OUT / "onnx" / name), save_as_external_data=True,
                all_tensors_to_one_file=True, location=name + "_data", size_threshold=1024)
one.unlink()
os.chmod(OUT / "onnx" / (name + "_data"), 0o644)
tok.save_pretrained(OUT)
c = json.loads(net.enc.config.to_json_string()); c["model_type"] = "bert"
# transformers.js reads this and hands ONNX Runtime the weights file by path.
c["transformers.js_config"] = {"use_external_data_format": True}
(OUT / "config.json").write_text(json.dumps(c, indent=1))
(OUT / "heads.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=1))
print(f"wrote {OUT}")
