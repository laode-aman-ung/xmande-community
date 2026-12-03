import { type CSSProperties, useEffect, useState } from "react";
import MarkdownText from "../components/MarkdownText";
import {
  type AuthSession,
  type ContactItem,
  type ContactProfileItem,
  addContact,
  deleteContact,
  deleteContactProfile,
  importContacts,
  listContactProfiles,
  listContacts,
  telegramContacts,
  upsertContactProfile,
} from "../lib/api";

interface Props {
  session: AuthSession;
  onMessage: (username: string) => void;
  onCall: (username: string) => void;
}

const fieldLabelStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  fontSize: 12,
  color: "var(--x-text-2)",
};

export default function ContactsView({ session, onMessage, onCall }: Props) {
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [profiles, setProfiles] = useState<ContactProfileItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [quickTarget, setQuickTarget] = useState("");
  const [quickAdding, setQuickAdding] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);

  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [profileQuery, setProfileQuery] = useState("");
  const [editMode, setEditMode] = useState(false);

  const [pName, setPName] = useState("");
  const [pPhone, setPPhone] = useState("");
  const [pExtraPhones, setPExtraPhones] = useState<string[]>([]);
  const [pUsername, setPUsername] = useState("");
  const [pEmails, setPEmails] = useState<string[]>([""]);
  const [pTelegram, setPTelegram] = useState("");
  const [pWhatsapp, setPWhatsapp] = useState("");
  const [pCity, setPCity] = useState("");
  const [pOrg, setPOrg] = useState("");
  const [pRole, setPRole] = useState("");
  const [pLanguage, setPLanguage] = useState("");
  const [pPref, setPPref] = useState("");
  const [pTags, setPTags] = useState("");
  const [pFields, setPFields] = useState<{ key: string; value: string }[]>([]);
  const [pNotes, setPNotes] = useState("");
  const [pTopic, setPTopic] = useState("");

  async function refresh() {
    const [xoneList, profileList] = await Promise.all([
      listContacts(session.token),
      listContactProfiles(profileQuery.trim() || undefined).catch(() => []),
    ]);
    setContacts(xoneList);
    setProfiles(profileList);
    if (profileList.length > 0 && (!selectedProfileId || !profileList.some((p) => p.id === selectedProfileId))) {
      setSelectedProfileId(profileList[0].id);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function startEdit(p?: ContactProfileItem, prefillXone?: ContactItem) {
    setEditMode(true);
    setPName(p?.display_name ?? prefillXone?.display_name ?? "");
    setPPhone(p?.phone_number ?? prefillXone?.phone_number ?? "");
    setPExtraPhones(p?.extra_phones ?? []);
    setPUsername(p?.xone_username ?? prefillXone?.username ?? "");
    const existingEmails = p?.emails && p.emails.length > 0 ? p.emails : p?.email ? [p.email] : [""];
    setPEmails(existingEmails);
    setPTelegram(p?.telegram ?? "");
    setPWhatsapp(p?.whatsapp ?? "");
    setPCity(p?.city ?? "");
    setPOrg(p?.organization ?? "");
    setPRole(p?.role ?? "");
    setPLanguage(p?.language ?? "");
    setPPref(p?.preferred_channel ?? "");
    setPTags((p?.tags ?? []).join(", "));
    setPFields(Object.entries(p?.fields ?? {}).map(([key, value]) => ({ key, value })));
    setPNotes(p?.notes ?? "");
    setPTopic(p?.last_topic ?? "");
  }

  async function saveProfile() {
    if (!pName.trim()) {
      setError("Contact name is required.");
      return;
    }
    setError(null);
    const cleanEmails = pEmails.map((e) => e.trim()).filter(Boolean);
    const cleanExtraPhones = pExtraPhones.map((ph) => ph.trim()).filter(Boolean);
    const primaryPhone = pPhone.trim();
    const isCreating = !(selectedProfileId && editMode);
    try {
      const saved = await upsertContactProfile({
        id: selectedProfileId && editMode ? selectedProfileId : undefined,
        display_name: pName.trim(),
        phone_number: primaryPhone,
        extra_phones: cleanExtraPhones,
        xone_username: pUsername.trim(),
        email: cleanEmails[0] ?? "",
        emails: cleanEmails,
        telegram: pTelegram.trim(),
        whatsapp: pWhatsapp.trim(),
        city: pCity.trim(),
        organization: pOrg.trim(),
        role: pRole.trim(),
        language: pLanguage.trim(),
        preferred_channel: pPref.trim(),
        tags: pTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        fields: Object.fromEntries(pFields.filter((f) => f.key.trim()).map((f) => [f.key.trim(), f.value.trim()])),
        notes: pNotes.trim(),
        last_topic: pTopic.trim(),
        record_interaction: true,
      });
      // If a phone number was given for a new contact, also link to XMANDE Contacts if registered (non-fatal).
      if (isCreating && primaryPhone) {
        await addContact(session.token, primaryPhone, pName.trim()).catch(() => undefined);
      }
      setEditMode(false);
      await refresh();
      setSelectedProfileId(saved.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function importFromTelegram() {
    setError(null);
    setImportSummary(null);
    setImportBusy(true);
    try {
      const tg = await telegramContacts();
      const result = await importContacts(
        session.token,
        tg.map((c) => ({ phone_number: c.phone, name: c.name })),
      );
      setImportSummary(
        `Added ${result.added.length} new contact(s) from ${tg.length} Telegram contact(s) ` +
          `(${result.already_saved} already saved, ${result.not_on_xone} not on XMANDE).`,
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  }

  async function remove(id: number) {
    await deleteContact(session.token, id);
    await refresh();
  }

  async function removeProfile(profileId: string) {
    await deleteContactProfile(profileId);
    setSelectedProfileId(null);
    await refresh();
  }

  const selectedProfile = profiles.find((p) => p.id === selectedProfileId) ?? null;

  return (
    <div style={{ display: "flex", gap: 20, height: "100%" }}>
      <div style={{ flex: 1, minWidth: 260, display: "flex", flexDirection: "column", gap: 12, overflow: "auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>XMANDE Contacts</strong>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input
            placeholder="Add by phone or @username"
            value={quickTarget}
            onChange={(e) => setQuickTarget(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && quickTarget.trim() && !quickAdding) {
                void (async () => {
                  setError(null);
                  setQuickAdding(true);
                  try {
                    await addContact(session.token, quickTarget.trim());
                    setQuickTarget("");
                    await refresh();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setQuickAdding(false);
                  }
                })();
              }
            }}
            style={{ flex: 1 }}
          />
          <button
            disabled={!quickTarget.trim() || quickAdding}
            onClick={async () => {
              setError(null);
              setQuickAdding(true);
              try {
                await addContact(session.token, quickTarget.trim());
                setQuickTarget("");
                await refresh();
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setQuickAdding(false);
              }
            }}
          >
            {quickAdding ? "Adding…" : "Add"}
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button onClick={importFromTelegram} disabled={importBusy} style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
            {importBusy ? "Importing…" : "Import from Telegram"}
          </button>
          <span style={{ fontSize: 11, color: "var(--x-muted)" }}>
            Matches your real Telegram contacts against XMANDE users by phone number.
          </span>
        </div>
        {importSummary && <span style={{ color: "var(--x-success)", fontSize: 13 }}>{importSummary}</span>}
        {error && <span style={{ color: "var(--x-danger)", fontSize: 13 }}>{error}</span>}
        <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {contacts.map((c) => (
            <li
              key={c.id}
              style={{
                display: "flex",
                gap: 6,
                alignItems: "center",
                padding: "6px 0",
                borderBottom: "1px solid var(--x-border)",
              }}
            >
              <span style={{ flex: 1 }}>
                <b>{c.display_name}</b>{" "}
                <span style={{ color: "var(--x-muted)" }}>
                  ({c.username}, {c.phone_number})
                </span>
              </span>
              <button onClick={() => onMessage(c.username)}>Message</button>
              <button onClick={() => onCall(c.username)}>Call</button>
              <button
                onClick={() => {
                  const existing = profiles.find((p) => p.xone_username === c.username || p.phone_number === c.phone_number);
                  if (existing) setSelectedProfileId(existing.id);
                  else setSelectedProfileId(null);
                  startEdit(existing, c);
                }}
              >
                Profile
              </button>
              <button onClick={() => remove(c.id)}>Remove</button>
            </li>
          ))}
        </ul>
      </div>

      <div
        style={{
          flex: 1.2,
          minWidth: 320,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          borderLeft: "1px solid var(--x-border)",
          paddingLeft: 16,
          overflow: "auto",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>Contact Profiles</strong>
          <button
            onClick={() => {
              setSelectedProfileId(null);
              startEdit();
            }}
          >
            + Contact
          </button>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <input
            placeholder="Search name, city, organization, email, tag..."
            value={profileQuery}
            onChange={(e) => setProfileQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void refresh();
            }}
            style={{ flex: 1 }}
          />
          <button onClick={() => void refresh()}>Search</button>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {profiles.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                setSelectedProfileId(p.id);
                setEditMode(false);
              }}
              style={{
                background: p.id === selectedProfileId ? "var(--x-l3)" : undefined,
                border: p.id === selectedProfileId ? "1px solid #4a90e2" : undefined,
              }}
            >
              {p.display_name}
            </button>
          ))}
        </div>

        {editMode ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: 12, background: "var(--x-l1)", borderRadius: 8, border: "1px solid var(--x-border-strong)" }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label style={fieldLabelStyle}>
                <span>Full Name *</span>
                <input placeholder="Contact name" value={pName} onChange={(e) => setPName(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>XMANDE Handle</span>
                <input placeholder="@username" value={pUsername} onChange={(e) => setPUsername(e.target.value)} />
              </label>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>Phone Numbers</span>
              <input placeholder="Primary phone (+62...)" value={pPhone} onChange={(e) => setPPhone(e.target.value)} />
              {pExtraPhones.map((ph, idx) => (
                <div key={idx} style={{ display: "flex", gap: 6 }}>
                  <input
                    placeholder={`Phone ${idx + 2}`}
                    value={ph}
                    onChange={(e) => setPExtraPhones((prev) => prev.map((it, i) => (i === idx ? e.target.value : it)))}
                    style={{ flex: 1 }}
                  />
                  <button type="button" onClick={() => setPExtraPhones((prev) => prev.filter((_, i) => i !== idx))}>✕</button>
                </div>
              ))}
              <div>
                <button type="button" onClick={() => setPExtraPhones((prev) => [...prev, ""])}>＋ Add phone</button>
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ fontSize: 12, color: "var(--x-text-2)" }}>Email</span>
              {pEmails.map((em, idx) => (
                <div key={idx} style={{ display: "flex", gap: 6 }}>
                  <input
                    type="email"
                    placeholder={idx === 0 ? "Primary email" : `Email ${idx + 1}`}
                    value={em}
                    onChange={(e) => setPEmails((prev) => prev.map((it, i) => (i === idx ? e.target.value : it)))}
                    style={{ flex: 1 }}
                  />
                  <button type="button" onClick={() => setPEmails((prev) => prev.filter((_, i) => i !== idx))}>✕</button>
                </div>
              ))}
              <div>
                <button type="button" onClick={() => setPEmails((prev) => [...prev, ""])}>＋ Add email</button>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label style={fieldLabelStyle}>
                <span>City</span>
                <input placeholder="e.g., Gorontalo" value={pCity} onChange={(e) => setPCity(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>Role / Title</span>
                <input placeholder="e.g., Lecturer, Partner" value={pRole} onChange={(e) => setPRole(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>Organization</span>
                <input placeholder="Company / university name" value={pOrg} onChange={(e) => setPOrg(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>Language &amp; Style</span>
                <input placeholder="e.g., English, formal" value={pLanguage} onChange={(e) => setPLanguage(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>Telegram</span>
                <input placeholder="@handle" value={pTelegram} onChange={(e) => setPTelegram(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>WhatsApp</span>
                <input placeholder="+6281234567890" value={pWhatsapp} onChange={(e) => setPWhatsapp(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>Preferred Channel</span>
                <select value={pPref} onChange={(e) => setPPref(e.target.value)}>
                  <option value="">Auto</option>
                  <option value="chat">Message</option>
                  <option value="telegram">Telegram</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                </select>
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label style={fieldLabelStyle}>
                <span>Preferences / Tags (comma-separated)</span>
                <input placeholder="e.g., client, research" value={pTags} onChange={(e) => setPTags(e.target.value)} />
              </label>
              <label style={fieldLabelStyle}>
                <span>Last Topic</span>
                <input placeholder="Last communication topic" value={pTopic} onChange={(e) => setPTopic(e.target.value)} />
              </label>
            </div>

            <label style={fieldLabelStyle}>
              <span>Additional Info / Notes</span>
              <textarea rows={2} placeholder="Important notes about this contact…" value={pNotes} onChange={(e) => setPNotes(e.target.value)} />
            </label>

            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--x-text-2)" }}>
                <span>Custom Fields</span>
                <button type="button" onClick={() => setPFields((prev) => [...prev, { key: "", value: "" }])}>
                  + Add field
                </button>
              </div>
              {pFields.map((f, idx) => (
                <div key={idx} style={{ display: "flex", gap: 6 }}>
                  <input
                    placeholder="Key (e.g., github, address)"
                    value={f.key}
                    onChange={(e) =>
                      setPFields((prev) => prev.map((it, i) => (i === idx ? { ...it, key: e.target.value } : it)))
                    }
                    style={{ flex: 1 }}
                  />
                  <input
                    placeholder="Value"
                    value={f.value}
                    onChange={(e) =>
                      setPFields((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))
                    }
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    onClick={() => setPFields((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => void saveProfile()}>Save Contact</button>
              <button onClick={() => setEditMode(false)}>Cancel</button>
            </div>
          </div>
        ) : selectedProfile ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 12, background: "var(--x-l1)", borderRadius: 8, border: "1px solid var(--x-border-strong)", fontSize: 13 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <strong style={{ fontSize: 15 }}>{selectedProfile.display_name}</strong>
                {(selectedProfile.role || selectedProfile.organization || selectedProfile.city) && (
                  <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
                    {[selectedProfile.role, selectedProfile.organization, selectedProfile.city].filter(Boolean).join(" · ")}
                  </div>
                )}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => startEdit(selectedProfile)}>Edit</button>
                <button onClick={() => void removeProfile(selectedProfile.id)}>Delete</button>
              </div>
            </div>
            {(selectedProfile.phone_number || (selectedProfile.extra_phones?.length ?? 0) > 0) && (
              <div>
                Phone:{" "}
                {[selectedProfile.phone_number, ...(selectedProfile.extra_phones ?? [])]
                  .filter(Boolean)
                  .map((p, i) => (
                    <code key={i} style={{ marginRight: 6 }}>{p}</code>
                  ))}
              </div>
            )}
            {selectedProfile.xone_username && (
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span>XMANDE: <code>{selectedProfile.xone_username}</code></span>
                <button onClick={() => onMessage(selectedProfile.xone_username)}>Message</button>
                <button onClick={() => onCall(selectedProfile.xone_username)}>Call</button>
              </div>
            )}
            {((selectedProfile.emails?.length ?? 0) > 0 || selectedProfile.email) && (
              <div>
                Email:{" "}
                {(selectedProfile.emails?.length ? selectedProfile.emails : [selectedProfile.email])
                  .filter(Boolean)
                  .map((em, i) => (
                    <code key={i} style={{ marginRight: 6 }}>{em}</code>
                  ))}
              </div>
            )}
            {selectedProfile.telegram && <div>Telegram: <code>{selectedProfile.telegram}</code></div>}
            {selectedProfile.whatsapp && <div>WhatsApp: <code>{selectedProfile.whatsapp}</code></div>}
            {selectedProfile.language && <div>Language &amp; Style: {selectedProfile.language}</div>}
            {selectedProfile.preferred_channel && <div>Preferred Channel: <b>{selectedProfile.preferred_channel}</b></div>}
            {selectedProfile.tags.length > 0 && <div>Tags: {selectedProfile.tags.join(", ")}</div>}
            {Object.entries(selectedProfile.fields ?? {}).length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                {Object.entries(selectedProfile.fields).map(([k, v]) => (
                  <div key={k}>
                    <span style={{ color: "var(--x-text-2)" }}>{k}:</span> <code>{v}</code>
                  </div>
                ))}
              </div>
            )}
            {selectedProfile.last_topic && <div>Last topic: {selectedProfile.last_topic}</div>}
            {selectedProfile.notes && (
              <div style={{ background: "var(--x-l0)", padding: 8, borderRadius: 6 }}>
                <MarkdownText text={selectedProfile.notes} />
              </div>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 12, color: "var(--x-muted)" }}>
            No Contact Profiles yet. Click <b>+ Contact</b> or the <b>Profile</b> button on a XMANDE contact.
          </div>
        )}
      </div>
    </div>
  );
}
