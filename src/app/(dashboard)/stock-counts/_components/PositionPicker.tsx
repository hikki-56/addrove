import { m3Cls } from "@/components/ui/m3";

/**
 * ตัวเลือกห้อง/ชั้นของโกดัง 5 (ขั้น 2) — ตอนนี้เป็น dropdown
 * จะเปลี่ยนเป็นปุ่ม grid (ดู mockup D14/M14): แก้เฉพาะ JSX ในไฟล์นี้ — props เดิม (positions/disabled/onPick) ไม่ต้องเปลี่ยน
 * การเลือกเรียก onPick(position) เหมือน onChange เดิม → CountScanner เรียก scan(position)
 */
export default function PositionPicker({ positions, disabled, onPick }: {
  positions: string[]; disabled: boolean; onPick: (position: string) => void;
}) {
  return <select id="count-position" value="" disabled={disabled} onChange={e => onPick(e.target.value)}
    className={`${m3Cls.input} h-12 text-base`}>
    <option value="" disabled>เลือกห้องและชั้น</option>
    {positions.map(position => <option key={position} value={position}>{position}</option>)}
  </select>;
}
