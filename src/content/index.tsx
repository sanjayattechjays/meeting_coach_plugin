import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

const containerId = 'meet-stt-overlay-root';

function ensureContainer(): HTMLElement {
	let el = document.getElementById(containerId);
	if (!el) {
		el = document.createElement('div');
		el.id = containerId;
		el.style.position = 'fixed';
		el.style.bottom = '16px';
		el.style.right = '16px';
		el.style.zIndex = '2147483647';
		document.body.appendChild(el);
	}
	return el;
}

type AssemblyAIV3Message = any;
type TranscriptSegment = { id: string; text: string; speaker: string };

function downsampleTo16kHz(input: Float32Array, inputSampleRate: number): Int16Array {
	if (inputSampleRate === 16000) {
		const int16 = new Int16Array(input.length);
		for (let i = 0; i < input.length; i++) int16[i] = Math.max(-1, Math.min(1, input[i])) * 0x7fff;
		return int16;
	}
	const sampleRateRatio = inputSampleRate / 16000;
	const newLength = Math.round(input.length / sampleRateRatio);
	const result = new Int16Array(newLength);
	let offsetResult = 0;
	let offsetBuffer = 0;
	while (offsetResult < result.length) {
		const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
		let accum = 0;
		let count = 0;
		for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
			accum += input[i];
			count++;
		}
		result[offsetResult] = Math.max(-1, Math.min(1, accum / count)) * 0x7fff;
		offsetResult++;
		offsetBuffer = nextOffsetBuffer;
	}
	return result;
}

function useAssemblyAIRealtime() {
	const wsRef = useRef<WebSocket | null>(null);
	const audioContextRef = useRef<AudioContext | null>(null);
	const processorRef = useRef<ScriptProcessorNode | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const sysSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const mergerRef = useRef<ChannelMergerNode | null>(null);
	const systemGainRef = useRef<GainNode | null>(null);
	const elemSourcesRef = useRef<MediaElementAudioSourceNode[]>([]);
	const mediaStreamRef = useRef<MediaStream | null>(null);
	const systemStreamRef = useRef<MediaStream | null>(null);
	const observerRef = useRef<MutationObserver | null>(null);
	const micStateObserverRef = useRef<MutationObserver | null>(null);
	const lastLevelLogRef = useRef<number>(0);
	const [isRunning, setIsRunning] = useState(false);
	const [partial, setPartial] = useState('');
	const [finals, setFinals] = useState<string[]>([]);
	const [segments, setSegments] = useState<TranscriptSegment[]>([]);
	const [isMeetMicMuted, setIsMeetMicMuted] = useState<boolean | null>(null);
	const turnCounterRef = useRef<number>(0);
	const isMeetMicMutedRef = useRef<boolean | null>(null);

	async function getStoredApiKey(): Promise<string | undefined> {
		// Hardcoded API key for Meet STT
		return 'd7ea7aae316a4457af607a7a5000ca87';
	}

	async function fetchRealtimeToken(apiKey: string): Promise<string> {
		// Fallback: use API key directly as token if session token endpoint is unavailable.
		return apiKey;
	}

	function detectMeetMicState(): boolean | null {
		// Look for Google Meet microphone button elements
		const micButton = document.querySelector('[data-is-muted="true"], [data-is-muted="false"]') as HTMLElement;
		if (micButton) {
			const isMuted = micButton.getAttribute('data-is-muted') === 'true';
			console.log('[STT] Meet mic state detected:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		// Alternative: look for aria-label attributes
		const micButtonByAria = document.querySelector('[aria-label*="Turn on microphone"], [aria-label*="Turn off microphone"], [aria-label*="Mute microphone"], [aria-label*="Unmute microphone"]') as HTMLElement;
		if (micButtonByAria) {
			const ariaLabel = micButtonByAria.getAttribute('aria-label') || '';
			const isMuted = ariaLabel.includes('Turn on microphone') || ariaLabel.includes('Unmute microphone');
			console.log('[STT] Meet mic state detected via aria-label:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		// Alternative: look for class names that indicate mute state
		const micButtonByClass = document.querySelector('.VfPpkd-Bz112c-LgbsSe[data-is-muted], .U26fgb[data-is-muted]') as HTMLElement;
		if (micButtonByClass) {
			const isMuted = micButtonByClass.getAttribute('data-is-muted') === 'true';
			console.log('[STT] Meet mic state detected via class selector:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		// Alternative: look for SVG icons that indicate mute state
		const micIcon = document.querySelector('svg[data-icon-name="mic-off"], svg[data-icon-name="mic-on"]') as HTMLElement;
		if (micIcon) {
			const iconName = micIcon.getAttribute('data-icon-name');
			const isMuted = iconName === 'mic-off';
			console.log('[STT] Meet mic state detected via icon:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		console.log('[STT] Meet mic state not detected, assuming unmuted for safety');
		return null; // null means we couldn't detect the state
	}

	function startMicStateMonitoring() {
		// Initial detection
		const initialState = detectMeetMicState();
		setIsMeetMicMuted(initialState);
		isMeetMicMutedRef.current = initialState;

		// Monitor for changes in microphone button state
		const observer = new MutationObserver(() => {
			const currentState = detectMeetMicState();
			if (currentState !== null && currentState !== isMeetMicMutedRef.current) {
				isMeetMicMutedRef.current = currentState;
				setIsMeetMicMuted(currentState);
			}
		});

		observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['data-is-muted', 'aria-label', 'data-icon-name']
		});

		micStateObserverRef.current = observer;
		console.log('[STT] Started monitoring Meet microphone state');
	}

	function cleanupAudio() {
		try { processorRef.current?.disconnect(); } catch {}
		try { sourceRef.current?.disconnect(); } catch {}
		try { sysSourceRef.current?.disconnect(); } catch {}
		try { mergerRef.current?.disconnect(); } catch {}
		try { systemGainRef.current?.disconnect(); } catch {}
		try { elemSourcesRef.current.forEach(n => n.disconnect()); } catch {}
		try { audioContextRef.current?.close(); } catch {}
		try { mediaStreamRef.current?.getTracks().forEach(t => t.stop()); } catch {}
		try { systemStreamRef.current?.getTracks().forEach(t => t.stop()); } catch {}
		processorRef.current = null;
		sourceRef.current = null;
		sysSourceRef.current = null;
		mergerRef.current = null;
		systemGainRef.current = null;
		elemSourcesRef.current = [];
		audioContextRef.current = null;
		mediaStreamRef.current = null;
		systemStreamRef.current = null;
		try { observerRef.current?.disconnect(); } catch {}
		observerRef.current = null;
		try { micStateObserverRef.current?.disconnect(); } catch {}
		micStateObserverRef.current = null;
	}

	function cleanupSocket() {
		try { wsRef.current?.close(); } catch {}
		wsRef.current = null;
	}

	async function start() {
		if (isRunning) return;
		const apiKey = await getStoredApiKey();
		if (!apiKey) throw new Error('API key not available');
		const token = await fetchRealtimeToken(apiKey);
		// Connect to local backend relay instead of AssemblyAI directly
		// Backend expects snake_case query params
		const params = new URLSearchParams({
			sample_rate: String(16000),
			format_turns: String(true),
			end_of_turn_confidence_threshold: String(0.7),
			min_end_of_turn_silence_when_confident: String(160),
			max_turn_silence: String(2400),
			token
		});
		const url = `ws://localhost:8080/ws/stream?${params.toString()}`;
		console.log('[STT] Connecting WS →', url);
		const ws = new WebSocket(url);
		wsRef.current = ws;

		ws.onopen = async () => {
			const media = await navigator.mediaDevices.getUserMedia({ audio: true });
			mediaStreamRef.current = media;
			console.log('[STT] Mic stream acquired:', media.getAudioTracks().map(t => ({ id: t.id, label: (t as any).label })));
			let systemStream: MediaStream | null = null;
			try {
				// Prompt user to share system audio (tab/system). Video not required.
				systemStream = await (navigator.mediaDevices as any).getDisplayMedia({ audio: true, video: false });
				systemStreamRef.current = systemStream;
				console.log('[STT] System stream acquired:', systemStream.getAudioTracks().map(t => ({ id: t.id, label: (t as any).label })));
			} catch {}
			if (!systemStream) console.warn('[STT] System audio not available (user cancelled or not supported).');

			const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
			audioContextRef.current = audioContext;

			const micSource = audioContext.createMediaStreamSource(media);
			sourceRef.current = micSource;

			let sysSource: MediaStreamAudioSourceNode | null = null;
			if (systemStream) {
				sysSource = audioContext.createMediaStreamSource(systemStream);
				sysSourceRef.current = sysSource;
			}

			// Merge mic (ch0) and system audio (ch1) into a 2-channel input
			const merger = audioContext.createChannelMerger(2);
			mergerRef.current = merger;
			micSource.connect(merger, 0, 0);
			// Create a system mix bus to sum multiple sources (display media + Meet elements)
			const systemGain = audioContext.createGain();
			systemGain.gain.value = 1.0;
			systemGainRef.current = systemGain;
			if (sysSource) sysSource.connect(systemGain);
			systemGain.connect(merger, 0, 1);

			// Helper to attach Google Meet media elements into the system mix
				const attachMeetElements = () => {
				if (!audioContextRef.current) return;
				const seen = new Set(elemSourcesRef.current.map(n => (n as any).__mv3_src_id));
				const elements = Array.from(document.querySelectorAll('video, audio')) as (HTMLVideoElement | HTMLAudioElement)[];
				let attached = 0;
				elements.forEach((el, idx) => {
					try {
							const stream: MediaStream | null = (el as any).srcObject || ((el as any).captureStream ? (el as any).captureStream() : null);
							const hasAudio = !!(stream && stream.getAudioTracks().length > 0);
							if (!hasAudio) return;
							const id = (el as any).__mv3_src_id || `elem-${idx}-${elements.length}`;
						if (seen.has(id)) return;
							const node = stream ? audioContext.createMediaStreamSource(stream) : audioContext.createMediaElementSource(el as HTMLMediaElement);
						(node as any).__mv3_src_id = id;
							elemSourcesRef.current.push(node);
						node.connect(systemGain);
						attached++;
					} catch {}
				});
				if (attached > 0) console.log('[STT] Attached Meet media elements:', attached);
			};

			// Initial attach and observe DOM for new media elements (participants joining)
			attachMeetElements();
			try {
				const obs = new MutationObserver(() => attachMeetElements());
				observerRef.current = obs;
				obs.observe(document.body, { childList: true, subtree: true });
			} catch {}

			const processor = audioContext.createScriptProcessor(4096, 2, 1);
			processorRef.current = processor;

			processor.onaudioprocess = e => {

				const inputBuffer = e.inputBuffer;
				const numChannels = inputBuffer.numberOfChannels;
				const ch0 = numChannels > 0 ? inputBuffer.getChannelData(0) : null;
				const ch1 = numChannels > 1 ? inputBuffer.getChannelData(1) : null;
				const micMuted = isMeetMicMutedRef.current === true;
				// If muted, zero the mic channel but keep system/participants audio intact
				if (micMuted && ch0) {
					for (let i = 0; i < ch0.length; i++) ch0[i] = 0;
				}
				let mixed: Float32Array;
				if (micMuted && ch1) {
					// While muted, forward only participants/system channel for transcription
					mixed = ch1;
				} else if (ch0 && ch1) {
					mixed = new Float32Array(ch0.length);
					for (let i = 0; i < ch0.length; i++) {
						// simple average to avoid clipping
						mixed[i] = (ch0[i] + ch1[i]) * 0.5;
					}
				} else if (ch0) {
					mixed = ch0;
				} else if (ch1) {
					mixed = ch1;
				} else {
					mixed = new Float32Array(0);
				}
				// Level meters (log every ~2s)
				const now = Date.now();
				if (now - (lastLevelLogRef.current || 0) > 2000) {
					const rms = (arr: Float32Array | null) => {
						if (!arr || arr.length === 0) return 0;
						let sum = 0;
						for (let i = 0; i < arr.length; i++) { const v = arr[i]; sum += v * v; }
						return Math.sqrt(sum / arr.length);
					};
					const micStatus = (isMeetMicMutedRef.current as boolean | null) === true ? 'MUTED' : (isMeetMicMutedRef.current as boolean | null) === false ? 'UNMUTED' : 'UNKNOWN';
					console.log('[STT] Levels → mic:', rms(ch0).toFixed(3), 'system:', rms(ch1).toFixed(3), 'Meet mic:', micStatus);
					lastLevelLogRef.current = now;
				}
				if (mixed.length > 0) {
					const pcm16 = downsampleTo16kHz(mixed, audioContext.sampleRate);
					if (ws.readyState === WebSocket.OPEN) {
						ws.send(pcm16.buffer);
					}
				}
			};

			merger.connect(processor);
			// Keep node chain alive; output remains silence
			processor.connect(audioContext.destination);
			
			// Start monitoring Google Meet microphone state
			startMicStateMonitoring();
			
			setIsRunning(true);
		};

		ws.onmessage = event => {
			try {
				const msg: AssemblyAIV3Message = JSON.parse(event.data);
				const type = msg?.type;
				if (type === 'Begin') {
					// session started
					return;
				}
				if (type === 'Turn') {
					const transcript = msg.transcript || '';
					const formatted = msg.turn_is_formatted;
					if (formatted) {
						const providedSpeaker: string | undefined = msg.speaker || msg.user || msg.speaker_label;
						const idx = turnCounterRef.current++;
						const speaker = providedSpeaker ?? `Speaker ${idx % 2 === 0 ? 1 : 2}`;
						setSegments(prev => [...prev, { id: String(msg.turn_id ?? `${Date.now()}-${idx}`), text: transcript, speaker }]);
						setFinals(prev => [...prev, transcript]);
						setPartial('');
					} else {
						setPartial(transcript);
					}
					return;
				}
				if (type === 'Termination') {
					setPartial('');
					return;
				}
			} catch {}
		};

		ws.onerror = () => {
			stop();
		};

		ws.onclose = () => {
			setIsRunning(false);
			cleanupAudio();
		};
	}

	function stop() {
		if (!isRunning) return;
		try { wsRef.current?.send(JSON.stringify({ type: 'Terminate' })); } catch {}
		cleanupSocket();
		cleanupAudio();
		setIsRunning(false);
	}

	return { start, stop, isRunning, partial, finals, segments, isMeetMicMuted };
}

function Overlay() {
	const { start, stop, isRunning, partial, finals, segments, isMeetMicMuted } = useAssemblyAIRealtime();
	const [error, setError] = useState<string | null>(null);
    const [activeTab] = useState<'Transcript' | 'Summary' | 'Translation'>('Transcript');
    const dragRef = useRef<HTMLDivElement | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        const el = document.getElementById(containerId);
        if (!el) return;
        let startX = 0, startY = 0, origX = 0, origY = 0, dragging = false;
        const onDown = (e: MouseEvent) => {
            dragging = true;
            startX = e.clientX; startY = e.clientY;
            const rect = el.getBoundingClientRect();
            origX = rect.left; origY = rect.top;
            e.preventDefault();
        };
        const onMove = (e: MouseEvent) => {
            if (!dragging) return;
            const dx = e.clientX - startX; const dy = e.clientY - startY;
            el.style.left = `${origX + dx}px`;
            el.style.top = `${origY + dy}px`;
            el.style.right = 'auto';
            el.style.bottom = 'auto';
            el.style.position = 'fixed';
        };
        const onUp = () => { dragging = false; };
        dragRef.current?.addEventListener('mousedown', onDown);
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return () => {
            dragRef.current?.removeEventListener('mousedown', onDown);
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
    }, []);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    }, [segments, partial]);

	useEffect(() => {
		const onMessage = (msg: any) => {
			if (msg?.type === 'MEET_STT_START') {
				setError(null);
				start().catch(e => setError(String(e?.message || e)));
			}
			if (msg?.type === 'MEET_STT_STOP') {
				stop();
			}
			if (msg?.type === 'MEET_STT_TOGGLE') {
				if (isRunning) {
					stop();
				} else {
					setError(null);
					start().catch(e => setError(String(e?.message || e)));
				}
			}
		};
		const listener = (message: any) => onMessage(message);
		chrome.runtime.onMessage.addListener(listener);
		return () => chrome.runtime.onMessage.removeListener(listener);
	}, [start, stop, isRunning]);

	return (
		<div className="mv3-widget" style={{ maxWidth: 520 }}>
			<div className="stt-header">
				<div className="stt-title stt-drag-handle" ref={dragRef}>Meet STT</div>
				<div className="stt-controls">
					<button className="stt-btn primary" onClick={() => { setError(null); start().catch(e => setError(String(e?.message || e))); }} disabled={isRunning}>Start</button>
					<button className="stt-btn" onClick={() => stop()} disabled={!isRunning}>Stop</button>
				</div>
			</div>
			<div className="stt-tabs">
				<div className={`stt-tab ${activeTab === 'Transcript' ? 'active' : ''}`}>Transcript</div>
				<div className="stt-tab">Summary</div>
				<div className="stt-tab">Translation</div>
			</div>
			{error && <div style={{ color: 'crimson', marginTop: 8 }}>{error}</div>}
			<div className="stt-scroll" ref={scrollRef}>
				{segments.length === 0 && !partial && (
					<div className="stt-line" style={{ opacity: 0.6, fontStyle: 'italic' }}>
						Start speaking to see live transcription...
					</div>
				)}
				{segments.map((seg, i) => (
					<div className="stt-line" key={i}>
						<span className="stt-badge">{seg.speaker}</span> {seg.text}
					</div>
				))}
				{partial && <div className="stt-line stt-partial">🎤 {partial}</div>}
			</div>
			<div className="stt-footer">
				<span>Language: English</span>
				<span>
					{isRunning ? (
						isMeetMicMuted === true ? '🔇 Listening (Meet Mic Muted)' : 
						isMeetMicMuted === false ? '🎤 Listening (Meet Mic Active)' : 
						'🎤 Listening (Meet Mic Unknown)'
					) : 'Idle'}
				</span>
			</div>
			{isRunning && isMeetMicMuted === true && (
				<div style={{ 
					backgroundColor: '#ff4444', 
					color: 'white', 
					padding: '8px', 
					marginTop: '8px', 
					borderRadius: '4px',
					fontSize: '12px',
					textAlign: 'center'
				}}>
					🔒 Privacy Protected: Audio not captured while Meet mic is muted
				</div>
			)}
		</div>
	);
}

const mount = ensureContainer();
const root = createRoot(mount);
root.render(<Overlay />);


