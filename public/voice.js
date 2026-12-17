'use strict';

/**
 * 实时语音模块（WebRTC mesh）
 * 依赖宿主页面提供：window.VoiceHost = { send, myId, onError, phaseAlive() }
 * 全连接策略：后加入者向已开麦成员发起 offer，避免双向 glare
 */
(function () {
  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  let enabled = false;        // 本机是否已开麦
  let localStream = null;     // 麦克风流
  let peers = new Map();      // peerId -> RTCPeerConnection
  let remoteStreams = new Map(); // peerId -> MediaStream
  let members = [];           // 房间内开麦成员
  let host = null;

  function init(cfg) { host = cfg; }

  function log(...a) { /* 静默，避免污染用户控制台 */ }

  function canSpeak() {
    return host && host.phaseAlive && host.phaseAlive();
  }

  /** 开麦 */
  async function start() {
    if (enabled) return true;
    if (!canSpeak()) { host.onError && host.onError('只有白天存活时可以开麦'); return false; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      host.onError && host.onError('当前浏览器不支持语音，请用 Chrome 或 Safari 打开');
      return false;
    }
    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (e) {
      const msg = e && e.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在浏览器设置里允许' : '无法访问麦克风';
      host.onError && host.onError(msg);
      return false;
    }
    enabled = true;
    host.send({ type: 'voice-join' });
    return true;
  }

  /** 挂断（关麦 + 断开全部连接） */
  function stop() {
    if (!enabled && peers.size === 0) return;
    enabled = false;
    peers.forEach((pc, id) => closePeer(id));
    peers.clear();
    remoteStreams.clear();
    if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
    members = [];
    try { host.send({ type: 'voice-leave' }); } catch (_) {}
    renderRemoteAudio();
  }

  function closePeer(id) {
    const pc = peers.get(id);
    if (pc) { try { pc.close(); } catch (_) {} peers.delete(id); }
    remoteStreams.delete(id);
    const el = document.getElementById('remote-audio-' + safeId(id));
    if (el) el.remove();
  }

  function safeId(id) { return String(id).replace(/[^a-zA-Z0-9]/g, ''); }

  /** 创建到某成员的连接（由本机发起 offer） */
  async function makeOffer(peerId) {
    if (peers.has(peerId)) return;
    if (peerId === host.myId) return;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    peers.set(peerId, pc);

    if (localStream) localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

    const remote = new MediaStream();
    remoteStreams.set(peerId, remote);
    pc.ontrack = (e) => {
      e.streams[0].getTracks().forEach((t) => remote.addTrack(t));
      renderRemoteAudio();
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        host.send({ type: 'voice-signal', to: peerId, data: { kind: 'ice', candidate: e.candidate.toJSON() } });
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closePeer(peerId);
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      host.send({ type: 'voice-signal', to: peerId, data: { kind: 'offer', sdp: offer } });
    } catch (e) { log('offer 失败', e); closePeer(peerId); }
  }

  /** 收到成员列表：本机开麦时，向所有其他成员发起连接 */
  function onMembers(list) {
    members = list || [];
    if (!enabled) return;
    // 清理已离开的成员
    Array.from(peers.keys()).forEach((id) => {
      if (!members.some((m) => m.id === id)) closePeer(id);
    });
    members.forEach((m) => { if (m.id !== host.myId) makeOffer(m.id); });
  }

  /** 收到信令：offer / answer / ice */
  async function onSignal(from, data) {
    if (!enabled) {
      // 未开麦时不接电话：回绝对方，避免强拉入通话
      if (data.kind === 'offer') host.send({ type: 'voice-signal', to: from, data: { kind: 'reject' } });
      return;
    }
    if (data.kind === 'reject') {
      // 对方没开麦，断开这个 peer，等它开麦后再重连
      closePeer(from);
      return;
    }
    let pc = peers.get(from);
    if (!pc) {
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      peers.set(from, pc);
      if (localStream) localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
      const remote = new MediaStream();
      remoteStreams.set(from, remote);
      pc.ontrack = (e) => {
        e.streams[0].getTracks().forEach((t) => remote.addTrack(t));
        renderRemoteAudio();
      };
      pc.onicecandidate = (e) => {
        if (e.candidate) host.send({ type: 'voice-signal', to: from, data: { kind: 'ice', candidate: e.candidate.toJSON() } });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closePeer(from);
      };
    }
    try {
      if (data.kind === 'offer') {
        await pc.setRemoteDescription(data.sdp);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        host.send({ type: 'voice-signal', to: from, data: { kind: 'answer', sdp: answer } });
      } else if (data.kind === 'answer') {
        await pc.setRemoteDescription(data.sdp);
      } else if (data.kind === 'ice') {
        await pc.addIceCandidate(data.candidate);
      }
    } catch (e) { log('信令处理失败', e); }
  }

  function onPeerLeft(id) { closePeer(id); }

  /** 生成隐藏的 audio 元素播放远端声音 */
  function renderRemoteAudio() {
    let box = document.getElementById('remote-audio-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'remote-audio-box';
      box.style.display = 'none';
      document.body.appendChild(box);
    }
    remoteStreams.forEach((stream, id) => {
      let el = document.getElementById('remote-audio-' + safeId(id));
      if (!el) {
        el = document.createElement('audio');
        el.id = 'remote-audio-' + safeId(id);
        el.autoplay = true;
        el.playsInline = true;
        box.appendChild(el);
      }
      if (el.srcObject !== stream) el.srcObject = stream;
      el.play().catch(() => {});
    });
  }

  /** 静音/取消静音（不挂断） */
  function toggleMute() {
    if (!localStream) return null;
    const track = localStream.getAudioTracks()[0];
    if (!track) return null;
    track.enabled = !track.enabled;
    return track.enabled;
  }

  function isEnabled() { return enabled; }
  function isMuted() {
    if (!localStream) return true;
    const t = localStream.getAudioTracks()[0];
    return t ? !t.enabled : true;
  }
  function peerCount() { return peers.size; }

  window.WerewolfVoice = { init, start, stop, onMembers, onSignal, onPeerLeft, toggleMute, isEnabled, isMuted, peerCount };
})();
