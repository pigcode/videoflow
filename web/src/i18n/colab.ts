import type { Locale } from './locale.ts';

export interface GoogleColabCopy {
  title: string;
  badge: string;
  expandLabel: string;
  collapseLabel: string;
  description: string;
  cliReady: string;
  cliChecking: string;
  cliMissing: string;
  sshMissing: string;
  installLabel: string;
  refreshLabel: string;
  rateLabel: (rate: number) => string;
  engineLabel: string;
  engineComfy: string;
  engineSglang: string;
  engineTela: string;
  sessionsTitle: string;
  noSessions: string;
  webBadge: string;
  forwardedLabel: string;
  connectBtn: string;
  connectingBtn: string;
  disconnectBtn: string;
  stopBtn: string;
  newSessionTitle: string;
  sessionNameLabel: string;
  sessionNamePlaceholder: string;
  gpuTierLabel: string;
  highMemLabel: string;
  allocateAndConnectBtn: string;
  allocatingBtn: string;
  connectedToast: string;
  disconnectedToast: string;
  stoppedToast: string;
  failedToast: string;
}

const GOOGLE_COLAB_COPY: Record<Locale, GoogleColabCopy> = {
  'zh-CN': {
    title: 'Google Colab GPU 算力',
    badge: 'SSH 隧道',
    expandLabel: '展开',
    collapseLabel: '收起',
    description:
      '通过本机 google-colab-cli 与 SSH 端口转发接入 Colab GPU（或安全挂载网页已分配运行时），并自动绑定为本地 MiniMax H3 推理端点。',
    cliReady: 'CLI 已就绪',
    cliChecking: '正在检测 google-colab-cli...',
    cliMissing: '未检测到 google-colab-cli',
    sshMissing: '未检测到系统 ssh',
    installLabel: '安装命令：',
    refreshLabel: '刷新',
    rateLabel: (rate) => `${rate.toFixed(2)} CU/h`,
    engineLabel: '远端推理引擎',
    engineComfy: 'ComfyUI (:8188)',
    engineSglang: 'SGLang (:30000)',
    engineTela: 'Tela (:8765)',
    sessionsTitle: '当前会话与网页运行时',
    noSessions: '暂无活跃的 Colab 会话，可在下方申请或先在 Colab 网页启动运行时后刷新。',
    webBadge: '网页 GPU',
    forwardedLabel: '已转发',
    connectBtn: '连接并绑定',
    connectingBtn: '连接中...',
    disconnectBtn: '断开隧道',
    stopBtn: '释放 GPU',
    newSessionTitle: '新建 CLI GPU 会话',
    sessionNameLabel: '会话名称',
    sessionNamePlaceholder: 'otv-gpu',
    gpuTierLabel: 'GPU 机型',
    highMemLabel: '高内存',
    allocateAndConnectBtn: '申请并连接',
    allocatingBtn: '申请中...',
    connectedToast: '已连接 Colab GPU 并绑定推理端点',
    disconnectedToast: '已断开 Colab SSH 转发',
    stoppedToast: '已请求释放 Colab GPU 会话',
    failedToast: 'Colab 操作失败',
  },
  'en-US': {
    title: 'Google Colab GPU',
    badge: 'SSH Tunnel',
    expandLabel: 'Show',
    collapseLabel: 'Hide',
    description:
      'Attach Colab GPUs via google-colab-cli and loopback SSH port forwarding (or safely mount browser-allocated runtimes), then auto-bind them as the local MiniMax H3 endpoint.',
    cliReady: 'CLI Ready',
    cliChecking: 'Checking google-colab-cli...',
    cliMissing: 'google-colab-cli not found',
    sshMissing: 'ssh binary not found',
    installLabel: 'Install:',
    refreshLabel: 'Refresh',
    rateLabel: (rate) => `${rate.toFixed(2)} CU/hr`,
    engineLabel: 'Remote Engine',
    engineComfy: 'ComfyUI (:8188)',
    engineSglang: 'SGLang (:30000)',
    engineTela: 'Tela (:8765)',
    sessionsTitle: 'Active Sessions & Web Runtimes',
    noSessions: 'No active Colab sessions yet. Allocate one below or start a runtime in Colab Web and refresh.',
    webBadge: 'Web GPU',
    forwardedLabel: 'Forwarded',
    connectBtn: 'Connect & Bind',
    connectingBtn: 'Connecting...',
    disconnectBtn: 'Disconnect Tunnel',
    stopBtn: 'Stop GPU',
    newSessionTitle: 'New CLI GPU Session',
    sessionNameLabel: 'Session Name',
    sessionNamePlaceholder: 'otv-gpu',
    gpuTierLabel: 'GPU Tier',
    highMemLabel: 'High RAM',
    allocateAndConnectBtn: 'Allocate & Connect',
    allocatingBtn: 'Allocating...',
    connectedToast: 'Connected Colab GPU and bound inference endpoint',
    disconnectedToast: 'Disconnected Colab SSH tunnel',
    stoppedToast: 'Requested Colab GPU session stop',
    failedToast: 'Colab action failed',
  },
  'ja-JP': {
    title: 'Google Colab GPU',
    badge: 'SSH トンネル',
    expandLabel: '表示',
    collapseLabel: '折りたたむ',
    description:
      'google-colab-cli と SSH ポート転送で Colab GPU（またはブラウザで割り当て済みのランタイム）を接続し、ローカル MiniMax H3 エンドポイントに自動バインドします。',
    cliReady: 'CLI 準備完了',
    cliChecking: 'google-colab-cli を確認中...',
    cliMissing: 'google-colab-cli が見つかりません',
    sshMissing: 'ssh が見つかりません',
    installLabel: 'インストール:',
    refreshLabel: '更新',
    rateLabel: (rate) => `${rate.toFixed(2)} CU/h`,
    engineLabel: 'リモートエンジン',
    engineComfy: 'ComfyUI (:8188)',
    engineSglang: 'SGLang (:30000)',
    engineTela: 'Tela (:8765)',
    sessionsTitle: 'アクティブセッションと Web ランタイム',
    noSessions: 'アクティブな Colab セッションはありません。下で作成するか、Colab Web で起動して更新してください。',
    webBadge: 'Web GPU',
    forwardedLabel: '転送済み',
    connectBtn: '接続してバインド',
    connectingBtn: '接続中...',
    disconnectBtn: 'トンネル切断',
    stopBtn: 'GPU 停止',
    newSessionTitle: '新規 CLI GPU セッション',
    sessionNameLabel: 'セッション名',
    sessionNamePlaceholder: 'otv-gpu',
    gpuTierLabel: 'GPU 種別',
    highMemLabel: 'ハイメモリ',
    allocateAndConnectBtn: '割り当てて接続',
    allocatingBtn: '割り当て中...',
    connectedToast: 'Colab GPU に接続し推論エンドポイントをバインドしました',
    disconnectedToast: 'Colab SSH トンネルを切断しました',
    stoppedToast: 'Colab GPU セッションの停止を要求しました',
    failedToast: 'Colab 操作に失敗しました',
  },
  'ko-KR': {
    title: 'Google Colab GPU',
    badge: 'SSH 터널',
    expandLabel: '펼치기',
    collapseLabel: '접기',
    description:
      'google-colab-cli 및 SSH 포트 포워딩으로 Colab GPU(또는 브라우저에서 할당한 런타임)에 연결하고 로컬 MiniMax H3 엔드포인트에 자동 바인딩합니다.',
    cliReady: 'CLI 준비됨',
    cliChecking: 'google-colab-cli 확인 중...',
    cliMissing: 'google-colab-cli 없음',
    sshMissing: 'ssh 없음',
    installLabel: '설치:',
    refreshLabel: '새로고침',
    rateLabel: (rate) => `${rate.toFixed(2)} CU/h`,
    engineLabel: '원격 엔진',
    engineComfy: 'ComfyUI (:8188)',
    engineSglang: 'SGLang (:30000)',
    engineTela: 'Tela (:8765)',
    sessionsTitle: '활성 세션 및 웹 런타임',
    noSessions: '활성 Colab 세션이 없습니다. 아래에서 할당하거나 Colab 웹에서 시작한 후 새로고침하세요.',
    webBadge: '웹 GPU',
    forwardedLabel: '포워딩됨',
    connectBtn: '연결 및 바인딩',
    connectingBtn: '연결 중...',
    disconnectBtn: '터널 해제',
    stopBtn: 'GPU 중지',
    newSessionTitle: '새 CLI GPU 세션',
    sessionNameLabel: '세션 이름',
    sessionNamePlaceholder: 'otv-gpu',
    gpuTierLabel: 'GPU 유형',
    highMemLabel: '고메모리',
    allocateAndConnectBtn: '할당 및 연결',
    allocatingBtn: '할당 중...',
    connectedToast: 'Colab GPU에 연결하고 추론 엔드포인트를 바인딩했습니다',
    disconnectedToast: 'Colab SSH 터널을 해제했습니다',
    stoppedToast: 'Colab GPU 세션 중지를 요청했습니다',
    failedToast: 'Colab 작업에 실패했습니다',
  },
};

export function getGoogleColabCopy(locale: Locale): GoogleColabCopy {
  return GOOGLE_COLAB_COPY[locale] ?? GOOGLE_COLAB_COPY['en-US'];
}
