import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  PhoneOff,
  RefreshCw,
  UserRound,
  Video,
  VideoOff,
} from 'lucide-react';
import { doctorMeetingLinksClient } from '../../api/doctorMeetingLinksClient';
import { Button, StatusChip } from '../ui';

export interface BuiltInVideoRoomProps {
  role: 'doctor' | 'patient';
  participantName: string;
  counterpartyName: string;
  teleconsultId?: string;
  hospitalId?: string;
  publicToken?: string;
  externalFallbackUrl?: string;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onLeave?: () => void;
  onEndConsultation?: () => void;
  onStatusChange?: (status: 'joining' | 'waiting' | 'connecting' | 'connected' | 'error') => void;
}

type ConnState = 'joining' | 'waiting' | 'connecting' | 'connected' | 'error';

export function BuiltInVideoRoom({
  role,
  participantName,
  counterpartyName,
  teleconsultId,
  hospitalId,
  publicToken,
  externalFallbackUrl,
  fullscreen = false,
  onToggleFullscreen,
  onLeave,
  onEndConsultation,
  onStatusChange,
}: BuiltInVideoRoomProps) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const peerAuthRef = useRef<{
    peerId: string;
    peerSecret: string;
    iceServers: RTCIceServer[];
  } | null>(null);
  const targetPeerIdRef = useRef<string | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const lastSeqRef = useRef<number>(0);
  const pollTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const offeredPeerRef = useRef<string | null>(null);

  const [connState, setConnState] = useState<ConnState>('joining');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [remoteName, setRemoteName] = useState<string>(counterpartyName);
  const [remoteHasStream, setRemoteHasStream] = useState(false);
  const [sessionTick, setSessionTick] = useState(0);

  const updateState = useCallback(
    (next: ConnState) => {
      setConnState(next);
      onStatusChange?.(next);
    },
    [onStatusChange]
  );

  const cleanupPeerOnly = useCallback(() => {
    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // ignore close error
      }
      pcRef.current = null;
    }
    pendingIceRef.current = [];
    offeredPeerRef.current = null;
    setRemoteHasStream(false);
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
  }, []);

  const cleanupAll = useCallback(
    (sendLeave: boolean) => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      const auth = peerAuthRef.current;
      peerAuthRef.current = null;
      if (sendLeave && auth) {
        void doctorMeetingLinksClient
          .rtcSignal({
            teleconsultId,
            hospitalId,
            publicToken,
            peerId: auth.peerId,
            peerSecret: auth.peerSecret,
            type: 'leave',
          })
          .catch(() => {});
      }
      cleanupPeerOnly();
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = null;
      }
      setScreenSharing(false);
    },
    [cleanupPeerOnly, hospitalId, publicToken, teleconsultId]
  );

  const ensurePeerConnection = useCallback(
    (remotePeerId: string) => {
      const auth = peerAuthRef.current;
      if (!auth) return null;
      if (pcRef.current && targetPeerIdRef.current === remotePeerId) {
        return pcRef.current;
      }
      cleanupPeerOnly();
      targetPeerIdRef.current = remotePeerId;
      const pc = new RTCPeerConnection({ iceServers: auth.iceServers });
      pcRef.current = pc;

      const localStream = localStreamRef.current;
      if (localStream) {
        localStream.getTracks().forEach((track) => {
          pc.addTrack(track, localStream);
        });
      }

      pc.onicecandidate = (ev) => {
        if (!ev.candidate || !peerAuthRef.current) return;
        void doctorMeetingLinksClient
          .rtcSignal({
            teleconsultId,
            hospitalId,
            publicToken,
            peerId: peerAuthRef.current.peerId,
            peerSecret: peerAuthRef.current.peerSecret,
            toPeerId: remotePeerId,
            type: 'ice',
            payload: ev.candidate.toJSON(),
          })
          .catch(() => {});
      };

      pc.ontrack = (ev) => {
        const [stream] = ev.streams;
        if (remoteVideoRef.current && stream) {
          remoteVideoRef.current.srcObject = stream;
          setRemoteHasStream(true);
          void remoteVideoRef.current.play().catch(() => {});
        }
        updateState('connected');
      };

      pc.onconnectionstatechange = () => {
        if (!mountedRef.current) return;
        const st = pc.connectionState;
        if (st === 'connected') {
          updateState('connected');
        } else if (st === 'connecting' || st === 'new') {
          updateState('connecting');
        } else if (st === 'disconnected' || st === 'failed') {
          setRemoteHasStream(false);
          updateState('waiting');
          offeredPeerRef.current = null;
        } else if (st === 'closed') {
          setRemoteHasStream(false);
        }
      };

      return pc;
    },
    [cleanupPeerOnly, hospitalId, publicToken, teleconsultId, updateState]
  );

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection) => {
    const queued = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const c of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        // ignore stale ICE candidate
      }
    }
  }, []);

  const sendOfferToPeer = useCallback(
    async (remotePeerId: string) => {
      const auth = peerAuthRef.current;
      if (!auth) return;
      const pc = ensurePeerConnection(remotePeerId);
      if (!pc) return;
      // Ensure transceivers exist even if user joined without camera/mic permissions
      if (pc.getTransceivers().length === 0) {
        pc.addTransceiver('audio', { direction: 'recvonly' });
        pc.addTransceiver('video', { direction: 'recvonly' });
      }
      offeredPeerRef.current = remotePeerId;
      updateState('connecting');
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await doctorMeetingLinksClient.rtcSignal({
        teleconsultId,
        hospitalId,
        publicToken,
        peerId: auth.peerId,
        peerSecret: auth.peerSecret,
        toPeerId: remotePeerId,
        type: 'offer',
        payload: offer,
      });
    },
    [ensurePeerConnection, hospitalId, publicToken, teleconsultId, updateState]
  );

  const acquireLocalMedia = useCallback(async () => {
    setMediaNotice(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMediaNotice('Camera and microphone API is unavailable in this browser. You can still listen and rejoin from Chrome or Edge.');
      setCamOff(true);
      setMicMuted(true);
      return null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      localStreamRef.current = stream;
      setCamOff(false);
      setMicMuted(false);
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
        void localVideoRef.current.play().catch(() => {});
      }
      return stream;
    } catch {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        localStreamRef.current = audioOnly;
        setCamOff(true);
        setMicMuted(false);
        setMediaNotice('Camera not detected or blocked — joined with microphone audio.');
        return audioOnly;
      } catch {
        setCamOff(true);
        setMicMuted(true);
        setMediaNotice('Camera & microphone permission denied. Allow access in your browser bar, then click Retry Camera/Mic.');
        return null;
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    let polling = false;

    const start = async () => {
      updateState('joining');
      setErrorMsg(null);
      if (!publicToken && !teleconsultId) {
        setErrorMsg('Consultation room identifier is missing. Please reopen from your appointment card.');
        updateState('error');
        return;
      }

      await acquireLocalMedia();
      if (cancelled) return;

      try {
        const joined = await doctorMeetingLinksClient.rtcJoin({
          teleconsultId,
          hospitalId,
          publicToken,
          displayName: participantName,
        });
        if (cancelled) {
          void doctorMeetingLinksClient
            .rtcSignal({
              teleconsultId,
              hospitalId,
              publicToken,
              peerId: joined.peerId,
              peerSecret: joined.peerSecret,
              type: 'leave',
            })
            .catch(() => {});
          return;
        }
        peerAuthRef.current = {
          peerId: joined.peerId,
          peerSecret: joined.peerSecret,
          iceServers: joined.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }],
        };
        lastSeqRef.current = joined.lastSeq || 0;

        const remotePeer = joined.peers.find((p) => p.role !== role);
        if (remotePeer) {
          setRemoteName(remotePeer.displayName || counterpartyName);
          if (role === 'doctor') {
            await sendOfferToPeer(remotePeer.peerId);
          } else {
            updateState('connecting');
          }
        } else {
          updateState('waiting');
        }

        const runPoll = async () => {
          if (cancelled || polling || !peerAuthRef.current) return;
          polling = true;
          try {
            const auth = peerAuthRef.current;
            const res = await doctorMeetingLinksClient.rtcPoll({
              teleconsultId,
              hospitalId,
              publicToken,
              peerId: auth.peerId,
              peerSecret: auth.peerSecret,
              since: lastSeqRef.current,
            });
            if (cancelled) return;
            lastSeqRef.current = Math.max(lastSeqRef.current, res.lastSeq || 0);

            for (const ev of res.events) {
              if (ev.type === 'leave' && ev.fromPeerId === targetPeerIdRef.current) {
                cleanupPeerOnly();
                targetPeerIdRef.current = null;
                updateState('waiting');
                continue;
              }
              if (ev.type === 'offer' && ev.payload) {
                const pc = ensurePeerConnection(ev.fromPeerId);
                if (!pc) continue;
                try {
                  await pc.setRemoteDescription(new RTCSessionDescription(ev.payload as RTCSessionDescriptionInit));
                  await flushPendingIce(pc);
                  const answer = await pc.createAnswer();
                  await pc.setLocalDescription(answer);
                  await doctorMeetingLinksClient.rtcSignal({
                    teleconsultId,
                    hospitalId,
                    publicToken,
                    peerId: auth.peerId,
                    peerSecret: auth.peerSecret,
                    toPeerId: ev.fromPeerId,
                    type: 'answer',
                    payload: answer,
                  });
                  updateState('connecting');
                } catch {
                  // Wait for next clean offer on reconnect
                }
              } else if (ev.type === 'answer' && ev.payload) {
                const pc = pcRef.current;
                if (!pc) continue;
                try {
                  if (pc.signalingState === 'have-local-offer') {
                    await pc.setRemoteDescription(new RTCSessionDescription(ev.payload as RTCSessionDescriptionInit));
                    await flushPendingIce(pc);
                  }
                } catch {
                  // ignore duplicate answer
                }
              } else if (ev.type === 'ice' && ev.payload) {
                const pc = pcRef.current;
                if (pc && pc.remoteDescription) {
                  try {
                    await pc.addIceCandidate(new RTCIceCandidate(ev.payload as RTCIceCandidateInit));
                  } catch {
                    // ignore stale candidate
                  }
                } else {
                  pendingIceRef.current.push(ev.payload as RTCIceCandidateInit);
                }
              }
            }

            const peerOnline = res.peers.find((p) => p.role !== role);
            if (peerOnline) {
              setRemoteName(peerOnline.displayName || counterpartyName);
              if (role === 'doctor' && offeredPeerRef.current !== peerOnline.peerId) {
                await sendOfferToPeer(peerOnline.peerId);
              }
            } else if (!targetPeerIdRef.current) {
              updateState('waiting');
            }
          } catch (err) {
            const code = (err as { code?: string } | null)?.code;
            const status = (err as { status?: number } | null)?.status;
            if (status === 410 || status === 403 || code === 'ROOM_NOT_FOUND' || code === 'INVALID_PEER') {
              if (pollTimerRef.current !== null) {
                window.clearInterval(pollTimerRef.current);
                pollTimerRef.current = null;
              }
              setErrorMsg(err instanceof Error ? err.message : 'Unable to stay connected to this video room.');
              updateState('error');
            }
          } finally {
            polling = false;
          }
        };

        pollTimerRef.current = window.setInterval(() => {
          void runPoll();
        }, 1200);
      } catch (err) {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to join the consultation room right now.');
        updateState('error');
      }
    };

    void start();
    return () => {
      cancelled = true;
      mountedRef.current = false;
      cleanupAll(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teleconsultId, hospitalId, publicToken, role, sessionTick]);

  const handleToggleMic = () => {
    const stream = localStreamRef.current;
    if (!stream) {
      void acquireLocalMedia();
      return;
    }
    const nextMuted = !micMuted;
    stream.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
  };

  const handleToggleCam = () => {
    const stream = localStreamRef.current;
    if (!stream || stream.getVideoTracks().length === 0) {
      void acquireLocalMedia();
      return;
    }
    const nextOff = !camOff;
    stream.getVideoTracks().forEach((t) => {
      t.enabled = !nextOff;
    });
    setCamOff(nextOff);
  };

  const handleToggleScreenShare = async () => {
    const pc = pcRef.current;
    if (!pc) return;
    if (screenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender && camTrack) {
        await sender.replaceTrack(camTrack);
      }
      if (localVideoRef.current && localStreamRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
      }
      setScreenSharing(false);
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) return;
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = display.getVideoTracks()[0];
      if (!screenTrack) return;
      screenStreamRef.current = display;
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(screenTrack);
      }
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = display;
      }
      screenTrack.onended = () => {
        setScreenSharing(false);
        const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
        if (sender && camTrack) void sender.replaceTrack(camTrack);
        if (localVideoRef.current && localStreamRef.current) {
          localVideoRef.current.srcObject = localStreamRef.current;
        }
      };
      setScreenSharing(true);
    } catch {
      // user cancelled share dialog
    }
  };

  const handleReconnect = () => {
    cleanupAll(true);
    setSessionTick((t) => t + 1);
  };

  const safeExternalUrl =
    externalFallbackUrl && /^https:\/\//i.test(externalFallbackUrl) ? externalFallbackUrl : null;

  const statusChip = (() => {
    if (connState === 'connected') return <StatusChip tone="green" label="Connected — Live Video" />;
    if (connState === 'connecting') return <StatusChip tone="blue" label="Connecting Audio & Video..." />;
    if (connState === 'joining') return <StatusChip tone="blue" label="Entering Video Room..." />;
    if (connState === 'error') return <StatusChip tone="red" label="Connection Issue" />;
    return (
      <StatusChip
        tone="amber"
        label={role === 'doctor' ? 'Waiting for patient to join' : 'Waiting for doctor to join'}
      />
    );
  })();

  return (
    <div className="space-y-3">
      {/* Status & Secondary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {statusChip}
          <span className="inline-flex items-center gap-1 text-slate-600">
            {connState === 'connected' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            ) : connState === 'error' ? (
              <AlertCircle className="h-3.5 w-3.5 text-red-600" />
            ) : (
              <Clock className="h-3.5 w-3.5 text-amber-600" />
            )}
            Built-in Encrypted Video Room (No Login Needed)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onToggleFullscreen && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              onClick={onToggleFullscreen}
            >
              {fullscreen ? 'Exit Full Screen' : 'Full Screen'}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={handleReconnect}
          >
            Reconnect
          </Button>
          {safeExternalUrl && (
            <a
              href={safeExternalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#020B2D] hover:bg-slate-100"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              External Jitsi
            </a>
          )}
        </div>
      </div>

      {mediaNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
          <span>{mediaNotice}</span>
          <Button variant="outline" size="sm" onClick={() => void acquireLocalMedia()}>
            Retry Camera/Mic
          </Button>
        </div>
      )}

      {errorMsg && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
          <span>{errorMsg}</span>
          <Button variant="outline" size="sm" onClick={handleReconnect}>
            Try Again
          </Button>
        </div>
      )}

      {/* Main Video Stage */}
      <div
        className={`relative overflow-hidden rounded-xl border border-slate-300 bg-[#020B2D] ${
          fullscreen ? 'h-[70vh]' : 'h-[400px] sm:h-[460px]'
        }`}
      >
        {/* Remote Video */}
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className={`h-full w-full object-cover ${remoteHasStream ? 'block' : 'hidden'}`}
        />

        {!remoteHasStream && (
          <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center text-white">
            <div className="mb-4 flex h-20 w-20 items-center justify-center rounded-full border border-white/20 bg-white/10">
              <UserRound className="h-10 w-10 text-[#12D9FF]" />
            </div>
            <div className="text-base font-bold">
              {connState === 'error'
                ? 'Unable to connect to the consultation room'
                : connState === 'connecting'
                  ? `Connecting to ${remoteName}...`
                  : role === 'doctor'
                    ? `Waiting for ${remoteName} to join`
                    : `Waiting for ${remoteName} to join`}
            </div>
            <p className="mt-1.5 max-w-md text-xs text-slate-300">
              {connState === 'error'
                ? 'Click Try Again or Reconnect above to re-enter the room.'
                : 'Keep this window open. Live video and audio start automatically as soon as both doctor and patient are inside this room.'}
            </p>
          </div>
        )}

        {/* Remote Label */}
        <div className="absolute left-3 top-3 rounded-md bg-black/55 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-xs">
          {remoteName}
        </div>

        {/* Local Self-View PiP */}
        <div className="absolute bottom-3 right-3 h-28 w-40 overflow-hidden rounded-lg border border-white/30 bg-slate-900 shadow-lg sm:h-32 sm:w-44">
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            className={`h-full w-full object-cover ${camOff && !screenSharing ? 'hidden' : 'block'}`}
          />
          {camOff && !screenSharing && (
            <div className="flex h-full w-full flex-col items-center justify-center text-[10px] text-slate-300">
              <VideoOff className="mb-1 h-4 w-4 text-slate-400" />
              Camera Off
            </div>
          )}
          <div className="absolute bottom-1 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">
            You ({participantName.split(' ')[0]})
          </div>
        </div>
      </div>

      {/* Primary Call Controls */}
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
        <Button
          variant={micMuted ? 'outline' : 'secondary'}
          size="sm"
          leftIcon={micMuted ? <MicOff className="h-4 w-4 text-red-600" /> : <Mic className="h-4 w-4" />}
          onClick={handleToggleMic}
        >
          {micMuted ? 'Unmute Mic' : 'Mute Mic'}
        </Button>
        <Button
          variant={camOff ? 'outline' : 'secondary'}
          size="sm"
          leftIcon={camOff ? <VideoOff className="h-4 w-4 text-red-600" /> : <Video className="h-4 w-4" />}
          onClick={handleToggleCam}
        >
          {camOff ? 'Start Camera' : 'Stop Camera'}
        </Button>
        {typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia) && (
          <Button
            variant={screenSharing ? 'primary' : 'outline'}
            size="sm"
            leftIcon={<MonitorUp className="h-4 w-4" />}
            onClick={() => void handleToggleScreenShare()}
          >
            {screenSharing ? 'Stop Share' : 'Share Screen'}
          </Button>
        )}
        {onLeave && (
          <Button
            variant="outline"
            size="sm"
            leftIcon={<PhoneOff className="h-4 w-4 text-red-600" />}
            onClick={() => {
              cleanupAll(true);
              onLeave();
            }}
          >
            Leave Call
          </Button>
        )}
        {role === 'doctor' && onEndConsultation && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              cleanupAll(true);
              onEndConsultation();
            }}
          >
            End Consultation
          </Button>
        )}
      </div>
    </div>
  );
}
