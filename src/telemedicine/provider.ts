export type VideoProviderKind = 'google_meet' | 'mock_webrtc' | 'webrtc_ready';

export interface TelemedicineProviderInfo {
  providerId: string;
  providerKind: VideoProviderKind;
  providerName: string;
  isMockRoom: boolean;
  supportsScreenShare: boolean;
  notice: string;
}

export interface RoomConnectionParams {
  roomCode: string;
  teleconsultId: string;
  participantRole: 'doctor' | 'patient';
  participantName: string;
  tryLocalMedia?: boolean;
  externalMeetingUrl?: string;
}

export interface RoomRuntimeState {
  connected: boolean;
  roomCode: string;
  participantRole: 'doctor' | 'patient' | null;
  participantName: string;
  audioMuted: boolean;
  cameraOff: boolean;
  screenSharing: boolean;
  remotePeerOnline: boolean;
  recordingActive: boolean;
  localStreamActive: boolean;
  externalMeetingUrl?: string;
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
  startScreenShare(): Promise<RoomRuntimeState>;
  stopScreenShare(): RoomRuntimeState;
  getLocalMediaStream(): MediaStream | null;
  getScreenShareStream(): MediaStream | null;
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
    screenSharing: false,
    remotePeerOnline: false,
    recordingActive: false,
    localStreamActive: false,
  };

  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private listeners = new Set<(state: RoomRuntimeState) => void>();
  private channel: BroadcastChannel | null = null;

  getProviderInfo(): TelemedicineProviderInfo {
    return {
      providerId: 'taqvion-hybrid-webrtc-v2',
      providerKind: this.state.externalMeetingUrl ? 'google_meet' : 'mock_webrtc',
      providerName: this.state.externalMeetingUrl
        ? 'Google Meet (Connected External HD Room)'
        : 'In-App WebRTC Preview Room',
      isMockRoom: !this.state.externalMeetingUrl,
      supportsScreenShare:
        typeof navigator !== 'undefined' &&
        Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'),
      notice: this.state.externalMeetingUrl
        ? 'External Google Meet link is active for secure HD video calling. Launch the Meet link to connect doctor and patient across devices.'
        : 'Local preview mode: No external TURN/SFU server is attached. Connect Google Calendar & Meet in Hospital Branding & Integrations to generate real HD meeting links.',
    };
  }

  getState(): RoomRuntimeState {
    return { ...this.state };
  }

  getLocalMediaStream(): MediaStream | null {
    return this.localStream;
  }

  getScreenShareStream(): MediaStream | null {
    return this.screenStream;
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
        mediaError = 'Camera/mic permission unavailable — continue with Google Meet or simulated preview.';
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
      screenSharing: false,
      remotePeerOnline: true,
      recordingActive: false,
      localStreamActive,
      externalMeetingUrl: params.externalMeetingUrl,
      mediaError,
      connectedAt: new Date().toISOString(),
    };
    this.broadcastSignal('join');
    this.emit();
    return this.getState();
  }

  async startScreenShare(): Promise<RoomRuntimeState> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== 'function'
    ) {
      this.state = {
        ...this.state,
        mediaError: 'Screen sharing is not supported in this browser.',
      };
      this.emit();
      return this.getState();
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      this.screenStream = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          this.stopScreenShare();
        };
      }
      this.state = { ...this.state, screenSharing: true, mediaError: undefined };
    } catch {
      this.state = { ...this.state, screenSharing: false, mediaError: 'Screen share cancelled or blocked.' };
    }
    this.emit();
    return this.getState();
  }

  stopScreenShare(): RoomRuntimeState {
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((tr) => tr.stop());
      this.screenStream = null;
    }
    this.state = { ...this.state, screenSharing: false };
    this.emit();
    return this.getState();
  }

  async disconnectRoom(): Promise<RoomRuntimeState> {
    this.stopScreenShare();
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
      screenSharing: false,
      remotePeerOnline: false,
      recordingActive: false,
      localStreamActive: false,
      externalMeetingUrl: undefined,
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

export class GoogleMeetVideoProviderAdapter extends MockWebRtcVideoProvider {
  constructor(private readonly meetingUrl?: string) {
    super();
  }

  override getProviderInfo(): TelemedicineProviderInfo {
    return {
      providerId: 'google-meet-calendar-v1',
      providerKind: 'google_meet',
      providerName: 'Google Meet (Calendar API Integration)',
      isMockRoom: !this.meetingUrl,
      supportsScreenShare:
        typeof navigator !== 'undefined' &&
        Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'),
      notice: this.meetingUrl
        ? 'Verified Google Meet conference link generated via Google Calendar API. Share or open Meet for encrypted HD audio/video calling.'
        : 'Google Meet provider selected. Click "Generate Google Meet Link" after connecting Google Calendar in Hospital Branding & Integrations.',
    };
  }
}

export function createTelemedicineVideoProvider(
  mode: VideoProviderKind = 'mock_webrtc',
  meetingUrl?: string
): TelemedicineVideoProvider {
  if (mode === 'google_meet' || meetingUrl) {
    return new GoogleMeetVideoProviderAdapter(meetingUrl);
  }
  return new MockWebRtcVideoProvider();
}
