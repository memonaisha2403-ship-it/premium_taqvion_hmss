export interface TelemedicineProviderInfo {
  providerId: string;
  providerName: string;
  isMockRoom: boolean;
  notice: string;
}

export interface RoomConnectionParams {
  roomCode: string;
  teleconsultId: string;
  participantRole: 'doctor' | 'patient';
  participantName: string;
  tryLocalMedia?: boolean;
}

export interface RoomRuntimeState {
  connected: boolean;
  roomCode: string;
  participantRole: 'doctor' | 'patient' | null;
  participantName: string;
  audioMuted: boolean;
  cameraOff: boolean;
  remotePeerOnline: boolean;
  recordingActive: boolean;
  localStreamActive: boolean;
  mediaError?: string;
  connectedAt?: string;
}

export interface TelemedicineVideoProvider {
  getProviderInfo(): TelemedicineProviderInfo;
  getState(): RoomRuntimeState;
  connectRoom(params: RoomConnectionParams): Promise<RoomRuntimeState>;
  disconnectRoom(): Promise<RoomRuntimeState>;
  setAudioMuted(muted: boolean): RoomRuntimeState;
  setCameraOff(off: boolean): RoomRuntimeState;
  setRecordingActive(active: boolean): RoomRuntimeState;
  getLocalMediaStream(): MediaStream | null;
  subscribe(listener: (state: RoomRuntimeState) => void): () => void;
}

const SIGNAL_CHANNEL = 'taqvion_hms_telemed_signal';

export class MockWebRtcVideoProvider implements TelemedicineVideoProvider {
  private state: RoomRuntimeState = {
    connected: false,
    roomCode: '',
    participantRole: null,
    participantName: '',
    audioMuted: false,
    cameraOff: false,
    remotePeerOnline: false,
    recordingActive: false,
    localStreamActive: false,
  };

  private localStream: MediaStream | null = null;
  private listeners = new Set<(state: RoomRuntimeState) => void>();
  private channel: BroadcastChannel | null = null;

  getProviderInfo(): TelemedicineProviderInfo {
    return {
      providerId: 'taqvion-mock-webrtc-v1',
      providerName: 'MOCK WebRTC Video Room (Simulated Peer Stream)',
      isMockRoom: true,
      notice:
        'MOCK VIDEO ROOM: No external WebRTC TURN/signalling server is attached in this standalone environment. Video/audio feeds remain in browser memory only and are NEVER stored in the HMS database.',
    };
  }

  getState(): RoomRuntimeState {
    return { ...this.state };
  }

  getLocalMediaStream(): MediaStream | null {
    return this.localStream;
  }

  subscribe(listener: (state: RoomRuntimeState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getState();
    this.listeners.forEach((cb) => cb(snap));
  }

  private broadcastSignal(type: 'join' | 'leave' | 'media_state'): void {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    try {
      if (!this.channel) {
        this.channel = new BroadcastChannel(SIGNAL_CHANNEL);
        this.channel.onmessage = (ev) => {
          const msg = ev.data as { roomCode?: string; participantRole?: string; type?: string };
          if (msg?.roomCode === this.state.roomCode && msg.participantRole !== this.state.participantRole) {
            this.state = {
              ...this.state,
              remotePeerOnline: msg.type !== 'leave',
            };
            this.emit();
          }
        };
      }
      this.channel.postMessage({
        type,
        roomCode: this.state.roomCode,
        participantRole: this.state.participantRole,
        ts: Date.now(),
      });
    } catch {
      // Ignore in restricted / headless environments
    }
  }

  async connectRoom(params: RoomConnectionParams): Promise<RoomRuntimeState> {
    let localStreamActive = false;
    let mediaError: string | undefined;

    if (
      params.tryLocalMedia &&
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
    ) {
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        localStreamActive = true;
      } catch {
        mediaError = 'Camera/mic permission unavailable — running in simulated mock video mode.';
        this.localStream = null;
      }
    }

    this.state = {
      connected: true,
      roomCode: params.roomCode,
      participantRole: params.participantRole,
      participantName: params.participantName,
      audioMuted: false,
      cameraOff: false,
      // In standalone single-browser demo mode, peer avatar/feed is simulated online once in room
      remotePeerOnline: true,
      recordingActive: false,
      localStreamActive,
      mediaError,
      connectedAt: new Date().toISOString(),
    };
    this.broadcastSignal('join');
    this.emit();
    return this.getState();
  }

  async disconnectRoom(): Promise<RoomRuntimeState> {
    if (this.localStream) {
      this.localStream.getTracks().forEach((tr) => tr.stop());
      this.localStream = null;
    }
    this.broadcastSignal('leave');
    if (this.channel) {
      try {
        this.channel.close();
      } catch {
        // ignore
      }
      this.channel = null;
    }
    this.state = {
      connected: false,
      roomCode: '',
      participantRole: null,
      participantName: '',
      audioMuted: false,
      cameraOff: false,
      remotePeerOnline: false,
      recordingActive: false,
      localStreamActive: false,
    };
    this.emit();
    return this.getState();
  }

  setAudioMuted(muted: boolean): RoomRuntimeState {
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((tr) => {
        tr.enabled = !muted;
      });
    }
    this.state = { ...this.state, audioMuted: muted };
    this.broadcastSignal('media_state');
    this.emit();
    return this.getState();
  }

  setCameraOff(off: boolean): RoomRuntimeState {
    if (this.localStream) {
      this.localStream.getVideoTracks().forEach((tr) => {
        tr.enabled = !off;
      });
    }
    this.state = { ...this.state, cameraOff: off };
    this.broadcastSignal('media_state');
    this.emit();
    return this.getState();
  }

  setRecordingActive(active: boolean): RoomRuntimeState {
    this.state = { ...this.state, recordingActive: active };
    this.emit();
    return this.getState();
  }
}

export function createTelemedicineVideoProvider(): TelemedicineVideoProvider {
  return new MockWebRtcVideoProvider();
}
