export const MAX_CHUNKED_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
const CHUNK_SIZE = 48 * 1024; // 48 KB raw -> ~64 KB base64 (safe for WebRTC SCTP data channels)

export interface FileTransferProgress {
  transferId: string;
  name: string;
  size: number;
  direction: 'upload' | 'download';
  transferredBytes: number;
  percent: number;
  status: 'transferring' | 'completed' | 'error';
  downloadUrl?: string;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sendFileInChunks(
  file: File,
  sendFrame: (msg: any) => void,
  onProgress: (p: FileTransferProgress) => void
): Promise<string> {
  if (file.size > MAX_CHUNKED_FILE_BYTES) {
    throw new Error('File exceeds the 2 GB P2P transfer limit.');
  }
  const transferId = `FT-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));

  onProgress({
    transferId,
    name: file.name,
    size: file.size,
    direction: 'upload',
    transferredBytes: 0,
    percent: 0,
    status: 'transferring',
  });

  sendFrame({
    channel: 'file-chunk-start',
    payload: {
      transferId,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      totalChunks,
    },
  });

  for (let index = 0; index < totalChunks; index++) {
    const start = index * CHUNK_SIZE;
    const end = Math.min(file.size, start + CHUNK_SIZE);
    const slice = await file.slice(start, end).arrayBuffer();
    const b64 = uint8ToBase64(new Uint8Array(slice));

    sendFrame({
      channel: 'file-chunk-data',
      payload: { transferId, index, data: b64 },
    });

    const transferredBytes = end;
    const percent = file.size > 0 ? Math.min(100, Math.round((transferredBytes / file.size) * 100)) : 100;
    onProgress({
      transferId,
      name: file.name,
      size: file.size,
      direction: 'upload',
      transferredBytes,
      percent,
      status: index + 1 === totalChunks ? 'completed' : 'transferring',
    });

    // Yield periodically to keep WebRTC SCTP buffer healthy on large transfers
    if (index % 8 === 0) {
      await new Promise((r) => setTimeout(r, 4));
    }
  }

  sendFrame({
    channel: 'file-chunk-end',
    payload: { transferId },
  });

  return transferId;
}

export class ChunkedFileReceiver {
  private active = new Map<
    string,
    {
      name: string;
      size: number;
      mimeType: string;
      totalChunks: number;
      chunks: Uint8Array[];
      receivedCount: number;
      receivedBytes: number;
    }
  >();

  handleMessage(
    msg: { channel?: string; payload?: any },
    onProgress: (p: FileTransferProgress) => void
  ): boolean {
    if (msg.channel === 'file-chunk-start' && msg.payload?.transferId) {
      const { transferId, name, size, mimeType, totalChunks } = msg.payload;
      this.active.set(transferId, {
        name: String(name || 'file.bin'),
        size: Number(size || 0),
        mimeType: String(mimeType || 'application/octet-stream'),
        totalChunks: Math.max(1, Number(totalChunks || 1)),
        chunks: new Array(Math.max(1, Number(totalChunks || 1))),
        receivedCount: 0,
        receivedBytes: 0,
      });
      onProgress({
        transferId,
        name: String(name || 'file.bin'),
        size: Number(size || 0),
        direction: 'download',
        transferredBytes: 0,
        percent: 0,
        status: 'transferring',
      });
      return true;
    }

    if (msg.channel === 'file-chunk-data' && msg.payload?.transferId) {
      const state = this.active.get(msg.payload.transferId);
      if (!state) return true;
      const idx = Number(msg.payload.index);
      const bytes = base64ToUint8(String(msg.payload.data || ''));
      state.chunks[idx] = bytes;
      state.receivedCount++;
      state.receivedBytes += bytes.byteLength;
      const percent =
        state.size > 0
          ? Math.min(99, Math.round((state.receivedBytes / state.size) * 100))
          : Math.round((state.receivedCount / state.totalChunks) * 100);
      onProgress({
        transferId: msg.payload.transferId,
        name: state.name,
        size: state.size,
        direction: 'download',
        transferredBytes: state.receivedBytes,
        percent,
        status: 'transferring',
      });
      return true;
    }

    if (msg.channel === 'file-chunk-end' && msg.payload?.transferId) {
      const transferId = String(msg.payload.transferId);
      const state = this.active.get(transferId);
      if (!state) return true;
      const validParts = state.chunks.filter(Boolean) as BlobPart[];
      const blob = new Blob(validParts, { type: state.mimeType });
      const downloadUrl = URL.createObjectURL(blob);
      onProgress({
        transferId,
        name: state.name,
        size: state.size,
        direction: 'download',
        transferredBytes: state.size || state.receivedBytes,
        percent: 100,
        status: 'completed',
        downloadUrl,
      });
      this.active.delete(transferId);
      return true;
    }

    return false;
  }
}

export type VideoCodecPreference = 'auto' | 'h264' | 'vp9' | 'av1';

export function applyCodecPreference(
  pc: RTCPeerConnection | undefined,
  codec: VideoCodecPreference
): boolean {
  if (!pc || codec === 'auto') return false;
  try {
    const caps = RTCRtpReceiver.getCapabilities?.('video');
    if (!caps?.codecs?.length) return false;
    const targetMime =
      codec === 'h264' ? 'video/h264' : codec === 'vp9' ? 'video/vp9' : 'video/av1';
    const preferred = caps.codecs.filter((c) => c.mimeType.toLowerCase() === targetMime);
    if (preferred.length === 0) return false;
    const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== targetMime);
    const transceivers = pc.getTransceivers?.() || [];
    for (const t of transceivers) {
      if (t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video') {
        if (typeof (t as any).setCodecPreferences === 'function') {
          (t as any).setCodecPreferences([...preferred, ...rest]);
          return true;
        }
      }
    }
  } catch {
    // Codec preference unsupported in this browser
  }
  return false;
}

export async function applyAdaptiveBitrate(
  pc: RTCPeerConnection | undefined,
  opts: { maxBitrateKbps: number; maxFramerate: number; losslessTextMode?: boolean }
): Promise<boolean> {
  if (!pc) return false;
  try {
    const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
    if (!sender) return false;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = Math.max(250, opts.maxBitrateKbps) * 1000;
    params.encodings[0].maxFramerate = Math.max(5, opts.maxFramerate);
    (params as any).degradationPreference = opts.losslessTextMode
      ? 'maintain-resolution'
      : 'balanced';
    await sender.setParameters(params);
    return true;
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
