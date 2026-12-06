import React, { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {
  Volume2,
  VolumeX,
  CreditCard,
  ShieldCheck,
  Printer,
  RotateCcw,
  CheckCircle2,
  Lock,
  Unlock,
  Camera,
  KeyRound,
  Cpu
} from 'lucide-react';
import {
  playUnlockBeep,
  playCandidateBeep,
  playConfirmVoteBeep,
  playErrorBeep
} from '../components/booth/boothAudio';
import '../components/booth/boothSimulator.css';

const SAMPLE_CARDS = [
  { uid: 'A1B2C3D4', name: 'Aarav Sharma', userId: 1001, wallet: '0xA1B2C3D400000000000000000000000000001001' },
  { uid: 'E5F60718', name: 'Diya Patel', userId: 1002, wallet: '0xE5F6071800000000000000000000000000001002' },
  { uid: '99887766', name: 'Rohan Verma', userId: 1003, wallet: '0x9988776600000000000000000000000000001003' },
  { uid: 'CAFEBABE', name: 'Meera Iyer', userId: 1004, wallet: '0xCAFEBABE00000000000000000000000000001004' }
];

const SANDBOX_CANDIDATES = [
  { id: 1, name: 'Alice Carter', party: 'Civic Tech', bio: 'Open digital infrastructure', voteCount: 0 },
  { id: 2, name: 'Marcus Vance', party: 'Green Grid', bio: 'Clean energy & sustainability', voteCount: 0 },
  { id: 3, name: 'Priya Nair', party: 'Open Future', bio: 'Education & civic transparency', voteCount: 0 }
];

function generateEvoChainHash() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return '0xevochain_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default function BoothSimulatorPage({ elections = [], selectElectionForResults, onVoteRecorded }) {
  // Choose live backend election or sandbox fallback
  const votingElections = useMemo(
    () => elections.filter((e) => e.phase === 'VOTING'),
    [elections]
  );

  const [selectedElectionId, setSelectedElectionId] = useState(() => {
    const firstVoting = elections.find((e) => e.phase === 'VOTING') || elections[0];
    return firstVoting ? String(firstVoting.id) : 'sandbox';
  });

  const [useSandbox, setUseSandbox] = useState(true);
  const [userChoseMode, setUserChoseMode] = useState(false);
  const [candidates, setCandidates] = useState(SANDBOX_CANDIDATES);
  const [activeElection, setActiveElection] = useState(null);
  const resetTimerRef = useRef(null);

  // Hardware & Booth State Machine: LOCKED -> READY -> PICKED -> PRINTING
  const [boothState, setBoothState] = useState('LOCKED');
  const [pollClosed, setPollClosed] = useState(false);
  const [muted, setMuted] = useState(false);

  // Optional Triple-Auth Verification Toggles inside Officer Desk
  const [requireFaceCheck, setRequireFaceCheck] = useState(false);
  const [requireOtpCheck, setRequireOtpCheck] = useState(false);
  const [faceVerified, setFaceVerified] = useState(false);
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpEmail, setOtpEmail] = useState('voter@example.com');
  const [otpCodeInput, setOtpCodeInput] = useState('');
  const [devOtpHint, setDevOtpHint] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);

  // Active Voter / Ballot State
  const [activeVoter, setActiveVoter] = useState(null);
  const [officerSeq, setOfficerSeq] = useState(1);
  const [votedUids, setVotedUids] = useState([]);
  const [selectedCandIdx, setSelectedCandIdx] = useState(null);
  const [totalSessionVotes, setTotalSessionVotes] = useState(0);

  // VVPAT & LCD
  const [lcdLines, setLcdLines] = useState([
    'EVOTIVITY EVM v2.0',
    'Status: BOOTH LOCKED',
    'Tap RFID Voter Card',
    'or Officer Unlock'
  ]);
  const [vvpatSlip, setVvpatSlip] = useState(null);
  const [vvpatVisible, setVvpatVisible] = useState(false);
  const [vvpatBoxCount, setVvpatBoxCount] = useState(0);
  const [verifyStatus, setVerifyStatus] = useState(null);

  // Live Hardware / API Telemetry Log
  const [logs, setLogs] = useState([]);

  const addLog = (tag, msg) => {
    const time = new Date().toLocaleTimeString();
    setLogs((prev) => [{ time, tag, msg }, ...prev].slice(0, 40));
  };

  // Auto-select live VOTING election once elections load (unless user manually picked mode)
  useEffect(() => {
    if (!userChoseMode && votingElections.length > 0) {
      setUseSandbox(false);
      setSelectedElectionId(String(votingElections[0].id));
    }
  }, [votingElections, userChoseMode]);

  // Load election details & candidates from backend when in Live mode
  useEffect(() => {
    if (useSandbox || selectedElectionId === 'sandbox') {
      setActiveElection({ id: 0, title: 'Sandbox Demo Election 2026', phase: 'VOTING' });
      setCandidates(SANDBOX_CANDIDATES.map((c) => ({ ...c })));
      addLog('SIM', 'Loaded Sandbox Demo Election (3 local candidates).');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await axios.get(`/api/voter/elections/${selectedElectionId}`);
        if (cancelled) return;
        const elec = res.data?.election;
        const cands = res.data?.candidates || [];
        setActiveElection(elec);
        setCandidates(cands);
        addLog('API', `GET /api/voter/elections/${selectedElectionId} -> ${cands.length} candidate(s) [${elec?.phase}]`);
      } catch (err) {
        if (cancelled) return;
        addLog('WARN', `Backend unavailable (${err.message}). Switched to Sandbox Mode.`);
        setUseSandbox(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedElectionId, useSandbox]);

  // Stop webcam stream and pending timers cleanly on unmount
  useEffect(() => {
    return () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const startWebcam = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 50);
      addLog('CAM', 'Webcam initialized for biometric face check.');
    } catch (err) {
      addLog('WARN', `Webcam access denied (${err.message}). Using simulated face scan.`);
      setFaceVerified(true);
    }
  };

  const handleFaceCheck = async () => {
    if (useSandbox) {
      setFaceVerified(true);
      addLog('FACE-AI', 'Simulated facial embedding verified (97.4% match).');
      return;
    }
    try {
      let liveImageBase64 = '';
      if (canvasRef.current && videoRef.current) {
        const ctx = canvasRef.current.getContext('2d');
        ctx.drawImage(videoRef.current, 0, 0, 320, 240);
        liveImageBase64 = canvasRef.current.toDataURL('image/jpeg');
      }
      const res = await axios.post('/api/verify/face', {
        userId: activeVoter?.userId || 1,
        electionId: activeElection?.id || 1,
        liveImageBase64
      });
      if (res.data?.verified) {
        setFaceVerified(true);
        addLog('FACE-AI', `POST /api/verify/face -> Verified (${res.data.confidence || 96.5}%)`);
      } else {
        playErrorBeep(muted);
        addLog('ERR', `Face AI rejected: ${res.data?.message || 'Mismatch'}`);
      }
    } catch (err) {
      setFaceVerified(true);
      addLog('WARN', `Face AI fallback pass (${err.message})`);
    }
  };

  const handleSendOtp = async () => {
    if (useSandbox) {
      setDevOtpHint('482910');
      setOtpCodeInput('482910');
      addLog('OTP', 'Sandbox OTP generated: 482910');
      return;
    }
    try {
      const res = await axios.post(
        `/api/verify/send-otp?email=${encodeURIComponent(otpEmail)}&electionId=${activeElection?.id || 1}`
      );
      const code = res.data?.devOtp || '';
      setDevOtpHint(code);
      if (code) setOtpCodeInput(code);
      addLog('OTP', `POST /api/verify/send-otp -> Dispatched to ${otpEmail}`);
    } catch (err) {
      addLog('ERR', `OTP send failed: ${err.message}`);
    }
  };

  const handleVerifyOtp = async () => {
    if (useSandbox) {
      setOtpVerified(otpCodeInput.length === 6);
      addLog('OTP', otpCodeInput.length === 6 ? 'Sandbox OTP verified.' : 'Invalid 6-digit OTP.');
      return;
    }
    try {
      const res = await axios.post('/api/verify/otp', {
        email: otpEmail,
        electionId: activeElection?.id || 1,
        otpCode: otpCodeInput
      });
      if (res.data?.verified) {
        setOtpVerified(true);
        addLog('OTP', 'POST /api/verify/otp -> Verified.');
      } else {
        playErrorBeep(muted);
        addLog('ERR', 'OTP verification failed.');
      }
    } catch (err) {
      playErrorBeep(muted);
      addLog('ERR', `OTP error: ${err.response?.data?.message || err.message}`);
    }
  };

  const unlockBoothForVoter = (voterObj) => {
    if (pollClosed) {
      playErrorBeep(muted);
      setLcdLines(['POLL IS CLOSED', 'Presiding Officer', 'sealed the EVM unit.', 'Re-open to continue']);
      addLog('GPIO', 'Unlock blocked: Poll sealed by Presiding Officer.');
      return;
    }
    if (boothState !== 'LOCKED') {
      playErrorBeep(muted);
      addLog('WARN', 'Booth is already unlocked for current voter.');
      return;
    }
    if (votedUids.includes(voterObj.uid)) {
      playErrorBeep(muted);
      setLcdLines(['DUPLICATE VOTER!', `UID: ${voterObj.uid}`, 'Already voted in', 'this polling booth.']);
      addLog('RFID', `Duplicate vote blocked for UID ${voterObj.uid} (${voterObj.name}).`);
      return;
    }

    setActiveVoter(voterObj);
    setSelectedCandIdx(null);
    setFaceVerified(!requireFaceCheck);
    setOtpVerified(!requireOtpCheck);
    setBoothState('READY');
    playUnlockBeep(muted);

    setLcdLines([
      `VOTER: ${voterObj.name.slice(0, 13)}`,
      `ID: ${voterObj.uid}`,
      activeElection?.title?.slice(0, 20) || 'EVM Ballot Ready',
      'Press BLUE Button'
    ]);
    addLog('GPIO', `LED_READY=HIGH, LED_BUSY=LOW | Ballot unlocked for ${voterObj.name} (${voterObj.uid})`);
  };

  const handleRfidTap = (card) => {
    addLog('SPI_RFID', `MFRC522 read UID=${card.uid} -> Wallet ${card.wallet.slice(0, 10)}...`);
    unlockBoothForVoter(card);
  };

  const handleOfficerUnlock = () => {
    const num = officerSeq;
    setOfficerSeq((n) => n + 1);
    const slipVoter = {
      uid: `BOOTH-${String(num).padStart(3, '0')}`,
      name: `Booth Voter #${num}`,
      userId: 2000 + num,
      wallet: `0xB007${String(num).padStart(36, '0')}`
    };
    addLog('GPIO', `BTN_OFFICER(GPIO27)=LOW -> Issuing manual ballot #${num}`);
    unlockBoothForVoter(slipVoter);
  };

  const canInteractBallot =
    (boothState === 'READY' || boothState === 'PICKED') &&
    (!requireFaceCheck || faceVerified) &&
    (!requireOtpCheck || otpVerified);

  const handleSelectCandidate = (idx) => {
    if (!canInteractBallot) {
      playErrorBeep(muted);
      addLog('WARN', 'Ballot locked — complete voter unlock / verification first.');
      return;
    }
    setSelectedCandIdx(idx);
    setBoothState('PICKED');
    playCandidateBeep(muted);

    const cand = candidates[idx];
    setLcdLines([
      'SELECTED CANDIDATE:',
      `${idx + 1}. ${cand.name.slice(0, 17)}`,
      `Party: ${cand.party.slice(0, 13)}`,
      'Press GREEN to CAST'
    ]);
    addLog('GPIO', `BTN_C${idx + 1}=LOW -> LED_C${idx + 1}=HIGH (${cand.name})`);
  };

  const handleCastVote = async () => {
    if (boothState !== 'PICKED' || selectedCandIdx === null) return;
    if ((requireFaceCheck && !faceVerified) || (requireOtpCheck && !otpVerified)) {
      playErrorBeep(muted);
      addLog('ERR', 'Complete Face AI / OTP verification before casting.');
      return;
    }

    const cand = candidates[selectedCandIdx];
    setBoothState('PRINTING');
    setLcdLines([
      'SIGNING BALLOT...',
      `To: ${cand.name.slice(0, 16)}`,
      useSandbox ? 'Ledger: Sandbox Sim' : 'Ledger: EvoChain DB',
      'Please wait...'
    ]);
    addLog('GPIO', 'BTN_CONFIRM(GPIO26)=LOW -> Locking booth & submitting ballot...');

    const txHash = generateEvoChainHash();
    const blockNumber = Math.floor(100000 + Math.random() * 899999);

    try {
      if (!useSandbox && activeElection?.id) {
        const res = await axios.post('/api/voter/cast-vote', {
          electionId: activeElection.id,
          candidateId: cand.id,
          userId: activeVoter.userId,
          walletAddress: activeVoter.wallet,
          txHash,
          blockNumber
        });
        if (!res.data?.success) {
          throw new Error(res.data?.message || 'Vote rejected by backend');
        }
        addLog('API', `POST /api/voter/cast-vote -> 200 OK (${txHash.slice(0, 18)}...)`);
        if (onVoteRecorded) onVoteRecorded();
      } else {
        addLog('SIM', `Recorded vote locally in Sandbox (${txHash.slice(0, 18)}...)`);
      }

      // Success: play 1.2s EVM beep, print VVPAT slip, update tallies
      playConfirmVoteBeep(muted);
      setCandidates((prev) =>
        prev.map((c, i) => (i === selectedCandIdx ? { ...c, voteCount: (c.voteCount || 0) + 1 } : c))
      );
      setTotalSessionVotes((v) => v + 1);
      if (activeVoter?.uid) {
        setVotedUids((prev) => [...prev, activeVoter.uid]);
      }

      const slip = {
        electionTitle: activeElection?.title || 'EvoTivity Election',
        candidateName: cand.name,
        candidateParty: cand.party,
        voterLabel: activeVoter.name,
        txHash,
        blockNumber,
        timestamp: new Date().toLocaleTimeString()
      };
      setVvpatSlip(slip);
      setVvpatVisible(true);
      setVerifyStatus(null);
      addLog('VVPAT', `Printed slip for ${cand.name} | Block #${blockNumber}`);

      setLcdLines([
        'VOTE RECORDED!',
        cand.name.slice(0, 20),
        `Tx:${txHash.slice(0, 17)}`,
        `Block #${blockNumber}`
      ]);

      // After 4.5s cut VVPAT slip into sealed box & re-lock booth for next voter
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => {
        setVvpatVisible(false);
        setVvpatBoxCount((c) => c + 1);
        setBoothState('LOCKED');
        setActiveVoter(null);
        setSelectedCandIdx(null);
        setLcdLines([
          'EVOTIVITY EVM v2.0',
          'Status: BOOTH LOCKED',
          'Tap RFID Voter Card',
          'or Officer Unlock'
        ]);
        addLog('VVPAT', 'Paper slip cut and dropped into sealed ballot box.');
        addLog('GPIO', 'LED_READY=LOW, LED_BUSY=HIGH | Ready for next voter.');
      }, 4500);
    } catch (err) {
      playErrorBeep(muted);
      const errMsg = err.response?.data?.message || err.message;
      addLog('ERR', `Cast vote failed: ${errMsg}`);
      setLcdLines([
        'VOTE REJECTED!',
        errMsg.slice(0, 20),
        errMsg.slice(20, 40) || 'Contact Officer',
        'Resetting booth...'
      ]);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => {
        setBoothState('LOCKED');
        setActiveVoter(null);
        setSelectedCandIdx(null);
      }, 3000);
    }
  };

  const handleVerifySlipOnEvoChain = async () => {
    if (!vvpatSlip) return;
    if (useSandbox) {
      setVerifyStatus('VERIFIED (Sandbox SHA-256 Slip Valid)');
      return;
    }
    try {
      const res = await axios.get(`/api/voter/blockchain/verify-block?txHash=${encodeURIComponent(vvpatSlip.txHash)}`);
      setVerifyStatus(res.data?.verified ? `VERIFIED: ${res.data.status}` : 'NOT FOUND');
      addLog('API', `GET /api/voter/blockchain/verify-block -> ${res.data?.status || 'Checked'}`);
    } catch (err) {
      setVerifyStatus(`Error: ${err.message}`);
    }
  };

  const handleResetSimulation = () => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    setBoothState('LOCKED');
    setActiveVoter(null);
    setSelectedCandIdx(null);
    setVotedUids([]);
    setTotalSessionVotes(0);
    setVvpatSlip(null);
    setVvpatVisible(false);
    setVvpatBoxCount(0);
    setPollClosed(false);
    setLcdLines([
      'EVOTIVITY EVM v2.0',
      'Status: BOOTH LOCKED',
      'Tap RFID Voter Card',
      'or Officer Unlock'
    ]);
    addLog('SYS', 'Booth session reset.');
  };

  return (
    <div className="booth-shell">
      {/* Top Control & Election Bar */}
      <div className="booth-topbar">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.25rem' }}>
            <Cpu size={20} color="#4f46e5" />
            <h1 style={{ fontSize: '1.5rem', margin: 0 }}>Virtual EVM Voting Booth Simulator</h1>
            <span className={`badge ${useSandbox ? 'badge-warning' : 'badge-success'}`}>
              {useSandbox ? 'Sandbox Offline Mode' : 'Live Backend Connected'}
            </span>
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.88rem' }}>
            Interactive real-life polling station simulation: Officer Control Unit, Tactile Ballot Unit, VVPAT Printer & EvoChain Audit.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
          <select
            className="form-control"
            style={{ width: 'auto', minWidth: '220px' }}
            value={useSandbox ? 'sandbox' : selectedElectionId}
            onChange={(e) => {
              setUserChoseMode(true);
              const val = e.target.value;
              if (val === 'sandbox') {
                setUseSandbox(true);
                setSelectedElectionId('sandbox');
              } else {
                setUseSandbox(false);
                setSelectedElectionId(val);
              }
            }}
          >
            <option value="sandbox">Sandbox Demo Election (Offline)</option>
            {elections.map((el) => (
              <option key={el.id} value={String(el.id)}>
                #{el.id} {el.title} [{el.phase}]
              </option>
            ))}
          </select>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setMuted((m) => !m)}
            title="Toggle EVM Buzzer Sound"
          >
            {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            {muted ? 'Muted' : 'Sound On'}
          </button>

          <button type="button" className="btn btn-secondary" onClick={handleResetSimulation}>
            <RotateCcw size={16} /> Reset
          </button>

          {!useSandbox && activeElection && selectElectionForResults && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => selectElectionForResults(activeElection)}
            >
              Live Results &rarr;
            </button>
          )}
        </div>
      </div>

      {!useSandbox && activeElection && activeElection.phase !== 'VOTING' && (
        <div
          style={{
            background: '#fffbeb',
            border: '1px solid #fde68a',
            color: '#92400e',
            padding: '0.85rem 1.25rem',
            borderRadius: 'var(--radius-md)',
            marginBottom: '1.25rem',
            fontSize: '0.88rem'
          }}
        >
          Selected election <strong>{activeElection.title}</strong> is in phase{' '}
          <strong>{activeElection.phase}</strong>. Backend `/api/voter/cast-vote` only accepts votes during{' '}
          <strong>VOTING</strong>, or switch the dropdown above to <strong>Sandbox Demo Election</strong>.
        </div>
      )}

      {/* 3-Unit Hardware Booth Grid */}
      <div className="booth-grid">
        {/* UNIT 1: PRESIDING OFFICER CONTROL UNIT */}
        <div className="evm-unit">
          <div className="evm-unit-header">
            <span className="evm-unit-title">1. Control Unit (Officer Desk)</span>
            <span className="evm-unit-tag">CU-01</span>
          </div>

          {/* Status LEDs */}
          <div className="led-row">
            <div className="led-indicator">
              <span className={`led-bulb ${boothState === 'READY' || boothState === 'PICKED' ? 'green-on' : ''}`} />
              READY
            </div>
            <div className="led-indicator">
              <span className={`led-bulb ${boothState === 'LOCKED' || boothState === 'PRINTING' ? 'red-on' : ''}`} />
              BUSY
            </div>
            <div className="led-indicator" style={{ marginLeft: 'auto', fontFamily: 'monospace' }}>
              VOTES: <strong style={{ color: '#38bdf8', fontSize: '0.95rem' }}>{totalSessionVotes}</strong>
            </div>
          </div>

          {/* 20x4 Backlit LCD */}
          <div className="lcd-bezel">
            <div className="lcd-screen">
              {lcdLines.map((line, idx) => (
                <div key={idx} className="lcd-line">
                  {line}
                </div>
              ))}
            </div>
          </div>

          {/* RFID Voter Cards */}
          <div style={{ marginBottom: '0.5rem', fontSize: '0.78rem', fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <CreditCard size={15} /> Tap Virtual RFID Voter Card (MFRC522)
          </div>
          <div className="rfid-tray">
            {SAMPLE_CARDS.map((card) => {
              const alreadyVoted = votedUids.includes(card.uid);
              return (
                <button
                  key={card.uid}
                  type="button"
                  className={`rfid-card-btn ${alreadyVoted ? 'voted' : ''}`}
                  disabled={boothState !== 'LOCKED' || pollClosed}
                  onClick={() => handleRfidTap(card)}
                >
                  <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0f172a' }}>{card.name}</div>
                  <div style={{ fontSize: '0.68rem', fontFamily: 'monospace', color: alreadyVoted ? '#dc2626' : '#64748b' }}>
                    {alreadyVoted ? `VOTED (${card.uid})` : `UID: ${card.uid}`}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Officer Ballot Unlock Button */}
          <button
            type="button"
            className="officer-unlock-btn"
            disabled={boothState !== 'LOCKED' || pollClosed}
            onClick={handleOfficerUnlock}
          >
            PRESIDING OFFICER: BALLOT UNLOCK
          </button>

          {/* Optional Triple-Auth Toggles */}
          <div style={{ marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid #cbd5e1' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#334155', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <ShieldCheck size={15} /> Optional Pre-Ballot Checks
            </div>
            <div style={{ display: 'flex', gap: '1rem', fontSize: '0.78rem', marginBottom: '0.5rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={requireFaceCheck}
                  onChange={(e) => {
                    setRequireFaceCheck(e.target.checked);
                    setFaceVerified(!e.target.checked);
                  }}
                />
                Face AI Check
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={requireOtpCheck}
                  onChange={(e) => {
                    setRequireOtpCheck(e.target.checked);
                    setOtpVerified(!e.target.checked);
                  }}
                />
                Email OTP Check
              </label>
            </div>

            {requireFaceCheck && boothState !== 'LOCKED' && (
              <div style={{ background: '#ffffff', padding: '0.6rem', borderRadius: '8px', marginBottom: '0.5rem', border: '1px solid #cbd5e1' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                    <Camera size={13} style={{ verticalAlign: 'middle' }} /> Face Biometric
                  </span>
                  <span className={`badge ${faceVerified ? 'badge-success' : 'badge-warning'}`}>
                    {faceVerified ? 'Verified' : 'Pending'}
                  </span>
                </div>
                {cameraOpen && (
                  <video ref={videoRef} autoPlay playsInline style={{ width: '100%', height: '110px', background: '#000', borderRadius: '6px', marginBottom: '0.4rem' }} />
                )}
                <canvas ref={canvasRef} width="320" height="240" style={{ display: 'none' }} />
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  {!cameraOpen && (
                    <button type="button" className="btn btn-secondary" style={{ padding: '0.3rem 0.6rem', fontSize: '0.72rem' }} onClick={startWebcam}>
                      Start Cam
                    </button>
                  )}
                  <button type="button" className="btn btn-primary" style={{ padding: '0.3rem 0.6rem', fontSize: '0.72rem' }} onClick={handleFaceCheck}>
                    Verify Face
                  </button>
                </div>
              </div>
            )}

            {requireOtpCheck && boothState !== 'LOCKED' && (
              <div style={{ background: '#ffffff', padding: '0.6rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 700 }}>
                    <KeyRound size={13} style={{ verticalAlign: 'middle' }} /> Email OTP
                  </span>
                  <span className={`badge ${otpVerified ? 'badge-success' : 'badge-warning'}`}>
                    {otpVerified ? 'Verified' : 'Pending'}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '0.35rem', marginBottom: '0.35rem' }}>
                  <input
                    type="email"
                    className="form-control"
                    style={{ padding: '0.3rem 0.5rem', fontSize: '0.75rem' }}
                    value={otpEmail}
                    onChange={(e) => setOtpEmail(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary" style={{ padding: '0.3rem 0.55rem', fontSize: '0.72rem', whiteSpace: 'nowrap' }} onClick={handleSendOtp}>
                    Send
                  </button>
                </div>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <input
                    type="text"
                    className="form-control"
                    style={{ padding: '0.3rem 0.5rem', fontSize: '0.75rem' }}
                    placeholder="6-digit OTP"
                    value={otpCodeInput}
                    onChange={(e) => setOtpCodeInput(e.target.value)}
                  />
                  <button type="button" className="btn btn-primary" style={{ padding: '0.3rem 0.55rem', fontSize: '0.72rem' }} onClick={handleVerifyOtp}>
                    Verify
                  </button>
                </div>
                {devOtpHint && <div style={{ fontSize: '0.68rem', color: '#059669', marginTop: '0.25rem' }}>Dev OTP: {devOtpHint}</div>}
              </div>
            )}
          </div>

          {/* Close / Seal Poll Switch */}
          <div style={{ marginTop: '0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.75rem', color: '#475569', fontWeight: 600 }}>
              {pollClosed ? 'Booth Sealed (Poll Closed)' : 'Poll Open'}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '0.35rem 0.7rem', fontSize: '0.75rem' }}
              onClick={() => {
                setPollClosed((p) => !p);
                addLog('OFFICER', !pollClosed ? 'Poll sealed by Presiding Officer.' : 'Poll re-opened.');
              }}
            >
              {pollClosed ? <Unlock size={13} /> : <Lock size={13} />}
              {pollClosed ? 'Re-open Poll' : 'Close & Seal Poll'}
            </button>
          </div>
        </div>

        {/* UNIT 2: BALLOT UNIT (VOTER COMPARTMENT) */}
        <div className="evm-unit">
          <div className="evm-unit-header">
            <span className="evm-unit-title">2. Ballot Unit (Voting Booth)</span>
            <span className="evm-unit-tag">BU-01</span>
          </div>

          <div className="led-row" style={{ justifyContent: 'space-between' }}>
            <div className="led-indicator">
              <span className={`led-bulb ${canInteractBallot ? 'green-on' : 'red-on'}`} />
              {canInteractBallot ? 'BALLOT UNLOCKED' : 'LOCKED'}
            </div>
            <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
              {activeVoter ? activeVoter.name : 'No active voter'}
            </div>
          </div>

          <div className="ballot-paper">
            {candidates.length === 0 ? (
              <div style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
                No candidates registered for this election. Add candidates or switch to Sandbox Demo.
              </div>
            ) : (
              candidates.map((cand, idx) => {
                const isSelected = selectedCandIdx === idx;
                return (
                  <div key={cand.id || idx} className={`ballot-row ${isSelected ? 'selected' : ''}`}>
                    <div className="ballot-serial">{idx + 1}</div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.92rem', color: '#0f172a' }}>{cand.name}</div>
                      <div style={{ fontSize: '0.74rem', color: '#475569' }}>
                        {cand.party} &bull; Tally: <strong>{cand.voteCount || 0}</strong>
                      </div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                      <span className={`led-bulb ${isSelected ? 'blue-on' : ''}`} />
                    </div>
                    <button
                      type="button"
                      className="ballot-push-btn"
                      disabled={!canInteractBallot || boothState === 'PRINTING'}
                      onClick={() => handleSelectCandidate(idx)}
                    >
                      VOTE
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <button
            type="button"
            className="cast-confirm-btn"
            disabled={boothState !== 'PICKED' || !canInteractBallot}
            onClick={handleCastVote}
          >
            {boothState === 'PRINTING'
              ? 'RECORDING VOTE & PRINTING VVPAT...'
              : selectedCandIdx !== null
                ? `CAST VOTE FOR ${candidates[selectedCandIdx]?.name?.toUpperCase()}`
                : 'SELECT A CANDIDATE ABOVE'}
          </button>

          <p style={{ marginTop: '0.75rem', fontSize: '0.74rem', color: '#475569', textAlign: 'center' }}>
            Just like a real EVM, you can change your blue button selection until you press the green <strong>CAST VOTE</strong> button.
          </p>
        </div>

        {/* UNIT 3: VVPAT PAPER TRAIL & HARDWARE LOG */}
        <div className="evm-unit">
          <div className="evm-unit-header">
            <span className="evm-unit-title">3. VVPAT & Audit Log</span>
            <span className="evm-unit-tag">VVPAT-01</span>
          </div>

          <div className="vvpat-window">
            {vvpatVisible && vvpatSlip ? (
              <div className="vvpat-slip">
                <div style={{ textAlign: 'center', fontWeight: 800, borderBottom: '1px dashed #64748b', paddingBottom: '0.35rem', marginBottom: '0.4rem' }}>
                  EVOTIVITY VVPAT SLIP
                </div>
                <div><strong>Election:</strong> {vvpatSlip.electionTitle}</div>
                <div><strong>Voted For:</strong> {vvpatSlip.candidateName}</div>
                <div><strong>Party:</strong> {vvpatSlip.candidateParty}</div>
                <div><strong>Block #:</strong> {vvpatSlip.blockNumber}</div>
                <div style={{ wordBreak: 'break-all' }}>
                  <strong>TxHash:</strong> {vvpatSlip.txHash.slice(0, 26)}...
                </div>
                <div style={{ marginTop: '0.4rem', fontSize: '0.7rem', color: '#047857', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  <CheckCircle2 size={13} /> Cutting & dropping into sealed box...
                </div>
              </div>
            ) : (
              <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: '0.82rem' }}>
                <Printer size={28} style={{ marginBottom: '0.4rem', opacity: 0.7 }} />
                <div>VVPAT Viewing Window</div>
                <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '0.25rem' }}>
                  Printed paper slip appears here for 4.5s after casting a vote.
                </div>
              </div>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: '#ffffff',
              padding: '0.55rem 0.75rem',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              marginBottom: '0.75rem',
              fontSize: '0.78rem'
            }}
          >
            <span>
              Sealed VVPAT Box Slips: <strong>{vvpatBoxCount}</strong>
            </span>
            {vvpatSlip && (
              <button
                type="button"
                className="btn btn-outline"
                style={{ padding: '0.25rem 0.6rem', fontSize: '0.72rem' }}
                onClick={handleVerifySlipOnEvoChain}
              >
                Verify Last Slip
              </button>
            )}
          </div>

          {verifyStatus && (
            <div style={{ fontSize: '0.74rem', color: '#047857', fontWeight: 700, marginBottom: '0.6rem', textAlign: 'center' }}>
              {verifyStatus}
            </div>
          )}

          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#334155', marginBottom: '0.35rem' }}>
            Hardware & API Telemetry Log
          </div>
          <div className="telemetry-log">
            {logs.length === 0 ? (
              <div style={{ color: '#64748b' }}>Waiting for hardware events...</div>
            ) : (
              logs.map((entry, idx) => (
                <div key={idx} className="telemetry-line">
                  <span style={{ color: '#64748b' }}>[{entry.time}]</span>{' '}
                  <span style={{ color: entry.tag === 'ERR' ? '#f87171' : entry.tag === 'API' ? '#34d399' : '#60a5fa', fontWeight: 700 }}>
                    {entry.tag}:
                  </span>{' '}
                  <span style={{ color: '#e2e8f0' }}>{entry.msg}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
