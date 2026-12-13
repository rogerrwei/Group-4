# Export the fine-tuned bge-small BERT to an int8 ONNX file for the extension.
# The extension takes the CLS token and L2-normalizes it, matching the tune.

import json
import shutil
from pathlib import Path

import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoModel, AutoTokenizer

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "bench" / "models" / "bge-small-group-four"
DEST = ROOT / "model"
ONNX = DEST / "onnx"
FP32 = ONNX / "model.onnx"
INT8 = ONNX / "model_quantized.onnx"


class ClsEncoder(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, input_ids, attention_mask):
        hidden = self.model(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        return hidden


def export_fp32(model, tokenizer):
    ONNX.mkdir(parents=True, exist_ok=True)
    encoded = tokenizer("debate round notes", return_tensors="pt")
    torch.onnx.export(
        model,
        (encoded["input_ids"], encoded["attention_mask"]),
        str(FP32),
        input_names=["input_ids", "attention_mask"],
        output_names=["last_hidden_state"],
        dynamic_axes={
            "input_ids": {0: "batch", 1: "sequence"},
            "attention_mask": {0: "batch", 1: "sequence"},
            "last_hidden_state": {0: "batch", 1: "sequence"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )


def copy_tokenizer():
    DEST.mkdir(parents=True, exist_ok=True)
    for name in ("config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json"):
        source = SOURCE / name
        if source.exists():
            shutil.copy(source, DEST / name)
    config_path = DEST / "config.json"
    config = json.loads(config_path.read_text())
    config["transformers.js_config"] = {"dtype": "q8"}
    config_path.write_text(json.dumps(config, indent=2) + "\n")


def main():
    if not SOURCE.exists():
        raise SystemExit(f"Missing {SOURCE}")
    tokenizer = AutoTokenizer.from_pretrained(SOURCE)
    encoder = ClsEncoder(AutoModel.from_pretrained(SOURCE))
    encoder.eval()
    export_fp32(encoder, tokenizer)
    quantize_dynamic(str(FP32), str(INT8), weight_type=QuantType.QInt8, per_channel=True)
    FP32.unlink()
    copy_tokenizer()
    print(f"wrote {INT8} ({INT8.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
