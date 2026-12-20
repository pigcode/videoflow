"""离线检查和复用 VideoFlow 控制包。不会连网、下载权重、启动 ComfyUI 或提交任务。"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path


def digest(path: Path) -> str:
    check = hashlib.sha256()
    with path.open("rb") as source:
        for part in iter(lambda: source.read(1024 * 1024 * 4), b""):
            check.update(part)
    return check.hexdigest()


def inside(root: Path, name: str) -> Path:
    if not name or name.startswith(("/", "~", "\\")) or ":" in name:
        raise ValueError("不接受绝对路径")
    root = root.resolve()
    dest = root / name
    if ".." in Path(name).parts or not dest.resolve().is_relative_to(root):
        raise ValueError("路径越界")
    return dest


def copy_checked(src: Path, dest: Path, sha: str) -> None:
    if not src.is_file() or digest(src) != sha:
        raise ValueError(f"来源缺失或摘要不符 {src.name}")
    if dest.exists():
        if not dest.is_file() or digest(dest) != sha:
            raise FileExistsError(f"保留同名不同内容的文件 {dest}")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    with src.open("rb") as original, dest.open("xb") as target:
        shutil.copyfileobj(original, target, 1024 * 1024 * 4)
    if digest(dest) != sha:
        raise ValueError(f"复制后摘要不符 {dest.name}")


def check_pack(kit: Path) -> dict:
    document = json.loads(inside(kit, "control.json").read_text("utf-8"))
    for rel, sha in document["files"].items():
        source = inside(kit, rel)
        if not source.is_file() or digest(source) != sha:
            raise ValueError(f"素材缺失或内容变更 {rel}")
    print(f"已核对 {len(document['files'])} 个文件，共 {len(document['shots'])} 镜")
    return document


def audit(kit: Path, models: Path, cache: Path | None, mode: str) -> int:
    manifest = json.loads(inside(kit, "weights.json").read_text("utf-8"))
    missing = 0
    for item in manifest:
        sha, name = item["sha256"], item["target"]
        if not re.fullmatch(r"[a-z0-9_]+/[a-zA-Z0-9._-]+\.safetensors", name):
            raise ValueError("模型清单含不支持的模型名")
        if not re.fullmatch("[a-f0-9]{64}", sha):
            raise ValueError("无效的权重摘要")
        model = inside(models, name)
        saved = inside(cache, "sha256/" + sha + ".safetensors") if cache else None
        if mode == "restore" and saved and saved.exists() and not model.exists():
            copy_checked(saved, model, sha)
        state = "缺失"
        if model.is_file():
            state = "校验不符"
            if model.stat().st_size == item["bytes"] and digest(model) == sha:
                state = "已验证"
                if mode == "save" and saved:
                    copy_checked(model, saved, sha)
        if state != "已验证":
            missing += 1
        print(f"{state}  {name}  {item['bytes']/1e9:.2f} GB")
    print(f"缺失或不符 {missing} 项，锁定权重共 {sum(x['bytes'] for x in manifest)/1e9:.2f} GB")
    return missing


def stage(kit: Path, doc: dict, shot: str, variant: str, comfy: Path,
          destination: Path, frame: Path | None, candidate: Path | None) -> Path:
    item = next((it for it in doc["shots"] if it["key"] == shot), None)
    if not item or not re.fullmatch("S[0-9]+", shot):
        raise ValueError("镜头编号不存在")
    locations = {
        "baseline": "workflows/" + shot + ".json", "check": "checks/" + shot + ".json",
        "dual": "experiments/" + shot + "_dual.json", "edges": "experiments/" + shot + "_edges.json",
    }
    rel = locations.get(variant, f"repairs/{shot}_{variant}.json")
    if rel not in doc["files"]:
        raise ValueError("本镜未提供所选变体，请查看控制包目录")
    if variant in ("hands", "face", "paper", "plate") and not candidate:
        raise ValueError("局部合成需要指明同机位、同帧数的实际候选文件 --candidate")
    if frame and (variant not in ("baseline", "edges", "dual") or frame.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp")):
        raise ValueError("仅接受生成图的已审核定帧")
    workflow = json.loads(inside(kit, rel).read_text("utf-8"))
    tag = digest(inside(kit, "control.json"))[:16]
    input_dir = inside(comfy, "input")
    def put(src: Path, filename: str, sha: str) -> str:
        target = "videoflow/" + tag + "/" + filename
        copy_checked(src, inside(input_dir, target), sha)
        return target

    for node in workflow.values():
        field = {"LoadImage": "image", "LoadAudio": "audio", "LoadVideo": "file"}.get(node["class_type"])
        if not field:
            continue
        name = node["inputs"][field]
        if name != Path(name).name or "/" in name or "\\" in name:
            raise ValueError("控制包引用必须为单文件名")
        if name == shot + "_candidate.mp4" and candidate is not None:
            if candidate.suffix.lower() != ".mp4":
                raise ValueError("候选必须是已核对分辨率和帧数的 MP4")
            key = digest(candidate)
            node["inputs"][field] = put(candidate, key + ".mp4", key)
        else:
            name_in_pack = "inputs/" + name
            node["inputs"][field] = put(inside(kit, name_in_pack), name, doc["files"][name_in_pack])
    if frame:
        key = digest(frame)
        # The reviewed frame corresponds to the first kept image.
        f = put(frame, key + frame.suffix.lower(), key)
        workflow["160"] = {"class_type": "LoadImage", "inputs": {"image": f}}
        guide = workflow["9"]["inputs"]["conditioning"]
        workflow["161"] = {"class_type": "MiniMaxH3AddGuide", "inputs": {
            "positive": guide, "latent": ["8", 1], "image": ["160", 0], "vae": ["4", 0], "frame_idx": item["head"]}}
        workflow["9"]["inputs"]["conditioning"] = ["161", 0]
    name = f"{shot}-{variant}-{tag}"
    payload = json.dumps(workflow, ensure_ascii=False, indent=2) + "\n"
    path = inside(destination, name + "-" + hashlib.sha256(payload.encode()).hexdigest()[:8] + ".json")
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        with path.open("x", encoding="utf-8") as f:
            f.write(payload)
    elif path.read_text(encoding="utf-8") != payload:
        raise FileExistsError("保留已有同名不同内容的工作流")
    print("已准备 API 工作流", path)
    print(f"生成区间共 {item['length']} 帧，使用从 {item['head']} 到 {item['length']-item['tail']-1} 帧。未提交任务。")
    return path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("kit", type=Path, help="含 control.json 的目录")
    ap.add_argument("--comfy", type=Path, help="本地 ComfyUI 根目录")
    ap.add_argument("--models", type=Path, help="自定义 models 根目录")
    ap.add_argument("--cache", type=Path, help="本地或已挂载的持久化权重目录")
    ap.add_argument("--mode", choices=["audit", "save", "restore"], default="audit")
    ap.add_argument("--stage", metavar="S05", help="显式复制这一个镜头需要的文件")
    ap.add_argument("--variant", choices=["check", "baseline", "dual", "edges", "hands", "face", "paper", "plate"], default="check")
    ap.add_argument("--destination", type=Path, default=Path("prepared"))
    ap.add_argument("--approved-frame", type=Path, help="已核对过的真人定帧")
    ap.add_argument("--candidate", type=Path, help="已对齐的真人候选")
    args = ap.parse_args()
    doc = check_pack(args.kit)
    if args.stage:
        if not args.comfy:
            ap.error("准备工作流时请指定 --comfy")
        stage(args.kit, doc, args.stage, args.variant, args.comfy, args.destination, args.approved_frame, args.candidate)
        return 0
    if args.mode != "audit" and (not args.cache or not (args.comfy or args.models)):
        ap.error("保存或恢复权重需要 --cache 和 --comfy 或 --models")
    if args.models or args.comfy:
        return int(audit(args.kit, args.models or args.comfy / "models", args.cache, args.mode) > 0)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
