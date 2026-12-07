import { validCountInvite } from "@/server/services/count-guest.service";
import { getWarehouseName } from "@/lib/warehouse-utils";
import GuestCountEntry from "./_components/GuestCountEntry";
import Image from "next/image";
import { SolarBox } from "@/components/icons";
import styles from "./CountEntry.module.css";

export const metadata = { title: "เข้าตรวจนับสต็อก", robots: { index: false }, referrer: "no-referrer" as const };

export default async function CountEntryPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { warehouse, invite } = await searchParams;
  const valid = typeof warehouse === "string" && typeof invite === "string" && validCountInvite(warehouse, invite);
  return <main className={styles.page}>
    <div className={styles.workspace}>
      <div className={styles.cover}>
        <div className={styles.brand}><SolarBox size={22} /> Stockify</div>
        <Image src="/warehouse-icon.png" alt="" width={104} height={104} priority className={styles.warehouseIcon} />
        <div className={styles.title}>
          <h1>ตรวจนับสต็อก</h1>
          {valid && <p>{getWarehouseName(warehouse)}</p>}
        </div>
      </div>
      <div className={styles.body}>
        {valid ? <GuestCountEntry warehouse={warehouse} invite={invite} />
          : <p role="alert">QR ตรวจนับไม่ถูกต้อง กรุณาสแกนป้ายประจำโกดังอีกครั้ง</p>}
      </div>
    </div>
  </main>;
}
