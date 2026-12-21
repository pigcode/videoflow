import type { ColabDeployPreset } from '../../shared/colab-types.ts';

export interface ColabH3Component {
  subdir: 'vae' | 'text_encoders' | 'diffusion_models' | 'loras' | 'latent_upscale_models' | 'vae_approx';
  filename: string;
  url: string;
  approxBytes: number;
  group: 'core' | 'fl2va' | 'ref2va' | 'yz-ultimate' | 'image-dual';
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
    subdir: 'diffusion_models',
    filename: 'Minimax-h3_Singularity_ref2va_v3_pruned_int8.safetensors',
    url: 'https://huggingface.co/DataifyResearch/Minimax-h3_Singularity_V3/resolve/main/Minimax-h3_Singularity_ref2va_v3_pruned_int8.safetensors',
    approxBytes: 20_967_647_456,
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

export const IMAGE_DUAL_COMPONENTS: readonly ColabH3Component[] = Object.freeze([
  {
    subdir: 'diffusion_models',
    filename: 'moss_image_sft_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/diffusion_models/moss_image_sft_int8_convrot.safetensors',
    approxBytes: 5_413_698_958,
    group: 'image-dual',
  },
  {
    subdir: 'text_encoders',
    filename: 'qwen3.5_9b_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/text_encoders/qwen3.5_9b_int8_convrot.safetensors',
    approxBytes: 9_748_121_532,
    group: 'image-dual',
  },
  {
    subdir: 'vae',
    filename: 'flux2-vae.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/vae/flux2-vae.safetensors',
    approxBytes: 336_211_292,
    group: 'image-dual',
  },
  {
    subdir: 'loras',
    filename: 'kook_moss_sft_guanlan.safetensors',
    url: 'https://huggingface.co/RunningHubAI/rh-kook-moss-sft-lora/resolve/main/KOOK-MOSS-SFT-%E8%A7%82%E6%BE%9C.safetensors',
    approxBytes: 145_157_232,
    group: 'image-dual',
  },
  {
    subdir: 'diffusion_models',
    filename: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors',
    approxBytes: 7_256_787_829,
    group: 'image-dual',
  },
  {
    subdir: 'text_encoders',
    filename: 'qwen3vl_8b_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3vl_8b_int8_convrot.safetensors',
    approxBytes: 9_350_798_360,
    group: 'image-dual',
  },
  {
    subdir: 'vae',
    filename: 'qwen_image_2.1_vae_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors',
    approxBytes: 675_509_688,
    group: 'image-dual',
  },
  {
    subdir: 'loras',
    filename: 'qwen21_consistency_gh_v1.0.safetensors',
    url: 'https://huggingface.co/GooHAI/Qwen-image-2.1_loras/resolve/main/Qwen2.1%20%E4%B8%80%E8%87%B4%E6%80%A7%E6%97%A0%E5%81%8F%E7%A7%BB_GH_V1.0.safetensors',
    approxBytes: 159_436_400,
    group: 'image-dual',
  },
  {
    subdir: 'diffusion_models',
    filename: 'seedvr2_7b_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/diffusion_models/seedvr2_7b_int8_convrot.safetensors',
    approxBytes: 8_334_897_976,
    group: 'image-dual',
  },
  {
    subdir: 'vae',
    filename: 'seedvr2_ema_vae_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/vae/seedvr2_ema_vae_fp16.safetensors',
    approxBytes: 501_324_814,
    group: 'image-dual',
  },
]);

export const IMAGE_DUAL_WORKFLOWS: readonly ColabWorkflowSpec[] = Object.freeze([
  {
    filename: 'moss-image-colab-a100.json',
    url: `${GITHUB_H3_ASSETS_BASE}/workflows/moss-image-colab-a100.json`,
  },
  {
    filename: 'qwen-image-2.1-colab-a100.json',
    url: `${GITHUB_H3_ASSETS_BASE}/workflows/qwen-image-2.1-colab-a100.json`,
  },
]);

export const IMAGE_DUAL_CUSTOM_NODES: readonly ColabCustomNodeSpec[] = Object.freeze([
  { dirName: 'Goohaitools-comfyui', repoUrl: 'https://github.com/goohai/Goohaitools-comfyui.git' },
  {
    dirName: 'ComfyUI-KJNodes',
    repoUrl: 'https://github.com/kijai/ComfyUI-KJNodes.git',
    pipPackages: ['color-matcher', 'matplotlib', 'mss', 'opencv-python-headless'],
  },
]);

function dedupeBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function selectH3ComponentsForPreset(preset: ColabDeployPreset): ColabH3Component[] {
  if (preset === 'image-dual') return [...IMAGE_DUAL_COMPONENTS];
  if (preset === 'all-in-one') {
    return dedupeBy(
      [
        ...RECOMMENDED_H3_COMPONENTS.filter((item) => item.group === 'core'),
        ...YZ_ULTIMATE_EXTRA_COMPONENTS,
        ...IMAGE_DUAL_COMPONENTS,
      ],
      (item) => item.filename,
    );
  }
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
  if (preset === 'image-dual') return [...IMAGE_DUAL_CUSTOM_NODES];
  if (preset === 'all-in-one') {
    return dedupeBy([...YZ_ULTIMATE_CUSTOM_NODES, ...IMAGE_DUAL_CUSTOM_NODES], (item) => item.dirName);
  }
  return preset === 'yz-ultimate' ? [...YZ_ULTIMATE_CUSTOM_NODES] : [];
}

export function selectWorkflowsForPreset(preset: ColabDeployPreset): ColabWorkflowSpec[] {
  if (preset === 'image-dual') return [...IMAGE_DUAL_WORKFLOWS];
  if (preset === 'all-in-one') {
    return dedupeBy([...YZ_ULTIMATE_WORKFLOWS, ...IMAGE_DUAL_WORKFLOWS], (item) => item.filename);
  }
  return preset === 'yz-ultimate' ? [...YZ_ULTIMATE_WORKFLOWS] : [];
}
