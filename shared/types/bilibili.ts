import type { Track, PlayerState } from "./player";

/** 哔哩Song 播放事件，以操作标识隔离迟到网页事件 */
export interface BilibiliSongEvent {
  token: string;
  trackId: string;
  state: PlayerState | "ended" | "error";
  position: number;
  duration: number;
  seekId?: string;
  seekOrder?: number;
  seekPhase?: "seeking" | "seeked" | "failed";
  buffering?: boolean;
  paused?: boolean;
  reason?: "metadata" | "page-play" | "page-pause" | "page-parameters";
  volume?: number;
  speed?: number;
  buffered?: [number, number][];
  seekable?: [number, number][];
  error?: string;
}

/** 主进程取得的公开曲目信息，只能回写所属播放代次 */
export interface BilibiliSongMetadataEvent {
  token: string;
  generation: number;
  track: Track;
}

/** B 站独立视图状态 */
export interface BilibiliState {
  url: string;
  title: string;
  loading: boolean;
  error: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  visible: boolean;
  /** 页面仍在使用，但画面因应用弹窗暂时让位 */
  occluded: boolean;
  mediaPlaying: boolean;
  songAvailable: boolean;
  songVisible: boolean;
  temporaryDisabled: boolean;
  coreLoaded: boolean;
  coreVersion: string;
  partition: string;
  bounds: { x: number; y: number; width: number; height: number };
  buttonBounds: { x: number; y: number; width: number; height: number } | null;
}

/** 浏览器管理接口，仅向主窗口暴露 */
export interface BilibiliApi {
  onRequest(callback: (request: { track?: Track; error?: string }) => void): () => void;
  song(): Promise<Track>;
  playSong(track: Track, token: string, autoPlay: boolean): Promise<void>;
  controlSong(
    command: "play" | "pause" | "stop" | "seek" | "inspect",
    token: string,
    position?: number,
    seekId?: string,
  ): Promise<{ seekId?: string; seekOrder?: number } | void>;
  onSong(callback: (event: BilibiliSongEvent) => void): () => void;
  onSongMetadata(callback: (event: BilibiliSongMetadataEvent) => void): () => void;
  command(command: string, value?: unknown): Promise<BilibiliState>;
  onState(callback: (state: BilibiliState) => void): () => void;
}
