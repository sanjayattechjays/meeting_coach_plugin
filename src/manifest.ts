const manifest = {
  manifest_version: 3,
  name: "Meet Streaming Speech-to-Text",
  description: "Live transcription in Google Meet using AssemblyAI Realtime.",
  version: "0.1.0",
  icons: {},
  content_scripts: [
    {
      matches: ["https://meet.google.com/*"],
      js: ["src/content/index.tsx"],
    },
  ],
  host_permissions: [
    "https://meet.google.com/*",
    "https://streaming.assemblyai.com/*",
    "http://localhost/*",
    "ws://localhost/*",
  ],
};

export default manifest;
