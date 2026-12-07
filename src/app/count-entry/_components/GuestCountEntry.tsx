"use client";

import { useState } from "react";
import GuestScanner from "./GuestScanner";
import { sendGuestCount, errorText } from "@/app/(dashboard)/stock-counts/_lib/count-client";
import { SolarArrowRight, SolarUsers } from "@/components/icons";
import styles from "@/app/count-entry/CountEntry.module.css";

interface Session { name: string; token: string }

export default function GuestCountEntry({ warehouse, invite }: {
  warehouse: string; invite: string;
}) {
  const [name, setName] = useState("");
  const [session, setSession] = useState<Session>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <>
    {session ? <>
      <p className={styles.operator}><SolarUsers size={18} /><span>ผู้ตรวจนับ</span> <strong>{session.name}</strong></p>
      <GuestScanner warehouse={warehouse} guestToken={session.token} />
    </> : <form className={styles.join} onSubmit={async event => {
      event.preventDefault();
      if (busy || !name.trim()) return;
      setBusy(true); setError("");
      try { setSession(await sendGuestCount<Session>({ action: "join", name: name.trim(), warehouse, invite })); }
      catch (e) { setError(errorText(e)); }
      finally { setBusy(false); }
    }}>
      <label htmlFor="counter-name">ชื่อผู้ตรวจนับ</label>
      <div className={styles.nameField}><SolarUsers size={21} />
        <input id="counter-name" placeholder="ชื่อหรือชื่อเล่น" autoComplete="name" value={name} required maxLength={80}
          onChange={e => setName(e.target.value)} />
      </div>
      <button className={styles.enter} disabled={busy || !name.trim()}>{busy ? "กำลังเข้ารอบ…" : "เข้าตรวจนับ"}<SolarArrowRight size={22} /></button>
      {error && <p role="alert" className="text-red-800">{error}</p>}
    </form>}
  </>;
}
