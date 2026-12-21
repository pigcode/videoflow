import type { ColabDeployPreset } from '../../shared/colab-types.ts';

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

export interface ColabWorkflowSpec {
  filename: string;
  url: string;
}

const GITHUB_H3_ASSETS_BASE = 'https://raw.githubusercontent.com/pigcode/videoflow-h3-assets/main';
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
  {
    subdir: 'vae_approx',
    filename: 'taeh3_full.safetensors',
    url: `${GITHUB_H3_ASSETS_BASE}/models/vae_approx/taeh3_full.safetensors`,
    approxBytes: 22_709_752,
    group: 'yz-ultimate',
  },
  {
    subdir: 'loras',
    filename: 'motion_speed_slider_mmh3_v1.1.safetensors',
    url: `${GITHUB_H3_ASSETS_BASE}/models/loras/motion_speed_slider_mmh3_v1.1.safetensors`,
    approxBytes: 187_384,
    group: 'yz-ultimate',
  },
]);

export const YZ_ULTIMATE_WORKFLOWS: readonly ColabWorkflowSpec[] = Object.freeze([
  {
    filename: 'minimax-h3-yz-ultimate-v2-colab-a100.json',
    url: `${GITHUB_H3_ASSETS_BASE}/workflows/minimax-h3-yz-ultimate-v2-colab-a100.json`,
  },
  {
    filename: 'minimax-h3-yz-ultimate-v2.json',
    url: `${GITHUB_H3_ASSETS_BASE}/workflows/minimax-h3-yz-ultimate-v2.json`,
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

export function selectWorkflowsForPreset(preset: ColabDeployPreset): ColabWorkflowSpec[] {
  return preset === 'yz-ultimate' ? [...YZ_ULTIMATE_WORKFLOWS] : [];
}
