# Google Meet Multichannel Speech-to-Text

Real-time speech-to-text transcription for Google Meet with **separate audio channels for each participant**.

## 🎯 What This Does

- **Detects all participants** in your Google Meet call
- **Creates a separate audio channel** for each person (Channel 0: You, Channel 1+: Participants)
- **Transcribes each person's voice separately** with accurate speaker labels
- **Shows live transcripts** with color-coded speaker badges
- **Respects privacy** - your mic audio is zeroed out when you mute in Meet

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    GOOGLE MEET                          │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐             │
│  │   You    │  │  Person1 │  │  Person2 │  ...        │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘             │
│       │             │              │                    │
└───────┼─────────────┼──────────────┼────────────────────┘
        │             │              │
        ▼             ▼              ▼
   Channel 0     Channel 1      Channel 2
        │             │              │
        └─────────────┴──────────────┘
                     │
                     ▼
          ┌──────────────────────┐
          │  Channel Merger      │
          │  (Audio Context)     │
          └──────────┬───────────┘
                     │
                     ▼
          ┌──────────────────────┐
          │  Multi-channel       │
          │  Interleaved PCM     │
          └──────────┬───────────┘
                     │
                     ▼
          ┌──────────────────────┐
          │  WebSocket Backend   │
          │  (localhost:8080)    │
          └──────────┬───────────┘
                     │
                     ▼
          ┌──────────────────────┐
          │  AssemblyAI API      │
          │  Speaker Diarization │
          └──────────┬───────────┘
                     │
                     ▼
          ┌──────────────────────┐
          │  Transcripts with    │
          │  Speaker Labels      │
          └──────────────────────┘
```

## 🚀 How It Works

### 1. **Participant Detection**
When you click "Start", the extension scans the DOM for all `<video>` and `<audio>` elements with active audio tracks. It attempts to extract participant names from aria-labels and data attributes.

### 2. **Audio Routing**
Each participant's audio is routed to a dedicated channel:
- **Channel 0**: Your microphone
- **Channel 1**: First participant
- **Channel 2**: Second participant
- And so on...

### 3. **Audio Processing**
The Web Audio API processes each channel:
- Downsamples from native sample rate to 16kHz (required by AssemblyAI)
- Interleaves channels: `[Ch0[0], Ch1[0], Ch2[0], Ch0[1], Ch1[1], Ch2[1], ...]`
- Sends to backend via WebSocket

### 4. **Transcription**
The backend receives multi-channel audio and speaker labels, then forwards to AssemblyAI for transcription with proper speaker diarization.

### 5. **Display**
Transcripts are displayed with:
- Color-coded speaker badges (8 different colors)
- Speaker names (extracted from Meet or fallback to "Participant N")
- Real-time updates

## 📁 Project Structure

```
src/
├── content/
│   ├── index.tsx     # Main extension logic (single file with all functionality)
│   └── style.css     # UI styles with color themes
├── manifest.ts       # Extension manifest
```

## 🎨 Features

### Multi-Channel Audio
- Each participant's audio remains **completely separate** throughout the pipeline
- No audio mixing - true isolated channel processing

### Privacy Protection
- When you mute your mic in Google Meet, your audio is zeroed out
- Privacy notice appears when mic is muted
- Other participants' audio continues to be captured

### Dynamic Colors
- 8 distinct color schemes for different speakers
- Consistent colors per speaker (based on name hash)
- Blue for you, various colors for participants

### Smart Participant Detection
- Extracts real names from Google Meet DOM
- Falls back to "Participant 1", "Participant 2", etc.
- Warns when new participants join (requires restart to add their channel)

## 🔧 Setup

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Build the extension**
   ```bash
   npm run build
   ```

3. **Load in Chrome**
   - Go to `chrome://extensions`
   - Enable "Developer mode"
   - Click "Load unpacked"
   - Select the `dist` folder

4. **Setup backend** (required)
   - The extension connects to `ws://localhost:8080/ws/stream`
   - You need a backend server that accepts multi-channel audio and forwards to AssemblyAI
   - Backend should support query params: `sample_rate`, `channels`, `speaker_0`, `speaker_1`, etc.

## 💻 Usage

1. Join a Google Meet call
2. Click the extension icon or use the overlay
3. Click "Start" to begin transcription
4. Each participant's voice will be transcribed separately with their name/label

**Note**: If someone joins mid-transcription, you'll need to restart to assign them a dedicated channel.

## 🎛️ WebSocket Protocol

The extension connects with these parameters:
```
ws://localhost:8080/ws/stream?
  sample_rate=16000
  &channels=3                    // 1 + number of participants
  &format_turns=true
  &speaker_0=You                 // Channel 0
  &speaker_1=John                // Channel 1
  &speaker_2=Alice               // Channel 2
  &end_of_turn_confidence_threshold=0.7
  &min_end_of_turn_silence_when_confident=160
  &max_turn_silence=2400
  &token=YOUR_API_KEY
```

Audio is sent as interleaved Int16 PCM data at 16kHz.

## 📊 Audio Format

**Input**: Multi-channel interleaved Int16 PCM
**Sample Rate**: 16000 Hz
**Bit Depth**: 16-bit
**Channels**: Dynamic (1 + participant count)
**Interleaving**: Sample-major (all channels for sample 0, then all channels for sample 1, etc.)

Example for 3 channels:
```
[Ch0_Sample0, Ch1_Sample0, Ch2_Sample0, Ch0_Sample1, Ch1_Sample1, Ch2_Sample1, ...]
```

## 🐛 Troubleshooting

**No participants detected**
- Make sure you're in an active Google Meet call
- Check browser console for detection logs
- Verify audio/video elements have active audio tracks

**Transcription not working**
- Ensure backend server is running on localhost:8080
- Check WebSocket connection in browser console
- Verify API key is valid

**New participant audio missing**
- Stop and restart transcription when someone joins
- This reassigns channels to include all current participants

## 🔐 API Key

The API key is currently hardcoded in `src/content/index.tsx`:
```typescript
async function getStoredApiKey(): Promise<string | undefined> {
    return 'd7ea7aae316a4457af607a7a5000ca87';
}
```

For production, consider:
- Using Chrome storage API
- Environment variables
- Secure key management

## 📝 License

[Your License Here]
