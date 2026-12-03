/** Settings → Welcome window: on/off, voice on/off and its volume (at most half the device volume). */
import { useState } from "react";
import {
  MAX_WELCOME_VOLUME,
  setWelcomeEnabled,
  setWelcomeVoiceOn,
  setWelcomeVolume,
  welcomeEnabled,
  welcomeVoiceOn,
  welcomeVolume,
} from "./welcomeSettings";

export default function WelcomeSettingsSection() {
  const [enabled, setEnabled] = useState(welcomeEnabled);
  const [voice, setVoice] = useState(welcomeVoiceOn);
  const [volume, setVolume] = useState(welcomeVolume);

  return (
    <section>
      <h3>Welcome window</h3>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              setEnabled(e.target.checked);
              setWelcomeEnabled(e.target.checked);
            }}
          />
          Greet me when I start using XMANDE (the first time each day: today's tasks from email, tasks and calendar)
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={voice}
            disabled={!enabled}
            onChange={(e) => {
              setVoice(e.target.checked);
              setWelcomeVoiceOn(e.target.checked);
            }}
          />
          Speak the welcome
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          Voice volume
          <input
            type="range"
            min={10}
            max={MAX_WELCOME_VOLUME * 100}
            step={5}
            value={Math.round(volume * 100)}
            disabled={!enabled || !voice}
            onChange={(e) => {
              const v = Number(e.target.value) / 100;
              setVolume(v);
              setWelcomeVolume(v);
            }}
          />
          <span style={{ color: "var(--x-text-2)" }}>{Math.round(volume * 100)}% of the device volume (50% at most)</span>
        </label>
      </div>
    </section>
  );
}
