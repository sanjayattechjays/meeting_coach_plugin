/**
 * ============================================
 * GOOGLE MEET MULTICHANNEL SPEECH-TO-TEXT
 * ============================================
 * 
 * This Chrome extension provides real-time speech-to-text transcription
 * for Google Meet with separate channels for each participant.
 * 
 * ARCHITECTURE:
 * 1. Detects all participants in the meeting
 * 2. Creates a separate audio channel for each participant
 * 3. Routes each person's audio to their own channel
 * 4. Sends multi-channel audio to backend for transcription
 * 5. Displays transcripts with speaker labels and colors
 * 
 * CHANNELS:
 * - Channel 0: Your microphone ("You")
 * - Channel 1+: Each participant gets their own channel
 */

import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Play, Square } from 'lucide-react';
import './style.css';

const containerId = 'meet-stt-overlay-root';

// ============================================
// TYPES
// ============================================

type AssemblyAIV3Message = any;
type TranscriptSegment = { id: string; text: string; speaker: string };

// ============================================
// UTILITY FUNCTIONS
// ============================================

/** Creates or returns the overlay container element */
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

/** Downsamples audio from any sample rate to 16kHz (required by AssemblyAI) */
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

// ============================================
// MAIN HOOK - AUDIO & TRANSCRIPTION LOGIC
// ============================================

function useAssemblyAIRealtime() {
	// Audio references
	const wsRef = useRef<WebSocket | null>(null);
	const audioContextRef = useRef<AudioContext | null>(null);
	const processorRef = useRef<ScriptProcessorNode | null>(null);
	const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const sysSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
	const mergerRef = useRef<ChannelMergerNode | null>(null);
	const systemGainRef = useRef<GainNode | null>(null);
	const elemSourcesRef = useRef<Array<{ node: MediaElementAudioSourceNode; id: string; label: string; channelIndex: number }>>([]);
	const mediaStreamRef = useRef<MediaStream | null>(null);
	const systemStreamRef = useRef<MediaStream | null>(null);
	const participantCountRef = useRef<number>(0);
	const observerRef = useRef<MutationObserver | null>(null);
	const micStateObserverRef = useRef<MutationObserver | null>(null);
	const lastLevelLogRef = useRef<number>(0);
	
	// State
	const [isRunning, setIsRunning] = useState(false);
	const [partial, setPartial] = useState('');
	const [finals, setFinals] = useState<string[]>([]);
	const [segments, setSegments] = useState<TranscriptSegment[]>([]);
	const [isMeetMicMuted, setIsMeetMicMuted] = useState<boolean | null>(null);
	const turnCounterRef = useRef<number>(0);
	const isMeetMicMutedRef = useRef<boolean | null>(null);

	// ============================================
	// AUTHENTICATION
	// ============================================

	async function getStoredApiKey(): Promise<string | undefined> {
		return 'd7ea7aae316a4457af607a7a5000ca87';
	}

	async function fetchRealtimeToken(apiKey: string): Promise<string> {
		return apiKey;
	}

	// ============================================
	// GOOGLE MEET MIC STATE DETECTION
	// ============================================

	/** Detects if the Google Meet microphone is muted */
	function detectMeetMicState(): boolean | null {
		const micButton = document.querySelector('[data-is-muted="true"], [data-is-muted="false"]') as HTMLElement;
		if (micButton) {
			const isMuted = micButton.getAttribute('data-is-muted') === 'true';
			console.log('[STT] Meet mic state:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		const micButtonByAria = document.querySelector('[aria-label*="Turn on microphone"], [aria-label*="Turn off microphone"], [aria-label*="Mute microphone"], [aria-label*="Unmute microphone"]') as HTMLElement;
		if (micButtonByAria) {
			const ariaLabel = micButtonByAria.getAttribute('aria-label') || '';
			const isMuted = ariaLabel.includes('Turn on microphone') || ariaLabel.includes('Unmute microphone');
			console.log('[STT] Meet mic state via aria:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		const micButtonByClass = document.querySelector('.VfPpkd-Bz112c-LgbsSe[data-is-muted], .U26fgb[data-is-muted]') as HTMLElement;
		if (micButtonByClass) {
			const isMuted = micButtonByClass.getAttribute('data-is-muted') === 'true';
			console.log('[STT] Meet mic state via class:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		const micIcon = document.querySelector('svg[data-icon-name="mic-off"], svg[data-icon-name="mic-on"]') as HTMLElement;
		if (micIcon) {
			const iconName = micIcon.getAttribute('data-icon-name');
			const isMuted = iconName === 'mic-off';
			console.log('[STT] Meet mic state via icon:', isMuted ? 'MUTED' : 'UNMUTED');
			return isMuted;
		}

		console.log('[STT] Meet mic state not detected');
		return null;
	}

	/** Monitors Google Meet microphone state changes */
	function startMicStateMonitoring() {
		const initialState = detectMeetMicState();
		setIsMeetMicMuted(initialState);
		isMeetMicMutedRef.current = initialState;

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

	// ============================================
	// PARTICIPANT DETECTION
	// ============================================

	/** Detects all participants with audio in the meeting */
	function detectParticipants(): Array<{ id: string; label: string; element: HTMLMediaElement }> {
		const participants: Array<{ id: string; label: string; element: HTMLMediaElement }> = [];
		const elements = Array.from(document.querySelectorAll('video, audio')) as (HTMLVideoElement | HTMLAudioElement)[];
		
		elements.forEach((el, idx) => {
			try {
				const stream: MediaStream | null = (el as any).srcObject || ((el as any).captureStream ? (el as any).captureStream() : null);
				const hasAudio = !!(stream && stream.getAudioTracks().length > 0);
				if (!hasAudio) return;
				
				// Try to extract participant name from DOM
				let participantName = `Participant ${idx + 1}`;
				
				const parent = el.closest('[data-participant-id], [data-requested-participant-id], [aria-label]');
				if (parent) {
					const ariaLabel = parent.getAttribute('aria-label');
					if (ariaLabel && ariaLabel.trim()) {
						participantName = ariaLabel.split(',')[0].trim() || participantName;
					}
				}
				
				if (participantName.startsWith('Participant')) {
					const parentDiv = el.closest('div[data-participant-id], div[data-requested-participant-id]');
					if (parentDiv) {
						const nameElement = parentDiv.querySelector('[data-self-name], [aria-label]');
						if (nameElement) {
							const name = nameElement.textContent?.trim() || nameElement.getAttribute('aria-label');
							if (name && name.length > 0 && name.length < 50) {
								participantName = name;
							}
						}
					}
				}
				
				const id = `participant-${idx}-${Date.now()}`;
				participants.push({ id, label: participantName, element: el });
				console.log('[STT] Detected participant:', participantName, 'at index', idx);
			} catch (err) {
				console.warn('[STT] Error detecting participant:', err);
			}
		});
		
		return participants;
	}

	// ============================================
	// CLEANUP FUNCTIONS
	// ============================================

	function cleanupAudio() {
		try { processorRef.current?.disconnect(); } catch {}
		try { sourceRef.current?.disconnect(); } catch {}
		try { sysSourceRef.current?.disconnect(); } catch {}
		try { mergerRef.current?.disconnect(); } catch {}
		try { systemGainRef.current?.disconnect(); } catch {}
		try { elemSourcesRef.current.forEach(item => item.node.disconnect()); } catch {}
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
		participantCountRef.current = 0;
		try { observerRef.current?.disconnect(); } catch {}
		observerRef.current = null;
		try { micStateObserverRef.current?.disconnect(); } catch {}
		micStateObserverRef.current = null;
	}

	function cleanupSocket() {
		try { wsRef.current?.close(); } catch {}
		wsRef.current = null;
	}

	// ============================================
	// START TRANSCRIPTION
	// ============================================

	async function start() {
		if (isRunning) return;
		const apiKey = await getStoredApiKey();
		if (!apiKey) throw new Error('API key not available');
		const token = await fetchRealtimeToken(apiKey);
		
		// Step 1: Detect all participants in the meeting
		const participants = detectParticipants();
		const channelCount = 1 + participants.length; // mic + each participant
		participantCountRef.current = participants.length;
		
		// Step 2: Build WebSocket parameters with speaker labels
		const params = new URLSearchParams({
			sample_rate: String(16000),
			channels: String(channelCount),
			format_turns: String(true),
			speaker_0: 'You', // Your microphone
			end_of_turn_confidence_threshold: String(0.7),
			min_end_of_turn_silence_when_confident: String(160),
			max_turn_silence: String(2400),
			token
		});
		
		// Add label for each participant
		participants.forEach((participant, idx) => {
			params.append(`speaker_${idx + 1}`, participant.label);
		});
		
		const url = `wss://meeting-coach-transcription-backend-service-426503402177.asia-south1.run.app/ws/stream?${params.toString()}`;
		console.log(`[STT] Connecting with ${channelCount} channels:`, participants.map(p => p.label));
		const ws = new WebSocket(url);
		wsRef.current = ws;

		// Step 3: Setup audio routing when connection opens
		ws.onopen = async () => {
			// Get user microphone
			const media = await navigator.mediaDevices.getUserMedia({ audio: true });
			mediaStreamRef.current = media;
			console.log('[STT] Mic acquired');

			const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
			audioContextRef.current = audioContext;
			const micSource = audioContext.createMediaStreamSource(media);
			sourceRef.current = micSource;

			// Re-detect participants for audio routing
			const currentParticipants = detectParticipants();
			const totalChannels = 1 + currentParticipants.length;
			console.log(`[STT] Setting up ${totalChannels} channels`);

			// Create channel merger (combines multiple mono sources into multi-channel output)
			const merger = audioContext.createChannelMerger(totalChannels);
			mergerRef.current = merger;
			
			// Connect microphone to channel 0
			micSource.connect(merger, 0, 0);
			
			// Connect each participant to their own channel (1, 2, 3, ...)
			currentParticipants.forEach((participant, idx) => {
				try {
					const stream: MediaStream | null = (participant.element as any).srcObject || 
						((participant.element as any).captureStream ? (participant.element as any).captureStream() : null);
					
					if (stream) {
						const node = audioContext.createMediaStreamSource(stream);
						const channelIndex = idx + 1;
						node.connect(merger, 0, channelIndex);
						
						elemSourcesRef.current.push({
							node,
							id: participant.id,
							label: participant.label,
							channelIndex
						});
						
						console.log(`[STT] Connected ${participant.label} to channel ${channelIndex}`);
					} else {
						const node = audioContext.createMediaElementSource(participant.element as HTMLMediaElement);
						const channelIndex = idx + 1;
						node.connect(merger, 0, channelIndex);
						
						elemSourcesRef.current.push({
							node,
							id: participant.id,
							label: participant.label,
							channelIndex
						});
						
						console.log(`[STT] Connected ${participant.label} to channel ${channelIndex}`);
					}
				} catch (err) {
					console.error(`[STT] Failed to connect participant ${participant.label}:`, err);
				}
			});

			// Monitor for new participants joining
			const attachMeetElements = () => {
				if (!audioContextRef.current || !mergerRef.current) return;
				const seen = new Set(elemSourcesRef.current.map(item => item.id));
				const elements = Array.from(document.querySelectorAll('video, audio')) as (HTMLVideoElement | HTMLAudioElement)[];
				
				elements.forEach((el, idx) => {
					try {
						const stream: MediaStream | null = (el as any).srcObject || ((el as any).captureStream ? (el as any).captureStream() : null);
						const hasAudio = !!(stream && stream.getAudioTracks().length > 0);
						if (!hasAudio) return;
						
						const id = `dynamic-${idx}-${Date.now()}`;
						if (seen.has(id)) return;
						
						let participantName = `Participant ${elemSourcesRef.current.length + 1}`;
						const parent = el.closest('[aria-label]');
						if (parent) {
							const ariaLabel = parent.getAttribute('aria-label');
							if (ariaLabel && ariaLabel.trim()) {
								participantName = ariaLabel.split(',')[0].trim() || participantName;
							}
						}
						
						console.warn(`[STT] New participant detected: ${participantName}. Restart to include in separate channel.`);
					} catch {}
				});
			};

			attachMeetElements();
			try {
				const obs = new MutationObserver(() => attachMeetElements());
				observerRef.current = obs;
				obs.observe(document.body, { childList: true, subtree: true });
			} catch {}

			// Audio processor - processes all channels and sends to backend
			const processor = audioContext.createScriptProcessor(4096, totalChannels, 1);
			processorRef.current = processor;

			processor.onaudioprocess = e => {
				const inputBuffer = e.inputBuffer;
				const numChannels = inputBuffer.numberOfChannels;
				if (numChannels < 1) return;
				
				const micMuted = isMeetMicMutedRef.current === true;
				
				// Extract and process each channel
				const channels: Float32Array[] = [];
				for (let i = 0; i < numChannels; i++) {
					const channelData = inputBuffer.getChannelData(i);
					const processedChannel = new Float32Array(channelData.length);
					
					// Privacy: Zero out mic channel when Meet mic is muted
					if (i === 0 && micMuted) {
						processedChannel.fill(0);
					} else {
						processedChannel.set(channelData);
					}
					
					channels.push(processedChannel);
				}
				
				// Log audio levels every 2 seconds
				const now = Date.now();
				if (now - (lastLevelLogRef.current || 0) > 2000) {
					const rms = (arr: Float32Array) => {
						if (!arr || arr.length === 0) return 0;
						let sum = 0;
						for (let i = 0; i < arr.length; i++) { const v = arr[i]; sum += v * v; }
						return Math.sqrt(sum / arr.length);
					};
					
					const micStatus = micMuted ? 'MUTED' : 'UNMUTED';
					const levelStr = channels.map((ch, idx) => {
						const label = idx === 0 ? 'You' : (elemSourcesRef.current[idx - 1]?.label || `Ch${idx}`);
						return `${label}:${rms(ch).toFixed(3)}`;
					}).join(' | ');
					
					console.log(`[STT] Levels → ${levelStr} | Mic: ${micStatus}`);
					lastLevelLogRef.current = now;
				}
				
				// Downsample each channel to 16kHz
				const downsampledChannels = channels.map(ch => downsampleTo16kHz(ch, audioContext.sampleRate));
				
				// Interleave channels: Ch0[0], Ch1[0], Ch2[0], Ch0[1], Ch1[1], Ch2[1], ...
				const samplesPerChannel = downsampledChannels[0].length;
				const interleavedData = new Int16Array(samplesPerChannel * numChannels);
				
				for (let sample = 0; sample < samplesPerChannel; sample++) {
					for (let ch = 0; ch < numChannels; ch++) {
						interleavedData[sample * numChannels + ch] = downsampledChannels[ch][sample];
					}
				}
				
				// Send to backend
				if (ws.readyState === WebSocket.OPEN) {
					ws.send(interleavedData.buffer);
				}
			};

			merger.connect(processor);
			processor.connect(audioContext.destination);
			
			startMicStateMonitoring();
			setIsRunning(true);
		};

		// Handle transcription messages from backend
		ws.onmessage = event => {
			try {
				const msg: AssemblyAIV3Message = JSON.parse(event.data);
				// console.log('[STT] Message:', msg);
				const type = msg?.type;
				
				if (type === 'SessionBegins') {
					console.log('[STT] Session started:', msg.session_id);
					return;
				}
				
				if (type === 'PartialTranscript') {
					if (msg.text) {
						const speaker = msg.speaker || `Channel ${msg.channel ?? 0}`;
						setPartial(`[${speaker}] ${msg.text}`);
					}
					return;
				}
				
				if (type === 'Turn') {
					const transcript = msg.transcript || '';
					const formatted = msg.turn_is_formatted;
					if (formatted) {
						const speaker = msg.speaker || `Channel ${msg.channel ?? 0}`;
						const idx = turnCounterRef.current++;
						setSegments(prev => [...prev, { 
							id: String(msg.turn_id ?? `${Date.now()}-${idx}`), 
							text: transcript, 
							speaker,
						}]);
						setFinals(prev => [...prev, transcript]);
						setPartial('');
					} else {
						const speaker = msg.speaker || `Channel ${msg.channel ?? 0}`;
						setPartial(`[${speaker}] ${transcript}`);
					}
					return;
				}
				
				if (type === 'FinalTranscript') {
					if (msg.text) {
						const speaker = msg.speaker || `Channel ${msg.channel ?? 0}`;
						const idx = turnCounterRef.current++;
						setSegments(prev => [...prev, { 
							id: String(`${Date.now()}-${idx}`), 
							text: msg.text, 
							speaker,
						}]);
						setFinals(prev => [...prev, msg.text]);
						setPartial('');
					}
					return;
				}
				
				if (type === 'SessionTerminated' || type === 'Termination') {
					console.log('[STT] Session terminated');
					setPartial('');
					return;
				}
				
				if (type === 'Error') {
					console.error('[STT] Error from backend:', msg.error);
					return;
				}
			} catch (err) {
				console.error('[STT] Error parsing message:', err);
			}
		};

		ws.onerror = () => stop();
		ws.onclose = () => {
			setIsRunning(false);
			cleanupAudio();
		};
	}

	// ============================================
	// STOP TRANSCRIPTION
	// ============================================

	function stop() {
		if (!isRunning) return;
		try { wsRef.current?.send(JSON.stringify({ type: 'Terminate' })); } catch {}
		cleanupSocket();
		cleanupAudio();
		setIsRunning(false);
	}

	return { start, stop, isRunning, partial, finals, segments, isMeetMicMuted, participantCount: participantCountRef.current };
}

// ============================================
// UI OVERLAY COMPONENT
// ============================================

function Overlay() {
	const { start, stop, isRunning, partial, finals, segments, isMeetMicMuted, participantCount } = useAssemblyAIRealtime();
	const [error, setError] = useState<string | null>(null);
    const [activeTab] = useState<'Transcript' | 'Summary' | 'Translation'>('Transcript');
    const [theme, setTheme] = useState<'light' | 'dark'>('light');
    const dragRef = useRef<HTMLDivElement | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);

	// Load theme from localStorage on mount
	useEffect(() => {
		const savedTheme = localStorage.getItem('meet-stt-theme') as 'light' | 'dark' | null;
		if (savedTheme) {
			setTheme(savedTheme);
		}
	}, []);

	// Save theme to localStorage when it changes
	useEffect(() => {
		localStorage.setItem('meet-stt-theme', theme);
	}, [theme]);

	const toggleTheme = () => {
		setTheme(prev => prev === 'light' ? 'dark' : 'light');
	};

	// Make overlay draggable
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

	// Auto-scroll to bottom
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    }, [segments, partial]);

	// Listen for messages from extension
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
		<div className={`mv3-widget ${theme === 'dark' ? 'theme-dark' : ''}`} style={{ maxWidth: 520 }}>
			{/* Header with title and controls */}
			<div className="stt-header">
				<div className="stt-title">
					<span className="stt-drag-indicator stt-drag-handle" ref={dragRef} title="Drag to move">⋮⋮</span>
					<span className="stt-feature-badge">Live Transcript</span>
				</div>
				<div className="stt-controls">
					<button 
						className="stt-theme-toggle" 
						onClick={toggleTheme}
						title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
					>
						{theme === 'light' ? '🌙' : '☀️'}
					</button>
					<button 
						className="stt-play-btn primary" 
						onClick={() => { 
							if (isRunning) {
								stop();
							} else {
								setError(null); 
								start().catch(e => setError(String(e?.message || e)));
							}
						}}
						title={isRunning ? "Stop transcription" : "Start transcription"}
					>
						{isRunning ? (
							<div style={{ 
								width: '32px', 
								height: '32px', 
								borderRadius: '50%', 
								backgroundColor: 'var(--stt-stop-color)', 
								display: 'flex', 
								alignItems: 'center', 
								justifyContent: 'center',
								boxShadow: '0 2px 8px rgba(0,0,0,0.15)'
							}}>
								<Square size={16} color="white" strokeWidth={2} />
							</div>
						) : (
							<div style={{ 
								width: '32px', 
								height: '32px', 
								borderRadius: '50%', 
								backgroundColor: 'var(--stt-accent)', 
								display: 'flex', 
								alignItems: 'center', 
								justifyContent: 'center',
								boxShadow: '0 2px 8px rgba(0,0,0,0.15)'
							}}>
								<Play size={16} color="white" strokeWidth={2} />
							</div>
						)}
					</button>
				</div>
			</div>

			{/* Tab navigation */}
			<div className="stt-tabs">
				<div className={`stt-tab ${activeTab === 'Transcript' ? 'active' : ''}`}>Transcript</div>
				<div className="stt-tab">Summary</div>
				<div className="stt-tab">Translation</div>
			</div>

			{/* Error display */}
			{error && <div className="stt-error">{error}</div>}

			{/* Transcript display */}
			<div className="stt-scroll" ref={scrollRef}>
				{segments.length === 0 && !partial && (
					<div className="stt-empty-state">
						<div>🎤 Ready to transcribe</div>
						<div style={{ fontSize: '11px', marginTop: '4px', opacity: 0.7 }}>
							Click the play button to start live transcription
						</div>
					</div>
				)}
				{segments.map((seg, i) => {
					const isYou = seg.speaker === 'You';
					// Assign color based on speaker name hash for consistency
					const speakerHash = seg.speaker.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
					const colorIndex = speakerHash % 8;
					return (
						<div className={`stt-line ${isYou ? 'stt-speaker-you' : 'stt-speaker-other'} stt-speaker-color-${colorIndex}`} key={i}>
							<span className={`stt-badge ${isYou ? 'badge-you' : 'badge-other'} badge-color-${colorIndex}`}>{seg.speaker}</span>
							<span className="stt-text">{seg.text}</span>
						</div>
					);
				})}
				{partial && <div className="stt-line stt-partial">✨ {partial}</div>}
			</div>

			{/* Footer with status */}
			<div className="stt-footer">
				<span style={{ fontSize: '11px', maxWidth: '70%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
					{isRunning ? (
						<>
							<span style={{ opacity: 0.7 }}>Channels:</span> You{participantCount > 0 ? ` + ${participantCount} participant${participantCount > 1 ? 's' : ''}` : ''}
						</>
					) : (
						'Ready to start'
					)}
				</span>
				<span>
					{isRunning ? (
						isMeetMicMuted === true ? '🔇 Mic Muted' : 
						isMeetMicMuted === false ? '🎤 Active' : 
						'🎤 Listening'
					) : 'Idle'}
				</span>
			</div>

			{/* Privacy notice when muted */}
			{isRunning && isMeetMicMuted === true && (
				<div className="stt-privacy-notice">
					🔒 Privacy Protected: Your audio not captured while Meet mic is muted
				</div>
			)}
		</div>
	);
}

// ============================================
// INITIALIZE
// ============================================

const mount = ensureContainer();
const root = createRoot(mount);
root.render(<Overlay />);
