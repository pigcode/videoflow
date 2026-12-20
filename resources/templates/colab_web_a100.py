"""VideoFlow · 单台 Colab 网页 A100 的环境启动器。不会申请、释放 GPU 或提交作品。"""
import concurrent.futures
import fcntl
import hashlib
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.request

CONTENT = pathlib.Path("/content")
ROOT = CONTENT / "VideoFlow-ComfyUI-0.49.0"
SHA = "81ede5430d11d1b4020e8bf0d84fbf990896696e"
ORIGIN = "https://github.com/Comfy-Org/ComfyUI.git"
BASE = "http://127.0.0.1:8188"
WEIGHTS = [
    {
        "repo": "Comfy-Org/MiniMax-H3",
        "revision": "4b53a35191437de05370da548e59aeabe2a5a09a",
        "path": "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
        "target": "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
        "bytes": 20970379616,
        "sha256": "9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779"
    },
    {
        "repo": "Comfy-Org/MiniMax-H3",
        "revision": "4b53a35191437de05370da548e59aeabe2a5a09a",
        "path": "model_patches/minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors",
        "target": "model_patches/minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors",
        "bytes": 2296635360,
        "sha256": "9c645c0a308c8af361efd43b409710f6f8fec0db297c29503e141a84991fed0c"
    },
    {
        "repo": "Comfy-Org/MiniMax-H3",
        "revision": "4b53a35191437de05370da548e59aeabe2a5a09a",
        "path": "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
        "target": "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
        "bytes": 27141342152,
        "sha256": "bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923"
    },
    {
        "repo": "Comfy-Org/MiniMax-H3",
        "revision": "4b53a35191437de05370da548e59aeabe2a5a09a",
        "path": "vae/minimax_h3_audio_vae_fp32.safetensors",
        "target": "vae/minimax_h3_audio_vae_fp32.safetensors",
        "bytes": 605254808,
        "sha256": "8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48"
    },
    {
        "repo": "Comfy-Org/MiniMax-H3",
        "revision": "4b53a35191437de05370da548e59aeabe2a5a09a",
        "path": "vae/minimax_h3_video_vae_int8_convrot.safetensors",
        "target": "vae/minimax_h3_video_vae_int8_convrot.safetensors",
        "bytes": 2811065184,
        "sha256": "52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e"
    },
    {
        "repo": "lightx2v/Minimax-h3-Turbo",
        "revision": "ff0edf44b7a96e1b1b4a0c84287dfe9f6a7d133e",
        "path": "minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors",
        "target": "loras/minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors",
        "bytes": 1956193000,
        "sha256": "b4da466e43588004097dfbcde245ccc439c34a26bc997cb76a0b53a1d549ea0d"
    },
    {
        "repo": "lightx2v/Minimax-h3-Turbo",
        "revision": "ff0edf44b7a96e1b1b4a0c84287dfe9f6a7d133e",
        "path": "minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors",
        "target": "loras/minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors",
        "bytes": 1956193000,
        "sha256": "e56863a7524e0300729cbb7b64cc8b548d90698c1abbf7d83898b0122fbe1e81"
    }
]


def report(text):
    print("[VideoFlow]", text, flush=True)


def require_a100(name):
    if not re.search(r"\bA100\b", name.upper()):
        raise RuntimeError("当前设备不是 A100。请在 Colab 更改运行时类型，选择 A100 后再启动。")


def get_json(path):
    with urllib.request.urlopen(BASE + path, timeout=5) as response:
        return json.load(response)


def digest(file):
    h = hashlib.sha256()
    with file.open("rb") as source:
        for block in iter(lambda: source.read(8 * 1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def verified(path, item):
    return path.is_file() and path.stat().st_size == item["bytes"] and digest(path) == item["sha256"]


def ensure_file(root, item):
    target = root / "models" / item["target"]
    target.parent.mkdir(parents=True, exist_ok=True)
    if verified(target, item):
        report("校验通过 " + target.name)
        return
    if target.exists():
        raise RuntimeError("已有同名模型校验失败，未覆盖。请先检查 " + target.name)
    shared = CONTENT / "ComfyUI" / "models" / item["target"]
    if shared != target and verified(shared, item):
        os.link(shared, target)
        report("复用 " + target.name)
        return
    tmp = target.with_name(target.name + ".vf-part")
    url = "https://huggingface.co/{repo}/resolve/{revision}/{path}".format(**item)
    report("准备 " + target.name)
    for attempt in range(3):
        if verified(tmp, item):
            os.link(tmp, target)
            tmp.unlink()
            report("就绪 " + target.name)
            return
        if tmp.is_symlink():
            raise RuntimeError("请检查临时文件 " + tmp.name)
        if tmp.is_file() and tmp.stat().st_size >= item["bytes"]:
            tmp.unlink()
        start = tmp.stat().st_size if tmp.is_file() else 0
        cmd = ["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
               "--proto-redir", "=https", "--connect-timeout", "25", "--speed-limit", "16384",
               "--speed-time", "90", "-C", "-", "-o", str(tmp), url]
        status = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
        if status == 33 and start:
            tmp.unlink(missing_ok=True)
        if status:
            time.sleep(2 ** attempt)
    if verified(tmp, item):
        os.link(tmp, target)
        tmp.unlink()
        report("就绪 " + target.name)
        return
    raise RuntimeError("模型下载或校验未完成，请再次运行以续传 " + target.name)


def live():
    with socket.socket() as connection:
        connection.settimeout(2)
        if connection.connect_ex(("127.0.0.1", 8188)) != 0:
            return False
    try:
        state = get_json("/system_stats")
        assert state.get("system", {}).get("comfyui_version")
        require_a100(state["devices"][0]["name"])
        queue = get_json("/queue")
    except Exception as exc:
        raise RuntimeError("8188 已有服务，无法确认是 A100 上的 ComfyUI。未停止其他程序。") from exc
    if queue.get("queue_running") or queue.get("queue_pending"):
        raise RuntimeError("当前 ComfyUI 队列有任务，等待结束后重试。")
    return True


def inspect():
    missing = []
    for folder in sorted({v["target"].split("/")[0] for v in WEIGHTS}):
        files = get_json("/models/" + folder)
        missing.extend(v for v in WEIGHTS if v["target"].startswith(folder + "/")
                       and v["target"].split("/")[-1] not in files)
    return missing


def check_nodes():
    for name in ("MiniMaxH3ReferenceToVideo", "MiniMaxH3AddGuide", "MiniMaxH3FunControlNetApply",
                 "ModelPatchLoader", "LoadVideo", "SaveVideo"):
        if name not in get_json("/object_info/" + name):
            raise RuntimeError("当前 ComfyUI 缺少 " + name + "。请检查版本。")


def prepare():
    try:
        name = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], text=True, timeout=15
        ).strip().splitlines()[0]
    except (OSError, subprocess.SubprocessError, IndexError) as exc:
        raise RuntimeError("未发现 GPU，请在 Colab 网页选择 A100 并连接。") from exc
    require_a100(name)
    report("1/4 已识别 " + name)
    if not CONTENT.is_dir():
        raise RuntimeError("请在 Colab 运行此启动单元。")
    lock = (CONTENT / ".videoflow-a100.lock").open("a")
    try:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        raise RuntimeError("本机正在准备同一环境，请勿重复运行。") from exc
    running = live()
    root = ROOT
    if running:
        check_nodes()
        missing = inspect()
        if not missing:
            report("4/4 复用已有 ComfyUI，已检查 A100、节点与模型列表。VF_A100_READY")
            return
        candidates = [p for p in (ROOT, CONTENT / "ComfyUI") if (p / "main.py").is_file()]
        if len(candidates) != 1:
            raise RuntimeError("运行中的 ComfyUI 目录不唯一，请先确认模型位置。")
        root = candidates[0]
        if not (root / "main.py").is_file():
            raise RuntimeError("运行中的 ComfyUI 目录未知。请保留现有服务并手动指定模型位置。")
    else:
        missing = WEIGHTS
    required = sum(w["bytes"] for w in missing if not any(
        p.is_file() and p.stat().st_size == w["bytes"] for p in
        (root / "models" / w["target"], CONTENT / "ComfyUI" / "models" / w["target"])))
    if shutil.disk_usage(CONTENT).free < required + 4 * 1024**3:
        raise RuntimeError("可用磁盘不足，未清理用户文件。")
    if not running:
        report("2/4 准备独立环境与 ComfyUI 0.49.0")
        if not root.exists():
            subprocess.run(["git", "clone", "-q", "--depth", "1", "--branch", "v0.49.0", ORIGIN, str(root)], check=True)
        head = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
        if head != SHA:
            raise RuntimeError("ComfyUI 版本校验失败，未修改已存在的目录。")
        env = root / ".venv"
        python = str(env / "bin/python")
        if not (env / ".vf-ready").exists() or not pathlib.Path(python).is_file():
            # Colab's system Python may ship without ensurepip. Ask the host's
            # pip to install into the venv while retaining its CUDA-enabled torch.
            subprocess.run([sys.executable, "-m", "venv", "--without-pip", "--system-site-packages", str(env)], check=True)
            cmd = [sys.executable, "-m", "pip", "--python", python, "install", "--quiet",
                   "--no-cache-dir", "-r", str(root / "requirements.txt")]
            subprocess.run(cmd, check=True)
            subprocess.run([python, "-c", "import torch; assert torch.cuda.is_available()"], check=True)
            (env / ".vf-ready").touch()
    report("3/4 核对 H3 及 ControlNet，首次下载约 57.7 GB")
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as workers:
        list(workers.map(lambda w: ensure_file(root, w), missing))
    if not running:
        log = CONTENT / "videoflow-comfy.log"
        report("4/4 启动本地 ComfyUI，仅监听 127.0.0.1:8188")
        with log.open("ab") as fp:
            proc = subprocess.Popen(
                [python, "main.py", "--listen", "127.0.0.1", "--port", "8188",
                 "--disable-auto-launch", "--use-pytorch-cross-attention"],
                cwd=root, stdin=subprocess.DEVNULL, stdout=fp, stderr=subprocess.STDOUT, start_new_session=True)
        for _ in range(120):
            if proc.poll() is not None:
                break
            try:
                if get_json("/system_stats").get("system"):
                    break
            except (OSError, ValueError):
                pass
            time.sleep(2)
        if proc.poll() is not None or not live():
            raise RuntimeError("ComfyUI 未就绪，请查看 /content/videoflow-comfy.log")
    check_nodes()
    if inspect():
        raise RuntimeError("还有模型未被识别，请检查当前 ComfyUI 的模型目录。")
    report("4/4 A100、ComfyUI、H3、ControlNet 已就绪，返回 VideoFlow。VF_A100_READY")


if __name__ == "__main__":
    prepare()
