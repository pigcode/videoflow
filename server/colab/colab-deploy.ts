import type {
  ColabDeployInput,
  ColabDeployMirror,
  ColabDeployPhase,
  ColabDeployPreset,
  ColabDeployStatus,
  ColabExternalEngine,
  ColabSessionInfo,
} from '../../shared/colab-types.ts';

export interface ColabH3Component {
  subdir: 'vae' | 'text_encoders' | 'diffusion_models' | 'loras' | 'latent_upscale_models' | 'vae_approx';
  filename: string;
  url: string;
  approxBytes: number;
  group: 'core' | 'fl2va' | 'ref2va' | 'yz-ultimate';
}

export interface ColabCustomNodeSpec {
  dirName: string;
  repoUrl: string;
  pipPackages?: readonly string[];
}

const GIB = 1024 ** 3;

export const RECOMMENDED_H3_COMPONENTS: readonly ColabH3Component[] = Object.freeze([
  {
    subdir: 'vae',
    filename: 'minimax_h3_audio_vae_fp32.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors',
    approxBytes: Math.round(0.56 * GIB),
    group: 'core',
  },
  {
    subdir: 'vae',
    filename: 'minimax_h3_video_vae_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_int8_convrot.safetensors',
    approxBytes: Math.round(2.62 * GIB),
    group: 'core',
  },
  {
    subdir: 'text_encoders',
    filename: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
    approxBytes: Math.round(25.28 * GIB),
    group: 'core',
  },
  {
    subdir: 'diffusion_models',
    filename: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    approxBytes: Math.round(19.53 * GIB),
    group: 'fl2va',
  },
  {
    subdir: 'loras',
    filename: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/4b53a35191437de05370da548e59aeabe2a5a09a/loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
    approxBytes: Math.round(1.82 * GIB),
    group: 'fl2va',
  },
  {
    subdir: 'diffusion_models',
    filename: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors',
    approxBytes: Math.round(19.53 * GIB),
    group: 'ref2va',
  },
  {
    subdir: 'loras',
    filename: 'minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors',
    url: 'https://huggingface.co/lightx2v/Minimax-h3-Turbo/resolve/main/minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors',
    approxBytes: Math.round(1.82 * GIB),
    group: 'ref2va',
  },
  {
    subdir: 'loras',
    filename: 'minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
    url: 'https://huggingface.co/lightx2v/Minimax-h3-Turbo/resolve/main/minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
    approxBytes: Math.round(1.82 * GIB),
    group: 'ref2va',
  },
]);

export const YZ_ULTIMATE_EXTRA_COMPONENTS: readonly ColabH3Component[] = Object.freeze([
  {
    subdir: 'diffusion_models',
    filename: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
    url: 'https://huggingface.co/smhfacct/Minimax-H3-fl2va-ref2va-hybrid-models/resolve/main/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
    approxBytes: Math.round(19.53 * GIB),
    group: 'yz-ultimate',
  },
  {
    subdir: 'loras',
    filename: 'minimax_h3_dmad_full_dareties_v4_step600_comfy_fro.safetensors',
    url: 'https://huggingface.co/myangaa/DMAD/resolve/main/minimax_h3_dmad_full_dareties_v4_step600_comfy_fro.safetensors',
    approxBytes: Math.round(0.89 * GIB),
    group: 'yz-ultimate',
  },
  {
    subdir: 'latent_upscale_models',
    filename: 'h3_upscaler_lms_v0.1.safetensors',
    url: 'https://huggingface.co/Alissonerdx/Minimax-H3-ComfyUI/resolve/main/latent_upscaler/h3_upscaler_lms_v0.1.safetensors',
    approxBytes: Math.round(0.64 * GIB),
    group: 'yz-ultimate',
  },
  {
    subdir: 'vae_approx',
    filename: 'taeh3.safetensors',
    url: 'https://huggingface.co/Alissonerdx/Minimax-H3-ComfyUI/resolve/main/vae_approx/taeh3.safetensors',
    approxBytes: Math.round(0.01 * GIB),
    group: 'yz-ultimate',
  },
  {
    subdir: 'loras',
    filename: 'H3_Combat_V2.safetensors',
    url: 'https://huggingface.co/JOKER141/MiniMax-H3-Combat-Base-V2/resolve/main/H3_Combat_V2.safetensors',
    approxBytes: Math.round(0.14 * GIB),
    group: 'yz-ultimate',
  },
  {
    subdir: 'loras',
    filename: 'H3_Fight_Flow_V1.safetensors',
    url: 'https://huggingface.co/JOKER141/H3-Fight-Flow-Fight-Interaction-LoRA/resolve/main/H3_Fight_Flow_V1.safetensors',
    approxBytes: Math.round(0.14 * GIB),
    group: 'yz-ultimate',
  },
  {
    subdir: 'loras',
    filename: 'Motion_Repair_V2.safetensors',
    url: 'https://huggingface.co/JOKER141/MiniMax-H3-General-Motion-Continuity-Repair/resolve/main/Motion_Repair_V2.safetensors',
    approxBytes: Math.round(0.14 * GIB),
    group: 'yz-ultimate',
  },
]);

export const YZ_ULTIMATE_CUSTOM_NODES: readonly ColabCustomNodeSpec[] = Object.freeze([
  { dirName: 'comfyui-SelfLift', repoUrl: 'https://github.com/facok/comfyui-SelfLift.git' },
  {
    dirName: 'ComfyUI-KJNodes',
    repoUrl: 'https://github.com/kijai/ComfyUI-KJNodes.git',
    pipPackages: ['color-matcher', 'matplotlib', 'mss', 'opencv-python-headless'],
  },
  {
    dirName: 'ComfyUI-VideoHelperSuite',
    repoUrl: 'https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite.git',
    pipPackages: ['imageio-ffmpeg', 'opencv-python-headless'],
  },
  { dirName: 'Goohaitools-comfyui', repoUrl: 'https://github.com/goohai/Goohaitools-comfyui.git' },
  {
    dirName: 'ComfyUI_Text_Translation',
    repoUrl: 'https://github.com/TFL-TFL/ComfyUI_Text_Translation.git',
    pipPackages: ['translators'],
  },
]);

export function selectH3ComponentsForPreset(preset: ColabDeployPreset): ColabH3Component[] {
  if (preset === 'yz-ultimate') {
    return [
      ...RECOMMENDED_H3_COMPONENTS.filter((item) => item.group === 'core'),
      ...YZ_ULTIMATE_EXTRA_COMPONENTS,
    ];
  }
  return RECOMMENDED_H3_COMPONENTS.filter((item) => {
    if (item.group === 'core') return true;
    if (preset === 'recommended') return true;
    return item.group === preset;
  });
}

export function selectCustomNodesForPreset(preset: ColabDeployPreset): ColabCustomNodeSpec[] {
  return preset === 'yz-ultimate' ? [...YZ_ULTIMATE_CUSTOM_NODES] : [];
}

export function buildRemoteQueueProbePython(remotePort: number): string {
  const safePort = Math.max(1, Math.min(65535, Math.floor(remotePort)));
  return [
    'import json, urllib.request',
    `url = "http://127.0.0.1:${safePort}/queue"`,
    'try:',
    '    with urllib.request.urlopen(url, timeout=3) as r:',
    '        q = json.loads(r.read().decode())',
    '        print("[OTV_QUEUE]", json.dumps({"reachable": True, "running": len(q.get("queue_running", [])), "pending": len(q.get("queue_pending", []))}))',
    'except Exception:',
    '    print("[OTV_QUEUE]", json.dumps({"reachable": False, "running": 0, "pending": 0}))',
  ].join('\n');
}

export function buildRemoteH3DeployPython(opts: {
  preset: ColabDeployPreset;
  mirror: ColabDeployMirror;
}): string {
  const components = selectH3ComponentsForPreset(opts.preset).map((item) => ({
    subdir: item.subdir,
    filename: item.filename,
    url:
      opts.mirror === 'cn'
        ? item.url.replace(/^https:\/\/huggingface\.co\//, 'https://hf-mirror.com/')
        : item.url,
    approx_bytes: item.approxBytes,
    group: item.group,
  }));
  const customNodes = selectCustomNodesForPreset(opts.preset).map((node) => ({
    dir_name: node.dirName,
    repo_url: node.repoUrl,
    pip_packages: [...(node.pipPackages ?? [])],
  }));
  const payloadJson = JSON.stringify({
    preset: opts.preset,
    mirror: opts.mirror,
    components,
    custom_nodes: customNodes,
  });

  return `import glob, importlib.util, json, os, shutil, signal, subprocess, sys, time, urllib.request

CONFIG = json.loads(${JSON.stringify(payloadJson)})
COMFY_PORT = 8188
BASE_URL = f"http://127.0.0.1:{COMFY_PORT}"
DRIVE_CACHES = [
    "/content/drive/MyDrive/opentv_h3_models",
    "/content/drive/MyDrive/videoflow_h3_models",
]

def emit(tag, msg):
    print(f"[{tag}] {msg}", flush=True)

def fetch_json(url, timeout=4):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            if r.status == 200:
                return json.loads(r.read().decode("utf-8", "replace"))
    except Exception:
        return None
    return None

def find_running_comfy_root():
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/cmdline", "rb") as f:
                cmd = f.read().decode("utf-8", "replace")
            if "main.py" not in cmd:
                continue
            cwd = os.readlink(f"/proc/{entry}/cwd")
            if os.path.isfile(os.path.join(cwd, "main.py")) and os.path.isdir(os.path.join(cwd, "models")):
                return cwd
        except Exception:
            continue
    return None

def find_existing_comfy_dirs():
    dirs = []
    for cand in ["/content/ComfyUI", *sorted(glob.glob("/content/*ComfyUI*"))]:
        if os.path.isfile(os.path.join(cand, "main.py")) and os.path.isdir(os.path.join(cand, "models")):
            if cand not in dirs:
                dirs.append(cand)
    return dirs

def find_running_comfy_pid(target_root=None):
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/cmdline", "rb") as f:
                cmd = f.read().decode("utf-8", "replace")
            if "main.py" not in cmd:
                continue
            cwd = os.readlink(f"/proc/{entry}/cwd")
            if os.path.isfile(os.path.join(cwd, "main.py")) and os.path.isdir(os.path.join(cwd, "models")):
                if target_root is None or os.path.realpath(cwd) == os.path.realpath(target_root):
                    return int(entry)
        except Exception:
            continue
    return None

def is_complete_model(path, approx_bytes=0):
    min_bytes = min(1_000_000, max(10_000, int(approx_bytes * 0.5))) if approx_bytes else 1_000_000
    return os.path.isfile(path) and os.path.getsize(path) >= min_bytes and not os.path.exists(path + ".aria2")

def run_checked(cmd, cwd=None, check=True):
    emit("OTV_STEP", "Running: " + " ".join(cmd[:6]))
    return subprocess.run(cmd, cwd=cwd, check=check)

def ensure_apt_tools(tools):
    pkg_map = {"aria2c": "aria2"}
    missing = [pkg_map.get(t, t) for t in tools if shutil.which(t) is None]
    if not missing:
        return
    emit("OTV_STEP", "Installing system tools: " + ", ".join(missing))
    subprocess.run(["apt-get", "-qq", "update"], check=True)
    subprocess.run(["apt-get", "-qq", "install", "-y", *sorted(set(missing))], check=True)

def main():
    emit("OTV_PHASE", "probing")
    gpu_proc = subprocess.run(
        ["nvidia-smi", "--query-gpu=name,memory.total,compute_cap", "--format=csv,noheader"],
        capture_output=True, text=True,
    )
    if gpu_proc.returncode != 0 or not gpu_proc.stdout.strip():
        raise RuntimeError("No NVIDIA GPU detected on this Colab runtime.")
    gpu_line = gpu_proc.stdout.strip().splitlines()[0]
    free_bytes = shutil.disk_usage("/content").free
    emit("OTV_STEP", f"GPU: {gpu_line} | Free disk: {free_bytes / (1024**3):.1f} GiB")

    stats = fetch_json(f"{BASE_URL}/system_stats", timeout=3)
    obj = fetch_json(f"{BASE_URL}/object_info", timeout=10) if stats else None
    server_running = bool(stats and isinstance(stats.get("system", {}).get("comfyui_version"), str))
    comfy_version = stats["system"]["comfyui_version"] if server_running else None
    has_h3_nodes = bool(obj and ("MiniMaxH3ImageToVideo" in obj or "MiniMaxH3ReferenceToVideo" in obj))

    comfy_root = None
    if server_running and has_h3_nodes:
        comfy_root = find_running_comfy_root()
    if not comfy_root:
        existing = find_existing_comfy_dirs()
        comfy_root = existing[0] if existing else "/content/ComfyUI"

    if server_running and has_h3_nodes:
        emit("OTV_STEP", f"Reusing active ComfyUI {comfy_version} at {comfy_root}")
    else:
        emit("OTV_PHASE", "installing_comfy")
        ensure_apt_tools(["git", "aria2c"])
        if not os.path.isfile(os.path.join(comfy_root, "main.py")):
            emit("OTV_STEP", f"Cloning Comfy-Org/ComfyUI into {comfy_root}")
            run_checked(["git", "clone", "--depth", "1", "https://github.com/Comfy-Org/ComfyUI.git", comfy_root])
        if shutil.which("uv") is None:
            run_checked([sys.executable, "-m", "pip", "-q", "install", "uv"])
        run_checked(["uv", "pip", "install", "--system", "-q", "-r", "requirements.txt"], cwd=comfy_root)
        if importlib.util.find_spec("sageattention") is None:
            emit("OTV_STEP", "Attempting optional prebuilt sageattention wheel")
            res = subprocess.run(
                ["uv", "pip", "install", "--system", "-q", "--only-binary=:all:", "sageattention"],
                capture_output=True, text=True,
            )
            if res.returncode == 0:
                emit("OTV_STEP", "Installed prebuilt sageattention wheel")
            else:
                emit("OTV_STEP", "sageattention wheel unavailable; using PyTorch SDPA")

    installed_new_nodes = False
    installed_custom_nodes = []
    if CONFIG.get("custom_nodes"):
        ensure_apt_tools(["git"])
        custom_root = os.path.join(comfy_root, "custom_nodes")
        os.makedirs(custom_root, exist_ok=True)
        pip_pkgs = []
        for node in CONFIG["custom_nodes"]:
            node_dir = os.path.join(custom_root, node["dir_name"])
            if os.path.isdir(node_dir):
                emit("OTV_STEP", f"[skip] custom_node {node['dir_name']}")
            else:
                emit("OTV_STEP", f"Cloning custom_node {node['dir_name']}")
                run_checked(["git", "clone", "--depth", "1", node["repo_url"], node_dir])
                installed_new_nodes = True
            installed_custom_nodes.append(node["dir_name"])
            for pkg in node.get("pip_packages", []):
                if pkg not in pip_pkgs:
                    pip_pkgs.append(pkg)
        if pip_pkgs and installed_new_nodes:
            if shutil.which("uv") is None:
                run_checked([sys.executable, "-m", "pip", "-q", "install", "uv"])
            emit("OTV_STEP", "Installing custom_node packages: " + ", ".join(pip_pkgs))
            run_checked(["uv", "pip", "install", "--system", "-q", *pip_pkgs])

    emit("OTV_PHASE", "downloading_models")
    models_root = os.path.join(comfy_root, "models")
    other_roots = [os.path.join(d, "models") for d in find_existing_comfy_dirs() if d != comfy_root]

    missing_items = []
    for item in CONFIG["components"]:
        dst = os.path.join(models_root, item["subdir"], item["filename"])
        if is_complete_model(dst, item["approx_bytes"]):
            emit("OTV_STEP", f"[skip] {item['filename']}")
            continue
        reused = False
        for sibling in [*other_roots, *DRIVE_CACHES]:
            src = os.path.join(sibling, item["subdir"], item["filename"])
            if is_complete_model(src, item["approx_bytes"]):
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                if src.startswith("/content/drive/"):
                    emit("OTV_STEP", f"[cache] Copying {item['filename']} from Google Drive")
                    shutil.copy2(src, dst)
                else:
                    emit("OTV_STEP", f"[reuse] Linking {item['filename']} from {sibling}")
                    os.symlink(src, dst)
                reused = True
                break
        if not reused:
            missing_items.append(item)

    if missing_items:
        needed_bytes = sum(int(i["approx_bytes"]) for i in missing_items) + 4 * (1024 ** 3)
        free_now = shutil.disk_usage("/content").free
        if free_now < needed_bytes:
            raise RuntimeError(
                f"Insufficient disk space in /content: {free_now/(1024**3):.1f} GiB free, need ~{needed_bytes/(1024**3):.1f} GiB."
            )
        ensure_apt_tools(["aria2c"])
        total = len(missing_items)
        for idx, item in enumerate(missing_items, 1):
            dst_dir = os.path.join(models_root, item["subdir"])
            os.makedirs(dst_dir, exist_ok=True)
            emit("OTV_STEP", f"Downloading ({idx}/{total}) {item['filename']} (~{item['approx_bytes']/(1024**3):.2f} GiB)")
            subprocess.run(
                [
                    "aria2c", "-c", "-x", "16", "-s", "16", "-k", "16M",
                    "--auto-file-renaming=false",
                    "--summary-interval=10",
                    "--console-log-level=warn",
                    "-d", dst_dir,
                    "-o", item["filename"],
                    item["url"],
                ],
                check=True,
            )
            dst_path = os.path.join(dst_dir, item["filename"])
            if not is_complete_model(dst_path, item["approx_bytes"]):
                raise RuntimeError(f"Downloaded file missing or incomplete: {item['filename']}")
            emit("OTV_STEP", f"[done] {item['filename']} ({os.path.getsize(dst_path)/(1024**3):.2f} GiB)")

    if server_running and (installed_new_nodes or (CONFIG["preset"] == "yz-ultimate" and not (obj and "SelfLiftH3Sampler" in obj))):
        q = fetch_json(f"{BASE_URL}/queue", timeout=4) or {}
        if len(q.get("queue_running", [])) > 0:
            raise RuntimeError("ComfyUI has an active job; cannot restart to load new custom nodes.")
        pid = find_running_comfy_pid(comfy_root) or find_running_comfy_pid()
        if pid:
            emit("OTV_STEP", f"Restarting ComfyUI (pid {pid}) to load custom nodes...")
            os.kill(pid, signal.SIGTERM)
            for _ in range(16):
                if fetch_json(f"{BASE_URL}/system_stats", timeout=1) is None:
                    break
                time.sleep(0.5)
            else:
                os.kill(pid, signal.SIGKILL)
                time.sleep(1)
            server_running = False
            comfy_version = None

    if not server_running:
        emit("OTV_PHASE", "starting_server")
        cmd = [sys.executable, "main.py", "--listen", "127.0.0.1", "--port", str(COMFY_PORT), "--disable-auto-launch"]
        if "T4" in gpu_line.upper():
            cmd.extend(["--use-pytorch-cross-attention", "--fp16-unet", "--fp16-text-enc", "--reserve-vram", "1.5"])
        elif importlib.util.find_spec("sageattention") is not None:
            cmd.append("--use-sage-attention")
        log_path = "/content/opentv-comfyui.log"
        emit("OTV_STEP", f"Starting ComfyUI on 127.0.0.1:{COMFY_PORT} (log: {log_path})")
        with open(log_path, "w") as log_file:
            proc = subprocess.Popen(cmd, cwd=comfy_root, stdout=log_file, stderr=subprocess.STDOUT, start_new_session=True)
        for _ in range(90):
            stats = fetch_json(f"{BASE_URL}/system_stats", timeout=2)
            if stats and isinstance(stats.get("system", {}).get("comfyui_version"), str):
                comfy_version = stats["system"]["comfyui_version"]
                break
            if proc.poll() is not None:
                with open(log_path, "rb") as rf:
                    tail = rf.read()[-1200:].decode("utf-8", "replace")
                raise RuntimeError(f"ComfyUI exited early:\\n{tail}")
            time.sleep(2)
        if not comfy_version:
            raise RuntimeError("Timed out waiting for ComfyUI /system_stats on port 8188.")

    final_obj = fetch_json(f"{BASE_URL}/object_info", timeout=15)
    if not final_obj or not ("MiniMaxH3ImageToVideo" in final_obj or "MiniMaxH3ReferenceToVideo" in final_obj):
        raise RuntimeError("ComfyUI /object_info is missing native MiniMax H3 nodes (requires ComfyUI >= 0.49).")

    if CONFIG["preset"] == "yz-ultimate" and "SelfLiftH3Sampler" not in final_obj:
        raise RuntimeError("ComfyUI /object_info is missing SelfLiftH3Sampler (comfyui-SelfLift failed to load).")

    def read_combo(obj_map, node_name, input_name):
        spec = obj_map.get(node_name, {}).get("input", {}).get("required", {}).get(input_name)
        if isinstance(spec, list) and spec:
            if isinstance(spec[0], list):
                return spec[0]
            if spec[0] == "COMBO" and len(spec) > 1 and isinstance(spec[1], dict) and isinstance(spec[1].get("options"), list):
                return spec[1]["options"]
        return []

    installed_models = []
    for key, input_key in [
        ("UNETLoader", "unet_name"),
        ("LoraLoaderModelOnly", "lora_name"),
        ("CLIPLoader", "clip_name"),
        ("VAELoader", "vae_name"),
        ("SelfLiftH3Sampler", "upscaler_model"),
    ]:
        for entry in read_combo(final_obj, key, input_key):
            if isinstance(entry, str) and entry != "none" and any(t in entry.lower() for t in ("minimax", "qwen3vl", "h3_")):
                installed_models.append(entry)

    result = {
        "ok": True,
        "comfyRoot": comfy_root,
        "comfyVersion": comfy_version,
        "gpu": gpu_line,
        "preset": CONFIG["preset"],
        "installedModels": sorted(set(installed_models)),
        "installedCustomNodes": installed_custom_nodes,
    }
    print("[OTV_DEPLOY_DONE] " + json.dumps(result), flush=True)

main()
`;
}

export interface ColabDeployRunner {
  resolveTargetAssignment(name?: string): Promise<{ safeName: string; gpu: string | null }>;
  execPythonOnSession(opts: {
    name: string;
    pythonSource: string;
    onLine?: (line: string) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<{ stdout: string; stderr: string }>;
  startPortForward(opts: {
    name: string;
    engine?: ColabExternalEngine;
    remotePort?: number;
    ensureSession?: boolean;
    verifyEndpoint?: boolean;
    forceSsh?: boolean;
  }): Promise<ColabSessionInfo>;
}

export interface ColabDeployHooks {
  connectProvider?: (forwardedUrl: string) => Promise<{ ok: boolean; error?: string }>;
  onLine?: (line: string, phase: ColabDeployPhase) => void;
}

const MAX_LOG_LINES = 160;
const VALID_PHASES = new Set<ColabDeployPhase>([
  'idle',
  'probing',
  'installing_comfy',
  'downloading_models',
  'starting_server',
  'connecting_tunnel',
  'ready',
  'failed',
  'cancelled',
]);

export function createIdleDeployStatus(): ColabDeployStatus {
  return {
    active: false,
    phase: 'idle',
    sessionName: null,
    preset: 'recommended',
    mirror: 'default',
    step: '',
    logs: [],
    startedAt: null,
    finishedAt: null,
    error: null,
    forwardedUrl: null,
    providerConnected: false,
  };
}

export class ColabDeployManager {
  private readonly runner: ColabDeployRunner;
  private status: ColabDeployStatus = createIdleDeployStatus();
  private controller: AbortController | null = null;
  private currentTask: Promise<ColabDeployStatus> | null = null;

  constructor(runner: ColabDeployRunner) {
    this.runner = runner;
  }

  getStatus(): ColabDeployStatus {
    return { ...this.status, logs: [...this.status.logs] };
  }

  private pushLog(line: string, hooks?: ColabDeployHooks): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[OTV_PHASE] ')) {
      const nextPhase = trimmed.slice('[OTV_PHASE] '.length).trim() as ColabDeployPhase;
      if (VALID_PHASES.has(nextPhase)) {
        this.status.phase = nextPhase;
      }
      hooks?.onLine?.(trimmed, this.status.phase);
      return;
    }
    if (trimmed.startsWith('[OTV_STEP] ')) {
      const stepText = trimmed.slice('[OTV_STEP] '.length).trim();
      this.status.step = stepText;
      this.status.logs.push(stepText);
    } else if (!trimmed.startsWith('[OTV_DEPLOY_DONE] ')) {
      this.status.logs.push(trimmed);
    }
    if (this.status.logs.length > MAX_LOG_LINES) {
      this.status.logs.splice(0, this.status.logs.length - MAX_LOG_LINES);
    }
    hooks?.onLine?.(trimmed, this.status.phase);
  }

  async startDeploy(input: ColabDeployInput = {}, hooks?: ColabDeployHooks): Promise<ColabDeployStatus> {
    if (this.status.active) {
      return this.getStatus();
    }
    const preset: ColabDeployPreset =
      input.preset === 'fl2va' || input.preset === 'ref2va' || input.preset === 'yz-ultimate'
        ? input.preset
        : 'recommended';
    const mirror: ColabDeployMirror = input.mirror === 'cn' ? 'cn' : 'default';
    const controller = new AbortController();
    this.controller = controller;
    this.status = {
      active: true,
      phase: 'probing',
      sessionName: input.name?.trim() || null,
      preset,
      mirror,
      step: 'Resolving active Colab GPU session...',
      logs: [],
      startedAt: Date.now(),
      finishedAt: null,
      error: null,
      forwardedUrl: null,
      providerConnected: false,
    };

    const run = async (): Promise<ColabDeployStatus> => {
      try {
        const target = await this.runner.resolveTargetAssignment(input.name);
        this.status.sessionName = target.safeName;
        controller.signal.throwIfAborted();

        const pythonSource = buildRemoteH3DeployPython({ preset, mirror });
        let doneJson: { installedModels?: string[] } | null = null;
        const execRes = await this.runner.execPythonOnSession({
          name: target.safeName,
          pythonSource,
          signal: controller.signal,
          timeoutMs: 45 * 60_000,
          onLine: (line) => {
            if (line.trim().startsWith('[OTV_DEPLOY_DONE] ')) {
              const rawJson = line.trim().slice('[OTV_DEPLOY_DONE] '.length);
              try {
                doneJson = JSON.parse(rawJson) as { installedModels?: string[] };
              } catch {
                // fail-open: Ignore malformed trailing summary JSON; phase check below handles completion.
                doneJson = null;
              }
            }
            this.pushLog(line, hooks);
          },
        });
        if (!doneJson) {
          const fallbackLine = execRes.stdout
            .split(/\r?\n/)
            .find((line) => line.trim().startsWith('[OTV_DEPLOY_DONE] '));
          if (fallbackLine) {
            try {
              doneJson = JSON.parse(fallbackLine.trim().slice('[OTV_DEPLOY_DONE] '.length)) as {
                installedModels?: string[];
              };
            } catch {
              // fail-open: Treated as missing completion marker immediately below.
              doneJson = null;
            }
          }
        }
        if (!doneJson) {
          throw new Error('Remote deployment finished without confirmation marker.');
        }
        if (Array.isArray(doneJson.installedModels)) {
          this.status.installedModels = doneJson.installedModels;
        }
        controller.signal.throwIfAborted();

        if (input.autoConnect !== false) {
          this.status.phase = 'connecting_tunnel';
          this.status.step = 'Establishing loopback SSH tunnel to ComfyUI (:8188)...';
          this.pushLog('[OTV_STEP] Establishing loopback SSH tunnel to ComfyUI (:8188)...', hooks);
          const session = await this.runner.startPortForward({
            name: target.safeName,
            engine: 'comfyui',
            remotePort: 8188,
            ensureSession: false,
            verifyEndpoint: true,
            forceSsh: input.forceSsh !== false,
          });
          this.status.forwardedUrl = session.forwardedUrl;
          if (session.forwardedUrl && hooks?.connectProvider) {
            const bound = await hooks.connectProvider(session.forwardedUrl);
            if (!bound.ok) {
              throw new Error(bound.error || 'Failed to bind forwarded Colab endpoint to Local MiniMax H3.');
            }
            this.status.providerConnected = true;
          }
        }

        this.status.phase = 'ready';
        this.status.step = this.status.providerConnected
          ? 'MiniMax H3 deployed and connected to OpenTV.'
          : 'MiniMax H3 deployed on Colab GPU.';
        this.status.finishedAt = Date.now();
        this.status.active = false;
      } catch (err) {
        const cancelled = controller.signal.aborted;
        this.status.active = false;
        this.status.finishedAt = Date.now();
        this.status.phase = cancelled ? 'cancelled' : 'failed';
        this.status.error = cancelled
          ? 'Deployment cancelled. Your Colab GPU runtime was left running.'
          : err instanceof Error
            ? err.message
            : String(err);
        this.status.step = this.status.error;
        this.pushLog(this.status.error, hooks);
      } finally {
        if (this.controller === controller) {
          this.controller = null;
        }
      }
      return this.getStatus();
    };

    this.currentTask = run();
    return this.getStatus();
  }

  async waitForCurrent(): Promise<ColabDeployStatus> {
    if (this.currentTask) {
      return this.currentTask;
    }
    return this.getStatus();
  }

  cancelDeploy(): ColabDeployStatus {
    if (this.controller && !this.controller.signal.aborted) {
      this.controller.abort();
      this.status.phase = 'cancelled';
      this.status.step = 'Cancelling deployment...';
    }
    return this.getStatus();
  }
}
