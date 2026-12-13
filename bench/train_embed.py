# Fine-tune the Group Four checkpoint with a frozen guide.
# Tabs in the same activity are a positive pair, and so are tabs in Misc.
# Each tab keeps a few partners, each pair is stored once, and the negative
# is the closest other-group tab the guide still scores clearly below the
# positive. The guide also drops in-batch negatives that look like partners.
# No retrieval prefix: both sides are tabs.

import argparse
import json
import random
import shutil
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "bench" / "fixtures" / "real" / "train.jsonl"
DEFAULT_OUT = ROOT / "bench" / "models" / "bge-small-gist"
GROUP_FOUR = ROOT / "bench" / "models" / "bge-small-group-four"
TEACHER = ROOT / "bench" / "models" / "bge-small-misc"
SEED = 20261207
HOLDOUT = {"small": 3, "medium": 3, "large": 2}
PARTNERS = 4
MARGIN = 0.05
MIN_POSITIVE = 0.90
MIN_MARGIN = 0.55


def tab_text(tab):
    title = (tab.get("title") or "").strip()
    host = ""
    path = ""
    try:
        parsed = urllib.parse.urlparse(tab.get("url") or "")
        host = (parsed.hostname or "").removeprefix("www.")
        path = parsed.path or ""
    except ValueError:
        host = ""
        path = ""
    return " ".join(part for part in (title, host, path) if part)


def is_misc(name):
    return str(name or "").strip().lower() == "misc"


def band(size):
    if size <= 20:
        return "small"
    if size <= 45:
        return "medium"
    return "large"


def load_windows(path):
    windows = []
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                windows.append(json.loads(line))
    if not windows:
        raise SystemExit(f"No windows in {path}")
    return windows


def split_windows(windows, rng):
    buckets = {"small": [], "medium": [], "large": []}
    for window in sorted(windows, key=lambda item: item["id"]):
        buckets[band(len(window["tabs"]))].append(window)
    held = []
    train = []
    for name, rows in buckets.items():
        rng.shuffle(rows)
        take = min(HOLDOUT[name], len(rows))
        held.extend(rows[:take])
        train.extend(rows[take:])
    if len(held) < sum(HOLDOUT.values()):
        raise SystemExit(f"Holdout is {len(held)} windows; expected {sum(HOLDOUT.values())}")
    return train, held


def labeled_groups(window):
    by_id = {tab["id"]: tab_text(tab) for tab in window["tabs"]}
    activities = []
    misc = []
    for group in window["groups"]:
        texts = [by_id[tab_id] for tab_id in group["ids"] if tab_id in by_id]
        if len(texts) < 2:
            continue
        if is_misc(group["name"]):
            misc = texts
        else:
            activities.append(texts)
    return activities, misc


def unique_members(members):
    return list(dict.fromkeys(members))


def capped_pairs(members, rng):
    members = unique_members(members)
    count = len(members)
    if count < 2:
        return []
    if count - 1 <= PARTNERS:
        return [(members[i], members[j]) for i in range(count) for j in range(i + 1, count)]
    order = members[:]
    rng.shuffle(order)
    chosen = set()
    degree = {text: 0 for text in order}
    for index, anchor in enumerate(order):
        if degree[anchor] >= PARTNERS:
            continue
        for step in range(1, count):
            if degree[anchor] >= PARTNERS:
                break
            other = order[(index + step) % count]
            if other == anchor or degree[other] >= PARTNERS:
                continue
            key = (anchor, other) if anchor <= other else (other, anchor)
            if key in chosen:
                continue
            chosen.add(key)
            degree[anchor] += 1
            degree[other] += 1
    return list(chosen)


def collect_pairs(windows, rng):
    seen = set()
    pending = []
    for window in windows:
        activities, misc = labeled_groups(window)
        grouped = [(members, False) for members in activities]
        if misc:
            grouped.append((misc, True))
        for members, misc_group in grouped:
            if misc_group:
                pool = unique_members(text for group in activities for text in group)
            else:
                pool = unique_members(
                    list(misc) + [text for other in activities if other is not members for text in other]
                )
            for anchor, positive in capped_pairs(members, rng):
                if (anchor, positive) in seen:
                    continue
                seen.add((anchor, positive))
                pending.append((anchor, positive, pool))
    return pending


def cosine(vectors, left, right):
    return float((vectors[left] * vectors[right]).sum())


def pick_negative(anchor, positive, pool, vectors):
    if anchor not in vectors or positive not in vectors:
        return None
    ceiling = cosine(vectors, anchor, positive) - MARGIN
    best = None
    best_score = -2.0
    for text in pool:
        if text in (anchor, positive) or text not in vectors:
            continue
        score = cosine(vectors, anchor, text)
        if score <= ceiling and score > best_score:
            best_score = score
            best = text
    return best


def training_rows(windows, rng, vectors):
    pending = collect_pairs(windows, rng)
    partners = {}
    for anchor, positive, _pool in pending:
        partners.setdefault(anchor, set()).add(positive)
        partners.setdefault(positive, set()).add(anchor)
    anchors, positives, negatives = [], [], []
    skipped = 0
    for anchor, positive, pool in pending:
        banned = partners.get(anchor, set()) | partners.get(positive, set()) | {anchor, positive}
        usable = [text for text in pool if text not in banned]
        negative = pick_negative(anchor, positive, usable, vectors)
        if negative is None:
            skipped += 1
            continue
        anchors.append(anchor)
        positives.append(positive)
        negatives.append(negative)
    if not anchors:
        raise SystemExit("No training pairs. Groups need a negative the guide scores below the positive.")
    return {"anchor": anchors, "positive": positives, "negative": negatives}, skipped


def eval_pairs(windows):
    positives, cross, against_misc, within_misc = [], [], [], []
    for window in windows:
        activities, misc_texts = labeled_groups(window)
        for index, members in enumerate(activities):
            for i, anchor in enumerate(members):
                for positive in members[i + 1 :]:
                    positives.append((anchor, positive))
            for later in activities[index + 1 :]:
                for anchor in members:
                    for other in later:
                        cross.append((anchor, other))
            for anchor in members:
                for other in misc_texts:
                    against_misc.append((anchor, other))
        for i, anchor in enumerate(misc_texts):
            for other in misc_texts[i + 1 :]:
                within_misc.append((anchor, other))
    return positives, cross, against_misc, within_misc


def mean_cosine(model, pairs):
    if not pairs:
        return float("nan"), 0
    left = model.encode(
        [pair[0] for pair in pairs],
        normalize_embeddings=True,
        convert_to_tensor=True,
        show_progress_bar=False,
    )
    right = model.encode(
        [pair[1] for pair in pairs],
        normalize_embeddings=True,
        convert_to_tensor=True,
        show_progress_bar=False,
    )
    scores = (left * right).sum(dim=1)
    return float(scores.mean()), len(pairs)


def report(label, model, bundles):
    names = ("positives", "cross-activity", "activity-vs-misc", "misc")
    found = {}
    print(label)
    for name, pairs in zip(names, bundles):
        score, count = mean_cosine(model, pairs)
        found[name] = score
        print(f"  {name}: {score:.3f}  n={count}")
    gap = found["positives"] - max(found["cross-activity"], found["activity-vs-misc"])
    print(f"  margin: {gap:.3f}")
    return found


def passes_gate(found):
    gap = found["positives"] - max(found["cross-activity"], found["activity-vs-misc"])
    return found["positives"] >= MIN_POSITIVE and gap > MIN_MARGIN


def replace_group_four(source):
    if GROUP_FOUR.exists():
        shutil.rmtree(GROUP_FOUR)
    shutil.copytree(source, GROUP_FOUR)


def device_name():
    import torch

    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def freeze(model):
    model.eval()
    for param in model.parameters():
        param.requires_grad = False


def main():
    parser = argparse.ArgumentParser(description="Fine-tune the Group Four embedding with a frozen guide")
    parser.add_argument("--epochs", type=int, default=1)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--lr", type=float, default=2e-6)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    if not DATA.exists():
        raise SystemExit(f"Missing {DATA}")
    if not TEACHER.exists():
        raise SystemExit(f"Missing guide checkpoint {TEACHER}")

    from datasets import Dataset
    from sentence_transformers import (
        SentenceTransformer,
        SentenceTransformerTrainer,
        SentenceTransformerTrainingArguments,
    )
    from sentence_transformers.base.sampler import BatchSamplers
    from sentence_transformers.sentence_transformer.losses import GISTEmbedLoss

    rng = random.Random(SEED)
    train_windows, held_windows = split_windows(load_windows(DATA), rng)
    bundles = eval_pairs(held_windows)
    device = device_name()
    print(
        f"train windows {len(train_windows)}, held out {[window['id'] for window in held_windows]}"
    )
    print(f"device {device}")

    guide = SentenceTransformer(str(TEACHER), device=device)
    freeze(guide)
    report("guide", guide, bundles)
    texts = []
    for window in train_windows:
        activities, misc = labeled_groups(window)
        for members in activities:
            texts.extend(members)
        texts.extend(misc)
    unique_texts = list(dict.fromkeys(texts))
    encoded = guide.encode(
        unique_texts,
        normalize_embeddings=True,
        convert_to_numpy=True,
        show_progress_bar=False,
        batch_size=64,
    )
    vectors = {text: encoded[index] for index, text in enumerate(unique_texts)}

    rows, skipped = training_rows(train_windows, rng, vectors)
    print(f"pairs {len(rows['anchor'])}, skipped {skipped}")

    model = SentenceTransformer(str(TEACHER), device=device)
    steps_per_epoch = max(1, len(rows["anchor"]) // args.batch_size)
    warmup_steps = max(1, int(0.1 * steps_per_epoch * args.epochs))
    trainer = SentenceTransformerTrainer(
        model=model,
        args=SentenceTransformerTrainingArguments(
            output_dir=str(args.output),
            num_train_epochs=args.epochs,
            per_device_train_batch_size=args.batch_size,
            learning_rate=args.lr,
            warmup_steps=warmup_steps,
            batch_sampler=BatchSamplers.NO_DUPLICATES,
            dataloader_drop_last=False,
            logging_steps=25,
            save_strategy="no",
            eval_strategy="no",
            report_to="none",
            seed=SEED,
        ),
        train_dataset=Dataset.from_dict(rows),
        loss=GISTEmbedLoss(
            model,
            guide,
            margin_strategy="absolute",
            margin=MARGIN,
            contrast_positives=False,
        ),
    )
    freeze(guide)
    trainer.train()
    found = report("after", model, bundles)
    args.output.mkdir(parents=True, exist_ok=True)
    model.save(str(args.output))
    print(f"saved {args.output}")
    if passes_gate(found):
        replace_group_four(args.output)
        print(f"gate passed, replaced {GROUP_FOUR}")
    else:
        print(f"gate failed, left {TEACHER.name} and {GROUP_FOUR.name} unchanged")


if __name__ == "__main__":
    main()
