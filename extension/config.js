// The default server's host must also be listed in manifest.json "host_permissions".
export const DEFAULT_SERVER = "http://192.168.1.10:5002";

// Each entry adds a context menu item and a button in the side panel.
// "voice" must be installed on the server (see server/Dockerfile).
export const LANGUAGES = [
  { id: "es", label: "Read in Spanish", voice: "es_MX-claude-high" },
  { id: "en", label: "Read in English", voice: "en_US-amy-medium" },
];
